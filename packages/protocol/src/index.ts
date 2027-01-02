/**
 * What the local runtime (apps/agent-bridge) and its clients on the same computer say to each other,
 * one JSON object per line over a private socket. No dependencies.
 */

/** Goes up when a client needs something an older runtime does not have. Runtimes before 2 don't report it. */
export const PROTOCOL_VERSION = 7;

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
  /** Set when it is part of a goal. Without a task it is the manager's own work. */
  goal_id: string | null;
  task_id: string | null;
  instruction: string;
  cwd: string;
  session_id: string | null;
  /** The account it ran on. Null while queued, and for runs from before there were accounts. */
  account_id: string | null;
  /** What the vendor reported when it ended, null when it did not. The cost is at list prices, not what a plan costs. */
  input_tokens: number | null;
  output_tokens: number | null;
  cost_usd: number | null;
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

export type ProviderId = "claude" | "codex";

/**
 * What an agent may do without asking. `manual`: read. `accept_edits`: also edit files in its folder. `plan`: read, and it
 * can change nothing at all. `auto`: also run commands in the sandbox. Critical actions ask in every mode.
 */
export type AgentMode = "manual" | "accept_edits" | "plan" | "auto";

/** The last report about one usage window of an account. Out of date once `resets_at` has passed. */
export interface AccountLimit {
  window: string | null;
  blocked: boolean;
  /** 0 to 1. */
  used: number | null;
  resets_at: string | null;
  /** When it was reported. */
  at: string;
}

/** A login at a vendor. The login itself stays with the vendor's own program. */
export interface Account {
  id: string;
  provider: ProviderId;
  name: string;
  /** Where the vendor's program keeps this login and its conversations. Null: its usual place. */
  folder: string | null;
  limits: AccountLimit[];
  created_at: string;
}

export interface AccountInfo extends Account {
  /** Agents of this computer that were given this account by hand. The first account also has all others. */
  agent_ids: string[];
  /** Runs that ended in the last 7 days. */
  week: {
    runs: number;
    /** How many of them reported no tokens, so the sums are too low. */
    unmeasured: number;
    input_tokens: number;
    output_tokens: number;
    /** Null when no run reported a cost. */
    cost_usd: number | null;
  };
}

/** What another account would be told, and the last run it covers. */
export interface Handoff {
  text: string;
  last_run_id: string | null;
}

export interface AccountCheck {
  /** Null when it could not be found out, `problem` says why. */
  signed_in: boolean | null;
  /** Who is signed in, or the plan, as the vendor's program says it. */
  detail: string | null;
  problem: string | null;
  /** For the owner's terminal. */
  sign_in_command: string;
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
  /** Chosen on this computer. Null: full access if it has that, otherwise `auto`. */
  mode: AgentMode | null;
  account_id: string;
  last_run: Run | null;
  /** Its own copy of the project, when it has one. It then works there and not in `folder`. */
  worktree: Worktree | null;
}

/**
 * `planning`: the manager works on the plan. `proposed`: tasks wait for the owner's yes. `paused`: starts nothing
 * new, `note` says why. `review`: every task is over, the owner merges. */
export type GoalStatus = "planning" | "proposed" | "running" | "paused" | "review" | "done" | "cancelled";
/** `draft`: proposed. `review`: the manager has to look at it. `stopped`: needs the owner, `note` says why. */
export type TaskStatus = "draft" | "ready" | "running" | "review" | "done" | "stopped" | "cancelled";

export interface Task {
  /** Unique in its goal: "T1". */
  id: string;
  title: string;
  instructions: string;
  agent_id: string;
  agent_name: string;
  /** Tasks that must be done first. Never circular. */
  depends_on: string[];
  status: TaskStatus;
  /** How often the manager sent it back. */
  rounds: number;
  /** What the manager wants changed, for the next run. */
  feedback: string | null;
  /** The agent's own account of its work. */
  report: string | null;
  note: string | null;
  session_id: string | null;
  /** Its copy, from its start until it is accepted. */
  worktree: Worktree | null;
  /** Last commit of its finished work. What the manager accepts must still be this. */
  tip: string | null;
}

/** A project folder on this computer that goals can be given to. */
export interface ProjectFolder {
  id: string;
  name: string;
  folder: string;
  created_at: string;
}

/** A sub-agent that the manager made for one goal. Its id starts with `goal:<goal id>:`. */
export interface TeamMember {
  id: string;
  name: string;
  /** What it is there for, in the manager's words. */
  role: string;
}

/** A goal has a plan of its own before anything starts. */
export type GoalMode = Exclude<AgentMode, "plan">;

/** Something the owner wants done, split into tasks by a manager agent. */
export interface Goal {
  id: string;
  text: string;
  manager_id: string;
  manager_name: string;
  /** The project folder it was given to. Missing on goals from before protocol 6. */
  folder?: string;
  /** For its sub-agents. The manager only reads. Missing means `auto`. */
  mode?: GoalMode;
  /** Sub-agents made for this goal. Without it, the work goes to agents from the portal. */
  team?: TeamMember[];
  status: GoalStatus;
  /** Names the proposed tasks. A new proposal has a new one. */
  plan: string;
  /** The owner said yes to the first plan. */
  approved: boolean;
  /** What the owner has to know or decide. */
  note: string | null;
  /** While paused: tasks the owner has to decide about before it can go on. */
  waits_for: string[];
  /** Last commit this program put on the goal's branch. Anything else there came from somewhere else. */
  tip: string;
  /** The manager's last words. */
  summary: string | null;
  /** From the owner, for the manager's next turn. */
  message: string | null;
  session_id: string | null;
  /** Where accepted work comes together, on a branch of its own. Null once merged or cleared away. */
  worktree: Worktree | null;
  tasks: Task[];
  /** Oldest first. */
  log: { at: string; text: string }[];
  created_at: string;
  ended_at: string | null;
}

/** A copy of a project: a Git worktree on a branch of its own. */
export interface Worktree {
  /** The agent it belongs to, or the goal or task. */
  agent_id: string;
  /** The project folder when the copy was made. For a task, the goal's copy. */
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
  /** Newest first. */
  "goals.list": { params: Record<string, never>; result: Goal[] };
  /** By name. */
  "projects.list": { params: Record<string, never>; result: ProjectFolder[] };
  /** Refused when a goal could not work there: no Git repository, no commit, or no branch. Returns the known one if it is there already. */
  "projects.add": { params: { folder: string }; result: ProjectFolder };
  /** Only forgets it. The folder and its goals stay. */
  "projects.remove": { params: { project_id: string }; result: true };
  /** With a project, the goal gets a manager of its own, which makes its sub-agents. With `manager_id`, an agent from the portal manages. */
  "goals.create": { params: { text: string; project_id?: string; manager_id?: string; mode?: GoalMode }; result: Goal };
  /** For the manager or a sub-agent of a goal with a team of its own, not while it works. What it did so far is passed on. */
  "goals.use_account": { params: { goal_id: string; agent_id: string; account_id: string }; result: true };
  /** For every turn that starts from now on. */
  "goals.set_mode": { params: { goal_id: string; mode: GoalMode }; result: Goal };
  /** From the next message on. */
  "agents.set_mode": { params: { agent_id: string; mode: AgentMode | null }; result: true };
  /** The owner's yes to all proposed tasks. `plan` is what was on screen: refused when it is another one by now. */
  "goals.start": { params: { goal_id: string; plan: string }; result: Goal };
  /** The owner's no to tasks proposed after the first plan. The rest of the goal goes on. */
  "goals.drop": { params: { goal_id: string; plan: string }; result: Goal };
  /** For the manager: a change to the plan, an answer, or more work. Also ends a pause. */
  "goals.message": { params: { goal_id: string; text: string }; result: Goal };
  /** Tasks that run go on, nothing new starts. */
  "goals.pause": { params: { goal_id: string }; result: Goal };
  /** Stopped tasks run again. Refused while `waits_for` names some. */
  "goals.resume": { params: { goal_id: string }; result: Goal };
  /** Stops its agents and removes the copies. Branches with work that was not merged stay. */
  "goals.cancel": { params: { goal_id: string }; result: Goal };
  /** Adds a task that merges the base branch into the goal's work, for when it moved on. */
  "goals.update": { params: { goal_id: string }; result: Goal };
  /** Merges the goal's branch into `base`, in the project folder. */
  "goals.merge": { params: { goal_id: string; base: string }; result: Goal };
  /** Everything accepted so far, or with `task_id` the work of that task. */
  "goals.changes": { params: { goal_id: string; task_id?: string }; result: Changes };
  "goals.diff": { params: { goal_id: string; task_id?: string; path: string }; result: TextView };
  /** Runs a stopped task again, in the same copy and conversation. */
  "tasks.retry": { params: { goal_id: string; task_id: string }; result: Goal };
  /** The owner accepts a task instead of the manager. */
  "tasks.accept": { params: { goal_id: string; task_id: string }; result: Goal };
  /** Stops every agent on this computer, takes back what is queued, and pauses every goal. */
  "stop_all": { params: Record<string, never>; result: true };
  /** Oldest first. The first is the login that was there before, and can't be removed. */
  "accounts.list": { params: Record<string, never>; result: AccountInfo[] };
  /** Makes the place for a login. The owner signs in with the vendor's own program. */
  "accounts.add": { params: { provider: ProviderId; name: string }; result: AccountInfo };
  "accounts.check": { params: { account_id: string }; result: AccountCheck };
  /** Signs out and forgets it. Refused while an agent uses it. `folder` stays, with its conversations. */
  "accounts.remove": { params: { account_id: string }; result: { folder: string } };
  /** The owner says a reached limit no longer holds. */
  "accounts.unblock": { params: { account_id: string }; result: true };
  /** What another account would be told about the agent's conversation so far. Empty when there is none. */
  "agents.handoff": { params: { agent_id: string }; result: Handoff };
  /**
   * From the next message on. Conversations don't move between accounts, so `handoff` opens a new one. Refused when the
   * agent has worked since `last_run_id`.
   */
  "agents.use_account": { params: { agent_id: string; account_id: string; handoff: string; last_run_id?: string | null }; result: true };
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

export type RuntimePush = { event: RunEventRecord } | { goal: Goal } | { accounts: AccountInfo[] };

/** What the runtime offers to the socket server. */
export type RuntimeHandlers = {
  [M in Exclude<RuntimeMethod, "subscribe">]: (
    params: RuntimeMethods[M]["params"],
  ) => RuntimeMethods[M]["result"] | Promise<RuntimeMethods[M]["result"]>;
};
