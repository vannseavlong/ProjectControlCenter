import type { AccountInfo, AccountLimit, AgentInfo, AgentMode, Approval, Goal, ProjectFolder, Run, RunEventRecord, RuntimeStatus, Task, Worktree } from "@pcc/protocol";

/** Everything the window shows. Changed only through `reduce`. */
export interface State {
  connection: "connecting" | "open" | "lost";
  status: RuntimeStatus | null;
  /** Null until read once. */
  agents: AgentInfo[] | null;
  /** Set when the last read of `agents` failed. `agents` is then what was read before. */
  agentsError: string | null;
  /** Known runs by id. */
  runs: Record<string, Run>;
  approvals: Record<string, Approval>;
  /** Folders that goals can be given to, by name. Null until read. */
  projects: ProjectFolder[] | null;
  /** Newest first. */
  goals: Goal[];
  /** False until they were read over this connection: an empty list then means nothing. */
  goalsRead: boolean;
  /** Oldest first. Empty until read. */
  accounts: AccountInfo[];
  /** Stored events by run, oldest first. */
  events: Record<string, RunEventRecord[]>;
  /** Text being written, by run. Starts with `CUT` when its beginning was missed. The stored event with the whole text replaces it. */
  drafts: Record<string, string>;
}

export const CUT = "…";

export const initialState: State = {
  connection: "connecting",
  status: null,
  agents: null,
  agentsError: null,
  runs: {},
  approvals: {},
  projects: null,
  goals: [],
  goalsRead: false,
  accounts: [],
  events: {},
  drafts: {},
};

export type Action =
  | { type: "lost" }
  | { type: "status"; status: RuntimeStatus }
  | { type: "agents"; agents: AgentInfo[] }
  | { type: "agents_failed"; error: string }
  | { type: "worktree"; agentId: string; worktree: Worktree | null }
  | { type: "mode"; agentId: string; mode: AgentMode | null }
  | { type: "projects"; projects: ProjectFolder[] }
  | { type: "goals"; goals: Goal[] }
  | { type: "goal"; goal: Goal }
  | { type: "accounts"; accounts: AccountInfo[] }
  | { type: "history"; runs: Run[] }
  | { type: "events"; runId: string; events: RunEventRecord[] }
  | { type: "event"; record: RunEventRecord };

const ENDED = new Set<Run["status"]>(["done", "failed", "stopped", "interrupted"]);
export const isOver = (run: Run): boolean => ENDED.has(run.status);

/** Something would be cut short if the runtime ended now. */
export const isWorking = (state: State): boolean =>
  Object.values(state.runs).some((run) => !isOver(run)) || state.goals.some(({ status }) => status === "planning" || status === "running");

/** A read that crossed with an event must not bring an ended run back to life. */
function mergeRuns(known: Record<string, Run>, runs: Run[]): Record<string, Run> {
  const merged = { ...known };
  for (const run of runs) {
    const before = merged[run.id];
    if (!before || !isOver(before) || isOver(run)) merged[run.id] = run;
  }
  return merged;
}

function mergeEvents(known: RunEventRecord[] = [], added: RunEventRecord[]): RunEventRecord[] {
  const bySeq = new Map([...known, ...added].map((record) => [record.seq, record]));
  return [...bySeq.values()].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _removed, ...rest } = record;
  void _removed;
  return rest;
}

export function reduce(state: State, action: Action): State {
  switch (action.type) {
    case "lost":
      return { ...state, connection: "lost", drafts: {}, goalsRead: false };
    case "status": {
      const { active, queued, approvals } = action.status;
      const current = new Set([...active, ...queued].map(({ id }) => id));
      // Runs that ended while the connection was gone. Their details come with the next history.
      const runs = Object.fromEntries(
        Object.entries(state.runs).filter(([id, run]) => isOver(run) || current.has(id)),
      );
      return {
        ...state,
        connection: "open",
        status: action.status,
        runs: { ...runs, ...Object.fromEntries([...active, ...queued].map((run) => [run.id, run])) },
        drafts: Object.fromEntries(active.filter(({ status }) => status === "running").map(({ id }) => [id, CUT])),
        approvals: Object.fromEntries(approvals.map((approval) => [approval.id, approval])),
      };
    }
    case "agents":
      return {
        ...state,
        agents: action.agents,
        agentsError: null,
        runs: mergeRuns(state.runs, action.agents.flatMap(({ last_run }) => last_run ?? [])),
      };
    case "agents_failed":
      return { ...state, agentsError: action.error };
    case "worktree":
      return {
        ...state,
        agents: state.agents?.map((agent) => (agent.id === action.agentId ? { ...agent, worktree: action.worktree } : agent)) ?? null,
      };
    case "mode":
      return { ...state, agents: state.agents?.map((agent) => (agent.id === action.agentId ? { ...agent, mode: action.mode } : agent)) ?? null };
    case "projects":
      return { ...state, projects: action.projects };
    case "goals":
      return { ...state, goals: action.goals, goalsRead: true };
    case "goal": {
      const { goal } = action;
      const isKnown = state.goals.some(({ id }) => id === goal.id);
      return { ...state, goals: isKnown ? state.goals.map((known) => (known.id === goal.id ? goal : known)) : [goal, ...state.goals] };
    }
    case "accounts": {
      const { accounts } = action;
      const accountOf = (agentId: string) => (accounts.find(({ agent_ids }) => agent_ids.includes(agentId)) ?? accounts[0])?.id ?? "";
      return { ...state, accounts, agents: state.agents?.map((agent) => ({ ...agent, account_id: accountOf(agent.id) })) ?? null };
    }
    case "history":
      return { ...state, runs: mergeRuns(state.runs, action.runs) };
    case "events":
      return { ...state, events: { ...state.events, [action.runId]: mergeEvents(state.events[action.runId], action.events) } };
    case "event":
      return applyEvent(state, action.record);
  }
}

function applyEvent(state: State, record: RunEventRecord): State {
  const { run_id: runId, event } = record;
  switch (event.type) {
    case "run_changed":
      return {
        ...state,
        runs: mergeRuns(state.runs, [event.run]),
        drafts: isOver(event.run) ? without(state.drafts, runId) : state.drafts,
      };
    case "approval_changed": {
      const others = without(state.approvals, event.approval.id);
      return {
        ...state,
        approvals: event.approval.status === "pending" ? { ...others, [event.approval.id]: event.approval } : others,
      };
    }
    case "text_delta":
      return { ...state, drafts: { ...state.drafts, [runId]: (state.drafts[runId] ?? "") + event.text } };
    default: {
      const next = { ...state, events: { ...state.events, [runId]: mergeEvents(state.events[runId], [record]) } };
      if (event.type !== "limit") next.drafts = without(state.drafts, runId); // What was being written is complete now.
      return next;
    }
  }
}

/** An agent's runs, oldest first. */
export function runsOf(state: State, agentId: string): Run[] {
  return Object.values(state.runs)
    .filter((run) => run.agent_id === agentId)
    .sort((a, b) => a.started_at.localeCompare(b.started_at) || a.id.localeCompare(b.id));
}

/**
 * The agents to show. Those that only appear in runs are included, so a working agent can be stopped
 * also when the sheet can't be read.
 */
export function knownAgents(state: State): AgentInfo[] {
  const agents = new Map((state.agents ?? []).map((agent) => [agent.id, agent]));
  for (const run of Object.values(state.runs)) {
    if (run.agent_id.startsWith("goal:")) continue; // Of a goal's own team, shown there.
    if (agents.has(run.agent_id) || (state.agents && isOver(run))) continue;
    agents.set(run.agent_id, {
      id: run.agent_id,
      name: run.agent_name,
      project_name: null,
      folder: run.cwd,
      brief: "",
      status: "active",
      full_access: false,
      mode: null,
      account_id: "",
      last_run: null,
      worktree: null,
    });
  }
  return [...agents.values()];
}

/** Open questions, oldest first. */
export function openApprovals(state: State): Approval[] {
  return Object.values(state.approvals).sort((a, b) => a.created_at.localeCompare(b.created_at));
}

export type AgentState = "waiting" | "working" | "queued" | "paused" | "problem" | "ready" | "unknown";

/** What an agent does right now. `unknown` while the runtime can't be reached: the last state may be out of date. */
export function agentState(state: State, agent: AgentInfo): AgentState {
  if (state.connection !== "open") return "unknown";
  const runs = runsOf(state, agent.id);
  if (runs.some(({ status }) => status === "waiting")) return "waiting";
  if (runs.some(({ status }) => status === "running")) return "working";
  if (runs.some(({ status }) => status === "queued")) return "queued";
  if (agent.status !== "active") return "paused";
  const last = runs.at(-1);
  return last?.status === "failed" || last?.status === "interrupted" ? "problem" : "ready";
}

const NEEDS_OWNER = new Set<Goal["status"]>(["proposed", "paused", "review"]);
export const goalIsOpen = ({ status }: Goal): boolean => status !== "done" && status !== "cancelled";
export const goalNeedsOwner = ({ status }: Goal): boolean => NEEDS_OWNER.has(status);

/** The run that works on a task right now, or on the goal itself without `taskId`. */
export const currentRun = (state: State, goalId: string, taskId: string | null): Run | undefined =>
  Object.values(state.runs).find((run) => run.goal_id === goalId && run.task_id === taskId && !isOver(run));

/** Tasks by how much has to be done before them. What is in one column can run at the same time. */
export function taskColumns(tasks: Task[]): Task[][] {
  const depth = new Map<string, number>();
  const depthOf = (task: Task): number => {
    const known = depth.get(task.id);
    if (known !== undefined) return known;
    depth.set(task.id, 0); // The runtime refuses circles. If there is one, this ends anyway.
    const before = tasks.filter(({ id }) => task.depends_on.includes(id));
    const value = before.length === 0 ? 0 : Math.max(...before.map(depthOf)) + 1;
    depth.set(task.id, value);
    return value;
  };
  const columns: Task[][] = [];
  for (const task of tasks) (columns[depthOf(task)] ??= []).push(task);
  return columns;
}

/** What is still true: a window that was reset says nothing any more. */
export const currentLimits = ({ limits }: AccountInfo, now: number): AccountLimit[] =>
  limits.filter(({ resets_at }) => resets_at === null || Date.parse(resets_at) > now);

export const limitHolds = ({ blocked, resets_at }: AccountLimit, now: number): boolean =>
  blocked && (resets_at === null || Date.parse(resets_at) > now);

/** The reached limit that ends last, because the agents wait for all of them. */
export const reachedLimit = ({ limits }: AccountInfo, now: number): AccountLimit | undefined => {
  const ends = ({ resets_at }: AccountLimit) => (resets_at === null ? Infinity : Date.parse(resets_at));
  return limits.filter((limit) => limitHolds(limit, now)).sort((a, b) => (ends(a) < ends(b) ? 1 : -1))[0];
};

export const agentsOf = (accountId: string, agents: AgentInfo[]): AgentInfo[] => agents.filter(({ account_id }) => account_id === accountId);

/** Agents by project. Agents whose project is unknown come last. */
export function byProject(agents: AgentInfo[]): { project: string | null; agents: AgentInfo[] }[] {
  const groups = new Map<string | null, AgentInfo[]>();
  for (const agent of agents) groups.set(agent.project_name, [...(groups.get(agent.project_name) ?? []), agent]);
  return [...groups]
    .map(([project, members]) => ({ project, agents: members }))
    .sort((a, b) => (a.project === null ? 1 : b.project === null ? -1 : a.project.localeCompare(b.project)));
}
