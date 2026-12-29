import type { WithTimestamps } from "./common";

export type AgentStatus = "active" | "paused" | "fired";

export interface Agent extends WithTimestamps {
  agent_name: string;
  assigned_project_id: string;
  local_project_path: string;
  brief?: string;
  status: AgentStatus;
  last_active?: string;
  /** Written by bridges before 2026-12-29. Now read once, as the starting session on a computer. */
  claude_session_id?: string;
  /** The computer that has `local_project_path`. Without it the agent cannot run. */
  device_id?: string | null;
  /** Runs every tool without asking. Unset means no. */
  full_access?: boolean | null;
  voice_uri?: string;
  voice_name?: string;
}
