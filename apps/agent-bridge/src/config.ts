import { homedir, hostname } from "node:os";
import { join } from "node:path";

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Sheets credential env vars (ADMIN_SHEET_ID, GOOGLE_CLIENT_ID/SECRET, GOOGLE_REDIRECT_URI,
 * ADMIN_OAUTH_REFRESH_TOKEN) are intentionally NOT re-validated here — packages/db's
 * `buildAdapter()` (src/adapter.ts) already `requireEnv`s them the first time any table helper
 * touches the sheet, which happens during this daemon's own startup health check
 * (see src/index.ts). Duplicating that check here would just be two places that can drift.
 */
export const config = {
  /** How often to poll command_queue for pending rows. Sheets caps reads at 60/min/user (plan
   * §11); lsdb's built-in 2s read cache absorbs bursts, so this just needs to stay comfortably
   * below that quota on its own — 10s is 6 reads/min while idle, plus
   * 2 heartbeats. Every bridge and the portal share the limit. */
  pollIntervalMs: envInt("AGENT_BRIDGE_POLL_INTERVAL_MS", 10_000),
  /** No new agent starts while this many work on this computer. One that waited and was answered goes on at once.
   * More use up the plan's limits faster. */
  maxParallel: envInt("AGENT_BRIDGE_MAX_PARALLEL", 3),
  /** Working time for one message. Waiting for the owner's answer does not count. */
  commandTimeoutMs: envInt("AGENT_BRIDGE_COMMAND_TIMEOUT_MS", 10 * 60_000),
  /** Tasks in one goal. */
  maxGoalTasks: envInt("AGENT_BRIDGE_MAX_GOAL_TASKS", 12),
  /** Working time for one task of a goal, and what it may cost at list prices. */
  taskTimeoutMs: envInt("AGENT_BRIDGE_TASK_TIMEOUT_MS", 30 * 60_000),
  taskBudgetUsd: envInt("AGENT_BRIDGE_TASK_BUDGET_USD", 10),
  /** How long an agent waits for the owner's answer before its run is ended. */
  approvalWaitMs: envInt("AGENT_BRIDGE_APPROVAL_WAIT_MS", 12 * 60 * 60_000),
  /** Google Sheets cells cap out around 50,000 characters — truncate whatever `claude -p` returns
   * before writing it to `command_queue.result` so a chatty run can't fail the write entirely. */
  maxResultLength: envInt("AGENT_BRIDGE_MAX_RESULT_LENGTH", 40_000),
  /** Override only if `claude` isn't on PATH under its usual name — not expected day-to-day. */
  claudeBin: process.env.AGENT_BRIDGE_CLAUDE_BIN ?? "claude",
  codexBin: process.env.AGENT_BRIDGE_CODEX_BIN ?? "codex",
  /** `off` runs agents' commands without Claude's sandbox. Codex always has its own. They then ask unless Claude's settings allow them. */
  sandbox: process.env.AGENT_BRIDGE_SANDBOX !== "off",
  /** Wait between SIGINT, SIGTERM and SIGKILL when a run passes its time limit. */
  killGraceMs: envInt("AGENT_BRIDGE_KILL_GRACE_MS", 10_000),
  /** How long to wait for output after the CLI has exited. A program it left behind can hold it open. */
  outputGraceMs: envInt("AGENT_BRIDGE_OUTPUT_GRACE_MS", 2_000),
  sheetTimeoutMs: envInt("AGENT_BRIDGE_SHEET_TIMEOUT_MS", 30_000),
  /** The portal shows this computer as offline after three missed updates, see `lib/devices.ts` in apps/web. */
  heartbeatMs: 30_000,
  /** Name shown in the portal. */
  deviceName: process.env.AGENT_BRIDGE_DEVICE_NAME || hostname().replace(/\.local$/, ""),
  /** This computer's id and database. In the home folder, so copying the repo doesn't copy the identity. */
  stateDir: process.env.AGENT_BRIDGE_STATE_DIR || join(homedir(), ".pcc"),
};
