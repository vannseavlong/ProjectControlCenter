import type { AccountInfo, AgentInfo, Approval, Goal, Run, RunEvent, RunEventRecord, RuntimeStatus, Task } from "@pcc/protocol";
import { describe, expect, it } from "vitest";
import { describeUsage } from "./format";
import { agentState, currentLimits, limitHolds, byProject, currentRun, CUT, goalIsOpen, goalNeedsOwner, isWorking, knownAgents, initialState, openApprovals, reduce, runsOf, taskColumns, type State } from "./state";

const run = (id: string, status: Run["status"], fields: Partial<Run> = {}): Run => ({
  id,
  agent_id: "a1",
  agent_name: "Ada",
  command_id: null,
  goal_id: null,
  task_id: null,
  instruction: "Fix it",
  cwd: "/tmp",
  session_id: null,
  account_id: null,
  input_tokens: null,
  output_tokens: null,
  cost_usd: null,
  status,
  result: null,
  started_at: `2026-01-01T00:00:0${id.slice(1)}.000Z`,
  ended_at: null,
  ...fields,
});
const agent = (fields: Partial<AgentInfo> = {}): AgentInfo => ({
  id: "a1",
  name: "Ada",
  project_name: "Portal",
  folder: "/tmp",
  brief: "",
  status: "active",
  full_access: false, mode: null,
  account_id: "claude",
  last_run: null,
  worktree: null,
  ...fields,
});
const approval = (id: string, status: Approval["status"] = "pending"): Approval => ({
  id,
  run_id: "r1",
  agent_id: "a1",
  tool: "Bash",
  detail: "ls",
  status,
  created_at: `2026-01-01T00:00:0${id.slice(1)}.000Z`,
  answered_at: null,
});
const status = (fields: Partial<RuntimeStatus> = {}): RuntimeStatus => ({
  protocol: 2,
  device_id: "d1",
  device_name: "Laptop",
  max_parallel: 3,
  active: [],
  queued: [],
  approvals: [],
  ...fields,
});
const event = (value: RunEvent, seq: number | null = null, runId = "r1"): RunEventRecord => ({
  seq,
  run_id: runId,
  at: "2026-01-01T00:00:00.000Z",
  event: value,
});
const after = (...records: RunEventRecord[]): State =>
  records.reduce((state, record) => reduce(state, { type: "event", record }), reduce(initialState, { type: "status", status: status() }));

describe("reduce", () => {
  it("replaces the text being written with the finished one", () => {
    const writing = after(event({ type: "text_delta", text: "Hel" }), event({ type: "text_delta", text: "lo" }));
    expect(writing.drafts.r1).toBe("Hello");
    const written = reduce(writing, { type: "event", record: event({ type: "text", text: "Hello" }, 5) });
    expect(written.drafts.r1).toBeUndefined();
    expect(written.events.r1).toHaveLength(1);
  });

  it("shows events once and in order when a read crosses with live ones", () => {
    const live = after(event({ type: "text", text: "two" }, 2));
    const read = [event({ type: "text", text: "one" }, 1), event({ type: "text", text: "two" }, 2)];
    expect(reduce(live, { type: "events", runId: "r1", events: read }).events.r1!.map(({ seq }) => seq)).toEqual([1, 2]);
  });

  it("does not bring an ended run back with an older read", () => {
    const ended = after(event({ type: "run_changed", run: run("r1", "done") }));
    expect(reduce(ended, { type: "history", runs: [run("r1", "running")] }).runs.r1!.status).toBe("done");
  });

  it("drops runs and questions that ended while the connection was gone", () => {
    const before = after(
      event({ type: "run_changed", run: run("r1", "waiting") }),
      event({ type: "approval_changed", approval: approval("q1") }),
    );
    const back = reduce(reduce(before, { type: "lost" }), { type: "status", status: status() });
    expect(back.runs.r1).toBeUndefined();
    expect(openApprovals(back)).toEqual([]);
  });

  it("removes a question once it is answered, whoever answered it", () => {
    const asked = after(
      event({ type: "approval_changed", approval: approval("q2") }),
      event({ type: "approval_changed", approval: approval("q1") }),
    );
    expect(openApprovals(asked).map(({ id }) => id)).toEqual(["q1", "q2"]);
    const answered = reduce(asked, { type: "event", record: event({ type: "approval_changed", approval: approval("q1", "allowed") }) });
    expect(openApprovals(answered).map(({ id }) => id)).toEqual(["q2"]);
  });

  it("keeps the agents it knows when a later read fails", () => {
    const known = reduce(initialState, { type: "agents", agents: [agent({ last_run: run("r1", "done") })] });
    const failed = reduce(known, { type: "agents_failed", error: "no network" });
    expect(failed.agents).toHaveLength(1);
    expect(failed.agentsError).toBe("no network");
    expect(runsOf(failed, "a1")).toHaveLength(1);
  });
});

it("marks text whose beginning was missed", () => {
  const joined = reduce(initialState, { type: "status", status: status({ active: [run("r1", "running"), run("r2", "waiting")] }) });
  expect(joined.drafts).toEqual({ r1: CUT });
  const writing = reduce(joined, { type: "event", record: event({ type: "text_delta", text: "llo" }) });
  expect(writing.drafts.r1).toBe(`${CUT}llo`);
});

describe("knownAgents", () => {
  const working = after(event({ type: "run_changed", run: run("r1", "running") }));

  it("shows a working agent although the sheet can't be read", () => {
    expect(knownAgents(reduce(working, { type: "agents_failed", error: "offline" }))).toMatchObject([{ id: "a1", name: "Ada" }]);
  });

  it("does not bring agents back that left this computer, unless they still work", () => {
    const read = reduce(working, { type: "agents", agents: [] });
    expect(knownAgents(read)).toHaveLength(1);
    expect(knownAgents(reduce(read, { type: "event", record: event({ type: "run_changed", run: run("r1", "done") }) }))).toEqual([]);
  });
});

describe("agentState", () => {
  it("shows the most urgent state and never a guess", () => {
    const open = after();
    expect(agentState(open, agent())).toBe("ready");
    expect(agentState(open, agent({ status: "paused" }))).toBe("paused");
    expect(agentState(after(event({ type: "run_changed", run: run("r1", "failed") })), agent())).toBe("problem");
    const busy = after(
      event({ type: "run_changed", run: run("r1", "waiting") }),
      event({ type: "run_changed", run: run("r2", "queued") }),
    );
    expect(agentState(busy, agent())).toBe("waiting");
    expect(agentState(reduce(busy, { type: "lost" }), agent())).toBe("unknown");
  });
});

it("groups agents by project, unknown projects last", () => {
  const groups = byProject([agent({ project_name: null }), agent({ project_name: "Web" }), agent({ project_name: "App" }), agent({ project_name: "Web" })]);
  expect(groups.map(({ project, agents }) => [project, agents.length])).toEqual([["App", 1], ["Web", 2], [null, 1]]);
});

describe("goals", () => {
  const goal = (id: string, status: Goal["status"]) => ({ id, status, tasks: [] }) as unknown as Goal;
  const task = (id: string, ...depends_on: string[]) => ({ id, depends_on }) as Task;

  it("replaces a known goal in place and puts a new one first", () => {
    let state = reduce(initialState, { type: "goals", goals: [goal("g2", "running"), goal("g1", "running")] });
    state = reduce(state, { type: "goal", goal: goal("g1", "review") });
    state = reduce(state, { type: "goal", goal: goal("g3", "planning") });
    expect(state.goals.map(({ id, status }) => `${id} ${status}`)).toEqual(["g3 planning", "g2 running", "g1 review"]);
  });

  it("knows what is open and what waits for the owner", () => {
    expect((["planning", "proposed", "running", "paused", "review", "done", "cancelled"] as const).map((status) => [goalIsOpen(goal("g", status)), goalNeedsOwner(goal("g", status))])).toEqual([
      [true, false], [true, true], [true, false], [true, true], [true, true], [false, false], [false, false],
    ]);
  });

  it("puts each task in the column after everything it waits for", () => {
    const columns = taskColumns([task("T1"), task("T2"), task("T3", "T1", "T2"), task("T4", "T1"), task("T5", "T3", "T1")]);
    expect(columns.map((column) => column.map(({ id }) => id))).toEqual([["T1", "T2"], ["T3", "T4"], ["T5"]]);
    expect(taskColumns([])).toEqual([]);
  });

  it("finds the run of a task, and the manager's own", () => {
    const runs = [run("r1", "done", { goal_id: "g", task_id: "T1" }), run("r2", "waiting", { goal_id: "g", task_id: "T1" }), run("r3", "running", { goal_id: "g" })];
    const state: State = { ...initialState, runs: Object.fromEntries(runs.map((item) => [item.id, item])) };
    expect(currentRun(state, "g", "T1")?.id).toBe("r2");
    expect(currentRun(state, "g", null)?.id).toBe("r3");
    expect(currentRun(state, "g", "T2")).toBeUndefined();
  });
});

it("gives agents without an account of their own the first one, and forgets limits that are over", () => {
  const week = { runs: 0, unmeasured: 0, input_tokens: 0, output_tokens: 0, cost_usd: null };
  const account = (id: string, agent_ids: string[], limits: AccountInfo["limits"] = []): AccountInfo => ({ id, provider: "claude", name: id, folder: null, limits, created_at: "", agent_ids, week });
  const limit = (window: string, resets_at: string | null) => ({ window, blocked: true, used: 1, resets_at, at: "" });
  const first = account("claude", [], [limit("old", "2026-01-01T00:00:00Z"), limit("new", "2026-01-03T00:00:00Z"), limit("open", null)]);
  let state = reduce(initialState, { type: "agents", agents: [agent(), agent({ id: "a2" })] });
  state = reduce(state, { type: "accounts", accounts: [first, account("work", ["a2"])] });
  expect(state.agents?.map(({ account_id }) => account_id)).toEqual(["claude", "work"]);
  const now = Date.parse("2026-01-02T00:00:00Z");
  expect(currentLimits(first, now).map(({ window }) => window)).toEqual(["new", "open"]);
  expect(first.limits.map((each) => limitHolds(each, now))).toEqual([false, true, true]);
});

it("never shows usage that was not reported as zero", () => {
  const week = { runs: 3, unmeasured: 1, input_tokens: 1_200, output_tokens: 30, cost_usd: null };
  expect(describeUsage(week).join("; ")).toMatch(/^3 runs; 1\.2K tokens read, 30 written; 1 of them gave no token count, so this is incomplete$/);
  expect(describeUsage({ ...week, runs: 1, unmeasured: 1 })).toEqual(["1 run", "No token count was reported, so this is incomplete"]);
});

describe("isWorking", () => {
  const having = (runs: Run[], goals: Goal[] = []): State => ({ ...initialState, runs: Object.fromEntries(runs.map((one) => [one.id, one])), goals });
  it("holds back an update while anything would be cut short", () => {
    for (const one of ["queued", "running", "waiting"] as const) expect(isWorking(having([run("r1", one)]))).toBe(true);
    expect(isWorking(having([], [{ status: "planning" } as Goal]))).toBe(true);
  });
  it("does not for what has ended or is paused", () => {
    expect(isWorking(having([run("r1", "done"), run("r2", "interrupted")], [{ status: "paused" } as Goal]))).toBe(false);
  });
});
