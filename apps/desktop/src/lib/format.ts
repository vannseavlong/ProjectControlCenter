import type { AgentEvent, Run } from "@pcc/protocol";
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

const WINDOW_LABEL: Record<string, string> = { five_hour: "5-hour", seven_day: "Weekly" };

export function describeLimit(limit: Extract<AgentEvent, { type: "limit" }>): string {
  const name = `${WINDOW_LABEL[limit.window ?? ""] ?? "Usage"} limit`;
  if (limit.blocked) return `${name} reached`;
  return limit.used === null ? `${name} not reached` : `${name}: ${Math.round(limit.used * 100)}% used`;
}

export const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
