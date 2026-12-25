import type { PingEntry, Project, ProjectStatus } from "@pcc/types";
import { isFresh } from "./freshness";

/** What `GET /api/ping-logs` returns, and so the period every ping number on screen covers. */
export const PING_WINDOW_DAYS = 14;
export const PING_MAX_ROWS = 2000;
/** Older pings are deleted from the sheet by the health check. Must stay above `PING_WINDOW_DAYS`. */
export const PING_RETENTION_DAYS = 30;

export const DAY_MS = 24 * 60 * 60 * 1000;

/** Drops pings outside the window, including rows whose timestamp can't be read. */
export function pingsInWindow<T extends PingEntry>(pingLogs: T[], now: number): T[] {
  const cutoff = now - PING_WINDOW_DAYS * DAY_MS;
  return pingLogs.filter((log) => new Date(log._created_at).getTime() >= cutoff);
}

/** The period the numbers really cover: at the row cap the oldest days of the window are missing. */
export function pingPeriodLabel(fetchedRows: number): string {
  return fetchedRows >= PING_MAX_ROWS
    ? `newest ${PING_MAX_ROWS.toLocaleString("en-US")} pings`
    : `last ${PING_WINDOW_DAYS} days`;
}

/**
 * How long the service took to answer, or `undefined` when it didn't: a timeout only records how
 * long we waited, and an empty sheet cell arrives as `null`.
 */
export function measuredResponseMs(log: PingEntry): number | undefined {
  if (log.status === "timeout") return undefined;
  return log.response_time_ms ?? undefined;
}

function average(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

export interface PingStats {
  count: number;
  /** Whole percent; undefined when there are no pings. */
  successRate: number | undefined;
  avgResponseMs: number | undefined;
}

export function pingStats(pingLogs: PingEntry[]): PingStats {
  const successes = pingLogs.filter((log) => log.status === "success").length;
  return {
    count: pingLogs.length,
    successRate: pingLogs.length > 0 ? Math.round((successes / pingLogs.length) * 100) : undefined,
    avgResponseMs: average(pingLogs.map(measuredResponseMs).filter((ms) => ms !== undefined)),
  };
}

/** Daily average response times, oldest first. Days without a measurement are left out: 0ms would read as "instant". */
export function buildResponseTimeTrend(pingLogs: PingEntry[], now: number): { label: string; value: number }[] {
  const byDay = new Map<string, number[]>();
  for (const log of pingsInWindow(pingLogs, now)) {
    const ms = measuredResponseMs(log);
    if (ms === undefined) continue;
    const day = log._created_at.slice(0, 10);
    byDay.set(day, [...(byDay.get(day) ?? []), ms]);
  }

  return Array.from(byDay.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, values]) => ({
      label: new Date(`${day}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
      value: average(values) ?? 0,
    }));
}

/**
 * How many checks in a row this project has failed, newest backwards to the first success. Only
 * fresh pings count, so an old failure is never presented as an ongoing one.
 */
export function failureStreak(pingLogs: PingEntry[], projectId: string, now: number): number {
  const recent = pingLogs
    .filter((log) => log.project_id === projectId && isFresh(log._created_at, now))
    .sort((a, b) => new Date(b._created_at).getTime() - new Date(a._created_at).getTime());
  const firstSuccess = recent.findIndex((log) => log.status === "success");
  return firstSuccess === -1 ? recent.length : firstSuccess;
}

const STATUS_BY_PING: Record<PingEntry["status"], ProjectStatus> = { success: "up", timeout: "sleeping", error: "down" };
/** One check writes its ping row a little after the time it puts in `last_checked`. */
const SAME_CHECK_MS = 60_000;

/**
 * The newest thing known about a backend. The ping row and the project's status are separate sheet
 * writes, so a status write can fail while the ping was saved. A clearly newer ping then wins, or a
 * service that just went down would still read "up".
 */
export function lastKnown(
  project: Pick<Project, "_id" | "status" | "last_checked">,
  pingLogs: PingEntry[],
): Pick<Project, "status" | "last_checked"> {
  let newest: PingEntry | undefined;
  let newestAt = project.last_checked ? Date.parse(project.last_checked) + SAME_CHECK_MS : 0;
  if (Number.isNaN(newestAt)) newestAt = 0;
  for (const log of pingLogs) {
    const at = Date.parse(log._created_at);
    if (log.project_id === project._id && at > newestAt) [newest, newestAt] = [log, at];
  }
  return newest
    ? { status: STATUS_BY_PING[newest.status] ?? "unknown", last_checked: newest._created_at }
    : { status: project.status, last_checked: project.last_checked };
}

/** One failed check can be a sleeping service or a network blip; from this many on it is worth saying. */
export const REPEATED_FAILURES = 2;
