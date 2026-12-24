import type { ProjectPlatform } from "@pcc/types";

export function formatRelativeTime(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return "never";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "unknown";

  const diffMs = now - date.getTime();
  const diffSeconds = Math.round(diffMs / 1000);
  if (diffSeconds < 60) return "just now";

  const diffMinutes = Math.round(diffSeconds / 60);
  if (diffMinutes < 60) return `${diffMinutes}m ago`;

  const diffHours = Math.round(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h ago`;

  const diffDays = Math.round(diffHours / 24);
  return `${diffDays}d ago`;
}

export function formatResponseTime(ms: number | null | undefined): string {
  if (ms == null) return "—";
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/**
 * Maps a ping outcome (`PingLog.status`) to a `StatusDotTone` for components in `@pcc/ui`
 * — that package deliberately doesn't import `@pcc/types`, so this translation lives here.
 * `timeout` maps to `sleeping` (amber) rather than `down` (red): a timeout on a Render free-tier
 * service usually means it's asleep and waking up, not actually failing.
 */
export function pingStatusToTone(status: "success" | "timeout" | "error"): "up" | "down" | "sleeping" {
  switch (status) {
    case "success":
      return "up";
    case "timeout":
      return "sleeping";
    case "error":
      return "down";
  }
}

/**
 * Frontend (Vercel) projects never get `/health`-pinged like backend services do — `project.status`
 * is never updated for them and stays at its schema default forever, so it can't drive a live/down
 * dot. Vercel's own deployment `readyState` is the only real signal for a frontend site: `READY` is
 * up, `ERROR`/`CANCELED` is down, `QUEUED`/`BUILDING`/`INITIALIZING` is in-progress (mapped to the
 * closest existing tone, "sleeping"), and no deployment data at all (not yet fetched, or no
 * `vercel_project_id` configured) is honestly "unknown" rather than a guess either way.
 */
export function deployReadyStateToTone(
  readyState: "QUEUED" | "BUILDING" | "INITIALIZING" | "READY" | "ERROR" | "CANCELED" | undefined,
): "up" | "down" | "sleeping" | "unknown" {
  switch (readyState) {
    case "READY":
      return "up";
    case "ERROR":
    case "CANCELED":
      return "down";
    case "QUEUED":
    case "BUILDING":
    case "INITIALIZING":
      return "sleeping";
    default:
      return "unknown";
  }
}

/**
 * Combines `GET /api/projects/:id/deploy-status`'s two mutually-exclusive fields into one tone —
 * `deployment` (Vercel readyState) wins when present, `reachability` (bare-URL ping, `pingUrl` in
 * `lib/reachability.ts`) is the fallback signal for platform `"other"` sites, matching the route's
 * own fallback-only design (Tasks/app-backend.md §3). Neither present → "unknown", same honesty
 * rule as `deployReadyStateToTone`. A reachability timeout maps to "sleeping" not "down", same
 * reasoning as `pingStatusToTone`: a timeout doesn't necessarily mean the site is broken.
 */
export function projectLiveTone(
  deployment: { readyState: "QUEUED" | "BUILDING" | "INITIALIZING" | "READY" | "ERROR" | "CANCELED" } | null | undefined,
  reachability: { ok: boolean; timedOut: boolean } | null | undefined,
): "up" | "down" | "sleeping" | "unknown" {
  if (deployment) return deployReadyStateToTone(deployment.readyState);
  if (reachability) {
    if (reachability.ok) return "up";
    return reachability.timedOut ? "sleeping" : "down";
  }
  return "unknown";
}

/**
 * Maps a `Project.seo_score` (0–100, or unset for a never-analyzed project) to a `StatusDotTone`
 * — reuses the same up/sleeping/down/unknown semantics as `projectLiveTone` rather than inventing
 * a fifth color, per Tasks/app-frontend.md §3a. `== null` (not `=== undefined`): every optional
 * `Project` column round-trips through `GET /api/projects` as JSON `null`, not an absent/undefined
 * key (verified live — `repo_url`, `last_checked`, `has_health_endpoint` etc. all do this too),
 * even though the TS type says `number | undefined` — same defensive convention already used by
 * `formatRelativeTime`'s `if (!iso)` and `HealthEndpointBadge`'s explicit `=== true`/`=== false`
 * checks elsewhere in this codebase.
 */
export function seoScoreTone(score: number | null | undefined): "up" | "down" | "sleeping" | "unknown" {
  if (score == null) return "unknown";
  if (score >= 90) return "up";
  if (score >= 50) return "sleeping";
  return "down";
}

export function platformLabel(platform: ProjectPlatform): string {
  switch (platform) {
    case "vercel":
      return "Vercel";
    case "render":
      return "Render";
    case "other":
      return "Other";
  }
}
