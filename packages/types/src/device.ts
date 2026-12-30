import type { WithTimestamps } from "./common";

/**
 * `waiting`: a run stands still until the owner answers `AgentActivity.approvals`.
 * `needs_you`: the last run ended, but not with everything done.
 */
export type AgentRunState = "idle" | "running" | "waiting" | "needs_you";

/** Something a running agent may only do after the owner allows it. */
export interface PendingApproval {
  id: string;
  tool: string;
  detail: string;
  /** `detail` is cut, so it can't be allowed from the portal: the owner would not see all of it. */
  cut?: boolean;
  /** ISO time of the question. */
  at: string;
}

export interface AgentActivity {
  state: AgentRunState;
  /** ISO time of the last change. */
  at: string;
  /** The portal message being worked on, while `running` or `waiting`. */
  command_id?: string;
  /** Oldest first. A few at most, the rest follows when these are answered. */
  approvals?: PendingApproval[];
}

/** One computer running agent-bridge. Only that bridge writes its row. */
export interface Device extends WithTimestamps {
  /** Generated once per computer and kept on it. `Agent.device_id` points here. */
  device_id: string;
  name: string;
  /** `darwin`, `win32`, `linux` or `wsl`. */
  platform: string;
  last_seen: string;
  /** By agent id. */
  agent_activity?: Record<string, AgentActivity> | null;
}
