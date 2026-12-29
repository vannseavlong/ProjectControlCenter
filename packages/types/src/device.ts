import type { WithTimestamps } from "./common";

/** `needs_you`: the last run stopped at actions the agent may not take on its own. */
export type AgentRunState = "idle" | "running" | "needs_you";

export interface AgentActivity {
  state: AgentRunState;
  /** ISO time of the last change. */
  at: string;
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
