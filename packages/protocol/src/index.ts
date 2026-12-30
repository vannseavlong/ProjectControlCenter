/**
 * What the local runtime (apps/agent-bridge) and its clients on the same computer say to each other,
 * one JSON object per line over a private socket. No dependencies.
 */

/** Goes up when a client needs something an older runtime does not have. Runtimes before 2 don't report it. */
export const PROTOCOL_VERSION = 3;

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
  /** Its own copy of the project, when it has one. It then works there and not in `folder`. */
  worktree: Worktree | null;
}

/** An agent's own copy of a project: a Git worktree on a branch of its own. */
export interface Worktree {
  agent_id: string;
  /** The agent's project folder when the copy was made. */
  source: string;
  /** Top folder of the copy, and the folder in it that matches `source`. */
  path: string;
  cwd: string;
  /** Git's own files for this copy. */
  git_dir: string;
  branch: string;
  /** Branch that `source` was on. The work goes back there. */
  base: string;
  created_at: string;
}

export interface ChangedFile {
  /** From the top of the repository. */
  path: string;
  /** Set when it was renamed. */
  old_path: string | null;
  kind: "added" | "changed" | "deleted" | "renamed" | "untracked" | "conflict";
  /** Lines. Null when they can't be counted: a binary or an untracked file. */
  added: number | null;
  removed: number | null;
}

/** What differs from the base branch in an agent's own copy, or from the last commit in a project folder. */
export interface Changes {
  /** Null when no branch is checked out. */
  branch: string | null;
  /** Not committed yet. Untracked files count. */
  uncommitted: number;
  /** The branch the work goes to. Null without an own copy. */
  base: string | null;
  /** Commits that the base branch does not have, and the other way round. Null without an own copy. */
  ahead: number | null;
  behind: number | null;
  files: ChangedFile[];
  /** More than `files` when the list was cut. */
  total: number;
}

export interface FileEntry {
  name: string;
  kind: "folder" | "file" | "other";
}

/** Text for the screen. `cut`: only the beginning. */
export interface TextView {
  text: string;
  cut: boolean;
  binary: boolean;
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
  /** Gives the agent its own copy, on a new branch from the project folder's last commit. Not while it works. */
  "worktrees.create": { params: { agent_id: string }; result: Worktree };
  /** Refused while the copy has uncommitted changes. Branches with commits the project folder lacks stay. */
  "worktrees.remove": { params: { agent_id: string }; result: { kept_branches: string[] } };
  /** Commits everything in the agent's own copy. */
  "worktrees.commit": { params: { agent_id: string; message: string }; result: true };
  /** Merges the copy's branch into `base` from `Changes`, in the project folder. On a conflict nothing changes. */
  "worktrees.merge": { params: { agent_id: string; base: string }; result: true };
  "changes.list": { params: { agent_id: string }; result: Changes };
  /** `path` as in `ChangedFile`. */
  "changes.diff": { params: { agent_id: string; path: string }; result: TextView };
  /** Folders first. `path` is relative to the folder the agent works in, empty for that folder itself. */
  "files.list": { params: { agent_id: string; path: string }; result: FileEntry[] };
  "files.read": { params: { agent_id: string; path: string }; result: TextView };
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
