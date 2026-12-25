import { deletePingLogsBefore, dropPendingReads, pingLogsTable, projectsTable } from "@pcc/db";
import type { Project, ProjectStatus } from "@pcc/types";
import { isPaused } from "./backends";
import { toPingRecord, type PingRecord } from "./ping-record";
import { DAY_MS, PING_RETENTION_DAYS } from "./ping-stats";
import { pingUrl } from "./reachability";
import { pingHealth, type PingResult } from "./render";
import { getLatestDeployment } from "./vercel";

/**
 * Time budget. Vercel kills the function at 60 s and the caller then learns nothing, so everything
 * ends by `BUDGET_MS`. Worst case: read 10 s + pings 20 s leaves 20 s for writes.
 */
export const BUDGET_MS = 50_000;
const READ_TIMEOUT_MS = 10_000;
/** Covers one fast "no such route" answer plus two full 10 s requests inside `pingHealth`. */
const PING_CAP_MS = 20_000;
/** Generous for a normal write (0.2-2 s), but one hanging write can't use up the whole budget. */
const WRITE_TIMEOUT_MS = 8_000;
/** An update is a read plus a write. With less time than this left, don't start one. */
const MIN_WRITE_MS = 2_000;
const DEPLOY_REFRESH_AFTER_MS = 60 * 60 * 1000;

export interface HealthCheckReport {
  /** Backends whose new status is really in the sheet. */
  checked: number;
  results: Array<{ project_id: string; status: ProjectStatus }>;
  /** Project ids not written because the time budget ran out. */
  skipped: string[];
  errors: string[];
  /** Pings older than `PING_RETENTION_DAYS` removed from the sheet. */
  oldPingsDeleted: number;
  deploys: DeployReport;
}

interface DeployReport {
  frontends: number;
  recorded: number;
  viaReachability: number;
  unchanged: number;
  skipped: string[];
  errors: string[];
}

export interface HealthCheckOutcome {
  report: HealthCheckReport;
  /** Backends exist but none could be recorded: the run failed, whatever the frontends did. */
  failed: boolean;
}

class TimeoutError extends Error {}

/** Stops waiting after `ms`. It can't cancel the work, so a timed-out write may still land later. */
async function withTimeout<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(`${label} timed out after ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** A sheet call that timed out must not leave its dead read behind for the calls after it. */
async function sheetCall<T>(tab: "projects" | "ping_logs", work: Promise<T>, ms: number, label: string): Promise<T> {
  try {
    return await withTimeout(work, ms, label);
  } catch (err) {
    if (err instanceof TimeoutError) dropPendingReads(tab);
    throw err;
  }
}

const describeError = (err: unknown) => (err instanceof Error ? err.message.slice(0, 160) : "error");

/** Oldest first, so projects skipped in one run are the first written in the next. */
const byOldest = (field: "last_checked" | "deploy_checked") => (a: Project, b: Project) =>
  (a[field] ?? "").localeCompare(b[field] ?? "");

/**
 * Pings every backend that is not paused, and every frontend, at the same time, then writes to the sheet one call at a time
 * (Sheets allows 60 requests per minute), backends first.
 */
export async function runHealthCheck(): Promise<HealthCheckOutcome> {
  const deadline = Date.now() + BUDGET_MS;
  const canWrite = () => deadline - Date.now() >= MIN_WRITE_MS;
  const write = <T>(tab: "projects" | "ping_logs", work: Promise<T>) =>
    sheetCall(tab, work, Math.min(WRITE_TIMEOUT_MS, deadline - Date.now()), "Sheet write");

  const projects = await sheetCall("projects", projectsTable().findMany(), READ_TIMEOUT_MS, "Reading projects");
  const backends = projects.filter((p) => p.type === "backend" && !isPaused(p)).sort(byOldest("last_checked"));
  const frontends = projects.filter((p) => p.type === "frontend").sort(byOldest("deploy_checked"));

  const report: HealthCheckReport = {
    checked: 0,
    results: [],
    skipped: [],
    errors: [],
    oldPingsDeleted: 0,
    deploys: { frontends: frontends.length, recorded: 0, viaReachability: 0, unchanged: 0, skipped: [], errors: [] },
  };

  // Started together, but backend writes don't wait for slow frontends.
  const deployStates = Promise.all(frontends.map((project) => resolveDeployState(project, report.deploys)));
  const pings = (await Promise.all(backends.map((project) => checkBackend(project, report.errors)))).filter(
    (ping) => ping !== null,
  );

  if (pings.length > 0) {
    try {
      // The ids were just read from the sheet; checking them again would cost extra reads.
      await write("ping_logs", pingLogsTable().createMany(pings.map((p) => p.record.log), { skipFKValidation: true }));
    } catch (err) {
      report.errors.push(`ping logs: ${describeError(err)}`);
    }
  }

  for (const { project, record } of pings) {
    if (!canWrite()) {
      report.skipped.push(project._id);
      continue;
    }
    try {
      await write("projects", updateProject(project, record.update));
      report.results.push({ project_id: project._id, status: record.update.status });
    } catch (err) {
      report.errors.push(`${project._id}: ${describeError(err)}`);
    }
  }
  report.checked = report.results.length;

  for (const item of await deployStates) {
    if (!item) continue;
    const { project, state, viaPing } = item;
    const checkedAt = project.deploy_checked ? Date.parse(project.deploy_checked) : 0;
    // Unchanged and refreshed recently: not worth a write.
    if (project.deploy_state === state && Date.now() - checkedAt < DEPLOY_REFRESH_AFTER_MS) {
      report.deploys.unchanged += 1;
      continue;
    }
    if (!canWrite()) {
      report.deploys.skipped.push(project._id);
      continue;
    }
    try {
      await write("projects", updateProject(project, { deploy_state: state, deploy_checked: item.checkedAt }));
      report.deploys.recorded += 1;
      if (viaPing) report.deploys.viaReachability += 1;
    } catch (err) {
      report.deploys.errors.push(`${project.project_name}: ${describeError(err)}`);
    }
  }

  // Last, so that cleaning up never costs a status. What doesn't fit now is done by the next run.
  if (canWrite()) {
    try {
      report.oldPingsDeleted = await write(
        "ping_logs",
        deletePingLogsBefore(
          Date.now() - PING_RETENTION_DAYS * DAY_MS,
          Math.min(deadline, Date.now() + WRITE_TIMEOUT_MS),
        ),
      );
    } catch (err) {
      report.errors.push(`old pings: ${describeError(err)}`);
    }
  }

  return { report, failed: backends.length > 0 && report.checked === 0 };
}

async function updateProject(project: Project, data: Partial<Project>): Promise<void> {
  const updated = await projectsTable().update({ where: { _id: project._id }, data: { ...data } });
  // `update` doesn't throw when the row is gone, and that must not count as recorded.
  if (updated === 0) throw new Error("no matching row in the sheet");
}

async function checkBackend(
  project: Project,
  errors: string[],
): Promise<{ project: Project; record: PingRecord } | null> {
  if (!project.url) return null;
  try {
    return { project, record: toPingRecord(project, await cappedPing(project.url)) };
  } catch (err) {
    errors.push(`${project._id}: ${describeError(err)}`);
    return null;
  }
}

/** `pingHealth` tries up to three URLs in turn. Past the cap, the service counts as timed out. */
async function cappedPing(url: string): Promise<PingResult> {
  try {
    return await withTimeout(pingHealth(url), PING_CAP_MS, "Ping");
  } catch (err) {
    if (!(err instanceof TimeoutError)) throw err;
    return { ok: false, statusCode: null, responseTimeMs: PING_CAP_MS, timedOut: true, healthEndpointDetected: null };
  }
}

/**
 * A frontend's deploy state, stored so GET /api/widget/summary never calls Vercel live. Never
 * throws: a missing token or a Vercel hiccup goes into the report and must not fail the uptime check.
 */
async function resolveDeployState(project: Project, report: DeployReport) {
  try {
    if (project.platform === "vercel" && project.vercel_project_id) {
      const deployment = await withTimeout(getLatestDeployment(project.vercel_project_id), PING_CAP_MS, "Vercel API");
      if (!deployment) return null;
      const state = deployment.readyState.toLowerCase();
      return { project, state, viaPing: false, checkedAt: new Date().toISOString() };
    }
    // No Vercel project ID (other hosting, or an ID not filled in): same bare-URL fallback the
    // dashboard uses. Reachable = "ready", anything else = "error".
    if (!project.url) return null;
    const reach = await withTimeout(pingUrl(project.url), PING_CAP_MS, "Ping");
    return { project, state: reach.ok ? "ready" : "error", viaPing: true, checkedAt: new Date().toISOString() };
  } catch (err) {
    report.errors.push(`${project.project_name}: ${describeError(err)}`);
    return null;
  }
}
