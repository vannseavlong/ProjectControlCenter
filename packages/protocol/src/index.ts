/**
 * What the local runtime (apps/agent-bridge) and its clients on the same computer say to each other,
 * one JSON object per line over a private socket. No dependencies.
 */

/** Goes up when a client needs something an older runtime does not have. Runtimes before 2 don't report it. */
export const PROTOCOL_VERSION = 2;

/** `interrupted`: the runtime itself went away. */
export type EndedStatus = "done" | "failed" | "stopped" | "interrupted";
/** `queued`: sent from this computer, not started yet. `waiting`: stopped at a question for the owner. */
export type RunStatus = "queued" | "running" | "waiting" | EndedStatus;

export interface Run {
  id: string;
  agent_id: string;
  agent_name: string;
  /** Set when the message came through the portal. */
  command_id: string | null;
  instruction: string;
  cwd: string;
  session_id: string | null;
  status: RunStatus;
  result: string | null;
  /** ISO times. While `queued`, when it was sent. */
  started_at: string;
  ended_at: string | null;
}

export type Decision = "allow" | "deny";
/** `cancelled`: the run ended before anyone answered. */
export type ApprovalStatus = "pending" | "allowed" | "denied" | "cancelled";

export interface Approval {
  id: string;
  run_id: string;
  agent_id: string;
  tool: string;
  /** The whole command, path or input. Never shortened: the owner decides on exactly this. */
  detail: string;
  status: ApprovalStatus;
  created_at: string;
  answered_at: string | null;
}

/** What an agent does during a run, in the words of no particular vendor. */
export type AgentEvent =
  /** A piece of `text` while it is being written. Sent to clients, never stored. */
  | { type: "text_delta"; text: string }
  | { type: "text"; text: string }
  | { type: "tool_use"; tool_use_id: string; tool: string; detail: string }
  | { type: "tool_result"; tool_use_id: string; is_error: boolean; preview: string }
  /** The account's usage limit, when the vendor reports it. `used` is 0 to 1. */
  | { type: "limit"; blocked: boolean; window: string | null; used: number | null; resets_at: string | null };

export type RunEvent =
  | AgentEvent
  | { type: "run_changed"; run: Run }
  | { type: "approval_changed"; approval: Approval };

/** `seq` counts up over all runs. It is null for events that are not stored. */
export interface RunEventRecord {
  seq: number | null;
  run_id: string;
  at: string;
  event: RunEvent;
}

/** An agent of this computer. Edited in the portal, so this is as fresh as the last look at the sheet. */
export interface AgentInfo {
  id: string;
  name: string;
  /** Null when the project is unknown. */
  project_name: string | null;
  folder: string;
  brief: string;
  /** Only an `active` agent takes messages. */
  status: "active" | "paused" | "fired";
  full_access: boolean;
  last_run: Run | null;
}

export interface RuntimeStatus {
  protocol: number;
  device_id: string;
  device_name: string;
  max_parallel: number;
  /** Runs that are running or waiting. */
  active: Run[];
  /** Oldest first. */
  queued: Run[];
  approvals: Approval[];
}

/** Method name to its parameters and result. */
export interface RuntimeMethods {
  status: { params: Record<string, never>; result: RuntimeStatus };
  /** All agents of this computer, by name. Read from the sheet at most every 30 s, unless `fresh`. */
  "agents.list": { params: { fresh?: boolean }; result: AgentInfo[] };
  /** The agent's next message starts a new conversation. False while it works. */
  "agents.forget": { params: { agent_id: string }; result: boolean };
  /** Sends a message. It starts when the agent, its folder and a place are free. */
  "runs.start": { params: { agent_id: string; instruction: string }; result: Run };
  /** Newest first. */
  "runs.list": { params: { limit?: number; agent_id?: string }; result: Run[] };
  /** Oldest first, stored events only. */
  "runs.events": { params: { run_id: string; after_seq?: number }; result: RunEventRecord[] };
  /** Ends the current turn, or takes a queued message back. The session stays. False when the run is already over. */
  "runs.stop": { params: { run_id: string }; result: boolean };
  /** False when it was answered before or the run is over. */
  "approvals.answer": { params: { approval_id: string; decision: Decision }; result: boolean };
  /** Ends the runtime once working agents are done. Waiting ones are ended, their sessions stay. */
  shutdown: { params: Record<string, never>; result: true };
  /** From here on this connection receives every event as a `RuntimePush`. */
  subscribe: { params: Record<string, never>; result: true };
}

export type RuntimeMethod = keyof RuntimeMethods;

export interface RuntimeRequest<M extends RuntimeMethod = RuntimeMethod> {
  id: number;
  method: M;
  params: RuntimeMethods[M]["params"];
}

export type RuntimeResponse<M extends RuntimeMethod = RuntimeMethod> =
  | { id: number; result: RuntimeMethods[M]["result"] }
  | { id: number; error: string };

export interface RuntimePush {
  event: RunEventRecord;
}

/** What the runtime offers to the socket server. */
export type RuntimeHandlers = {
  [M in Exclude<RuntimeMethod, "subscribe">]: (
    params: RuntimeMethods[M]["params"],
  ) => RuntimeMethods[M]["result"] | Promise<RuntimeMethods[M]["result"]>;
};
