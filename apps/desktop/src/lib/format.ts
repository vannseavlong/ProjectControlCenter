import type { AccountInfo, AccountLimit, Goal, ProviderId, Run, Task } from "@pcc/protocol";
import type { StatusDotTone } from "@pcc/ui";
import type { AgentState } from "./state";

export function timeAgo(iso: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3_600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export const STATE_LABEL: Record<AgentState, string> = {
  waiting: "Needs you",
  working: "Working",
  queued: "Queued",
  paused: "Paused",
  problem: "Did not finish",
  ready: "Ready",
  unknown: "Unknown",
};

export const STATE_TONE: Record<AgentState, StatusDotTone> = {
  waiting: "sleeping",
  working: "up",
  queued: "unknown",
  paused: "unknown",
  problem: "down",
  ready: "unknown",
  unknown: "unknown",
};

export const RUN_LABEL: Record<Run["status"], string> = {
  queued: "Queued",
  running: "Working",
  waiting: "Waiting for your answer",
  done: "Done",
  failed: "Could not finish",
  stopped: "Stopped",
  interrupted: "Interrupted",
};

export const GOAL_LABEL: Record<Goal["status"], string> = {
  planning: "Planning",
  proposed: "Needs your decision",
  running: "Working",
  paused: "Paused",
  review: "Ready for your review",
  done: "Merged",
  cancelled: "Cancelled",
};

export const GOAL_TONE: Record<Goal["status"], StatusDotTone> = {
  planning: "up",
  proposed: "sleeping",
  running: "up",
  paused: "sleeping",
  review: "sleeping",
  done: "unknown",
  cancelled: "unknown",
};

export const TASK_LABEL: Record<Task["status"], string> = {
  draft: "Proposed",
  ready: "Waits its turn",
  running: "Working",
  review: "In review",
  done: "Accepted",
  stopped: "Needs you",
  cancelled: "Cancelled",
};

export const TASK_TONE: Record<Task["status"], StatusDotTone> = {
  draft: "unknown",
  ready: "unknown",
  running: "up",
  review: "sleeping",
  done: "up",
  stopped: "down",
  cancelled: "unknown",
};

const GOAL_TOOLS: Record<string, string> = {
  mcp__pcc__propose_tasks: "Proposes tasks",
  mcp__pcc__accept_task: "Accepts a task",
  mcp__pcc__request_changes: "Asks for changes",
};

/** The manager's own tools get a sentence, all others keep their name. */
export const toolLabel = (tool: string): string => GOAL_TOOLS[tool] ?? tool;

const WINDOW_LABEL: Record<string, string> = { five_hour: "5-hour", seven_day: "Weekly" };

export const PROVIDER_LABEL: Record<ProviderId, string> = { claude: "Claude", codex: "Codex" };

export const resetText = ({ resets_at }: AccountLimit): string =>
  resets_at ? `, resets ${new Date(resets_at).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}` : "";

const count = (value: number) => new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(value);

/** One line each. What was not reported is said, never shown as zero. */
export function describeUsage({ runs, unmeasured, input_tokens, output_tokens, cost_usd }: AccountInfo["week"]): string[] {
  if (runs === 0) return ["No runs."];
  const lines = [`${runs} run${runs === 1 ? "" : "s"}`];
  if (unmeasured < runs) lines.push(`${count(input_tokens)} tokens read, ${count(output_tokens)} written`);
  if (cost_usd !== null) lines.push(`$${cost_usd.toFixed(2)} at list prices, not what a plan costs`);
  if (unmeasured > 0) lines.push(`${unmeasured === runs ? "No" : `${unmeasured} of them gave no`} token count${unmeasured === runs ? " was reported" : ""}, so this is incomplete`);
  return lines;
}

export function describeLimit(limit: Pick<AccountLimit, "window" | "blocked" | "used">): string {
  const name = `${WINDOW_LABEL[limit.window ?? ""] ?? "Usage"} limit`;
  if (limit.blocked) return `${name} reached`;
  return limit.used === null ? `${name} not reached` : `${name}: ${Math.round(limit.used * 100)}% used`;
}

export const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
