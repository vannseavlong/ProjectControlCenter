import { lastKnown } from "@/lib/ping-stats";
import { pingLogsTable, projectsTable } from "@pcc/db";
import type {
  Project,
  WidgetDeployState,
  WidgetOverall,
  WidgetProject,
  WidgetSummary,
  WidgetTotals,
} from "@pcc/types";
import { isPaused } from "@/lib/backends";
import { currentStatus, isFresh } from "@/lib/freshness";

const CACHE_TTL_MS = 30_000;
const PING_LOOKBACK = 200;
let cache: { key: string; at: number; value: WidgetSummary } | null = null;

function toDeployState(raw: string | null | undefined): WidgetDeployState {
  switch (raw?.toLowerCase()) {
    case "ready":
      return "ready";
    case "queued":
    case "building":
    case "initializing":
      return "building";
    case "error":
      return "error";
    case "canceled":
      return "canceled";
    default:
      return "unknown";
  }
}

type Bucket = "up" | "down" | "sleeping" | "unknown";

function bucketOf(p: WidgetProject): Bucket {
  if (p.backend) return p.backend;
  switch (p.deploy) {
    case "ready":
      return "up";
    case "error":
    case "canceled":
      return "down";
    case "building":
      return "sleeping";
    default:
      return "unknown";
  }
}

const SEVERITY: Record<Bucket, number> = { down: 0, sleeping: 1, unknown: 2, up: 3 };

/**
 * Stored states older than the freshness limit go out as "unknown", so the home screen never shows
 * a days-old "up" as current. `updatedAt` keeps the real time of that last check.
 */
function toWidgetProject(project: Project, responseMs: number | null, now: number): WidgetProject {
  const isBackend = project.type === "backend";
  const backend = currentStatus(project.status, project.last_checked, now);
  return {
    id: project._id,
    name: project.project_name,
    type: project.type,
    backend: isBackend ? backend : null,
    responseMs: isBackend && backend !== "unknown" ? responseMs : null,
    deploy: isBackend ? null : isFresh(project.deploy_checked, now) ? toDeployState(project.deploy_state) : "unknown",
    updatedAt: (isBackend ? project.last_checked : project.deploy_checked) ?? null,
  };
}

/** Read-only, name+state-only snapshot for the home-screen widgets. Cached ~30s to protect the Sheets read quota. */
export async function buildWidgetSummary(appUrl: string, limit: number): Promise<WidgetSummary> {
  const key = `${appUrl}|${limit}`;
  if (cache && cache.key === key && Date.now() - cache.at < CACHE_TTL_MS) return cache.value;

  const [projects, pings] = await Promise.all([
    projectsTable().findMany({ orderBy: "project_name", order: "asc" }),
    pingLogsTable().findMany({ orderBy: "_created_at", order: "desc", limit: PING_LOOKBACK }),
  ]);

  const latestMs = new Map<string, number | null>();
  for (const ping of pings) {
    if (!latestMs.has(ping.project_id)) latestMs.set(ping.project_id, ping.response_time_ms ?? null);
  }

  const now = Date.now();
  // The widgets have no "paused" state, and a paused backend needs no attention: left out entirely.
  const all = projects.filter((p) => !isPaused(p)).map((p) => toWidgetProject(p.type === "backend" ? { ...p, ...lastKnown(p, pings) } : p, latestMs.get(p._id) ?? null, now));
  const totals: WidgetTotals = { projects: all.length, up: 0, down: 0, sleeping: 0, unknown: 0 };
  for (const p of all) totals[bucketOf(p)] += 1;

  const overall: WidgetOverall =
    totals.down > 0 ? "down" : totals.sleeping > 0 || totals.unknown > 0 ? "degraded" : "ok";

  all.sort((a, b) => SEVERITY[bucketOf(a)] - SEVERITY[bucketOf(b)] || a.name.localeCompare(b.name));

  const value: WidgetSummary = {
    version: 1,
    generatedAt: new Date().toISOString(),
    overall,
    totals,
    projects: all.slice(0, limit),
    appUrl,
  };
  cache = { key, at: Date.now(), value };
  return value;
}
