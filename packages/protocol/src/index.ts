/**
 * What the local runtime (apps/agent-bridge) and its clients on the same computer say to each other,
 * one JSON object per line over a private socket. Types only, no dependencies.
 */

/** `waiting`: stopped at a question for the owner. `interrupted`: the runtime itself went away. */
export type RunStatus = "running" | "waiting" | "done" | "failed" | "stopped" | "interrupted";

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
  /** ISO times. */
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

export interface RuntimeStatus {
  device_id: string;
  device_name: string;
  max_parallel: number;
  /** Runs that are running or waiting. */
  active: Run[];
  approvals: Approval[];
}

/** Method name to its parameters and result. */
export interface RuntimeMethods {
  status: { params: Record<string, never>; result: RuntimeStatus };
  /** Newest first. */
  "runs.list": { params: { limit?: number; agent_id?: string }; result: Run[] };
  /** Oldest first, stored events only. */
  "runs.events": { params: { run_id: string; after_seq?: number }; result: RunEventRecord[] };
  /** Ends the current turn. The session stays. False when the run is already over. */
  "runs.stop": { params: { run_id: string }; result: boolean };
  /** False when it was answered before or the run is over. */
  "approvals.answer": { params: { approval_id: string; decision: Decision }; result: boolean };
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
