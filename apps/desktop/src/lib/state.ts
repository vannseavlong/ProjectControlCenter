import type { AgentInfo, Approval, Run, RunEventRecord, RuntimeStatus, Worktree } from "@pcc/protocol";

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
  /** Stored events by run, oldest first. */
  events: Record<string, RunEventRecord[]>;
  /** Text being written, by run. Starts with `CUT` when its beginning was missed. The stored event with the whole text replaces it. */
  drafts: Record<string, string>;
  limit: Limit | null;
}

export type Limit = Extract<RunEventRecord["event"], { type: "limit" }> & { at: string };

export const CUT = "…";

export const initialState: State = {
  connection: "connecting",
  status: null,
  agents: null,
  agentsError: null,
  runs: {},
  approvals: {},
  events: {},
  drafts: {},
  limit: null,
};

export type Action =
  | { type: "lost" }
  | { type: "status"; status: RuntimeStatus }
  | { type: "agents"; agents: AgentInfo[] }
  | { type: "agents_failed"; error: string }
  | { type: "worktree"; agentId: string; worktree: Worktree | null }
  | { type: "history"; runs: Run[] }
  | { type: "events"; runId: string; events: RunEventRecord[] }
  | { type: "event"; record: RunEventRecord };

const ENDED = new Set<Run["status"]>(["done", "failed", "stopped", "interrupted"]);
export const isOver = (run: Run): boolean => ENDED.has(run.status);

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
      return { ...state, connection: "lost", drafts: {} };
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
      if (event.type === "limit") next.limit = { ...event, at: record.at };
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
    if (agents.has(run.agent_id) || (state.agents && isOver(run))) continue;
    agents.set(run.agent_id, {
      id: run.agent_id,
      name: run.agent_name,
      project_name: null,
      folder: run.cwd,
      brief: "",
      status: "active",
      full_access: false,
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

/** Agents by project. Agents whose project is unknown come last. */
export function byProject(agents: AgentInfo[]): { project: string | null; agents: AgentInfo[] }[] {
  const groups = new Map<string | null, AgentInfo[]>();
  for (const agent of agents) groups.set(agent.project_name, [...(groups.get(agent.project_name) ?? []), agent]);
  return [...groups]
    .map(([project, members]) => ({ project, agents: members }))
    .sort((a, b) => (a.project === null ? 1 : b.project === null ? -1 : a.project.localeCompare(b.project)));
}
