import type { AccountInfo, AgentInfo, Approval, Goal, Run } from "@pcc/protocol";
import { describe, expect, it } from "vitest";
import { forSpeech, readReply, understand, type Context } from "./commands";
import { initialState, type State } from "./state";

const agent = (id: string, name: string, fields: Partial<AgentInfo> = {}) =>
  ({ id, name, project_name: "Shop", folder: "/shop", brief: "", status: "active", full_access: false, account_id: "claude", last_run: null, worktree: null, ...fields }) as AgentInfo;
const run = (id: string, agent_id: string, agent_name: string, status: Run["status"], instruction = "Fix the cart") =>
  ({ id, agent_id, agent_name, status, instruction, started_at: `2026-01-01T00:00:0${id.slice(1)}.000Z`, goal_id: null, task_id: null }) as Run;
const goal = (id: string, text: string, status: Goal["status"]) => ({ id, text, status, tasks: [] }) as unknown as Goal;

const state: State = {
  ...initialState,
  connection: "open",
  agents: [agent("a", "Ada"), agent("t", "Ada Two"), agent("q", "QA Bot"), agent("f", "Front-End Dev"), agent("g", "Grace"), agent("p", "Pauline", { status: "paused" })],
  runs: { r1: run("r1", "a", "Ada", "running"), r2: run("r2", "a", "Ada", "queued", "Then commit"), r3: run("r3", "q", "QA Bot", "waiting"), r4: run("r4", "g", "Grace", "done", "Write docs") },
  approvals: { p1: { id: "p1", run_id: "r3", agent_id: "q", created_at: "2026-01-01" } as Approval },
  goalsRead: true,
  accounts: [{ id: "claude", name: "Claude", limits: [] } as unknown as AccountInfo],
  goals: [goal("g1", "Add a dark mode", "running"), goal("g2", "Speed up the checkout", "paused"), goal("g3", "Old thing", "done")],
};
const nowhere: Context = { agentId: null, goalId: null };
const hear = (text: string, context: Partial<Context> = {}, from = state) => understand(text, from, { ...nowhere, ...context }, 0);
const sent = (agentId: string, text: string) => ({ kind: "confirm", click: false, action: { type: "send", agentId, text } });

describe("understand", () => {
  it.each([
    ["Tell Ada to fix the tests.", "a", "Fix the tests."],
    ["please ask Ada Two to commit, then push", "t", "Commit, then push"],
    ["Tell front end dev to use tabs", "f", "Use tabs"],
    ["tell Q A bot that main moved", "q", "Main moved"],
    ["Tell Grase to go on", "g", "Go on"],
    ["message QA run everything", "q", "Run everything"],
    ["Ask Ada: what's in Cart.tsx?", "a", "What's in Cart.tsx?"],
    ["Ada, look at the footer", "a", "Look at the footer"],
    ["tell QA not to deploy", "q", "Not to deploy"],
    ["tell QA but wait", "q", "But wait"],
    ["Ada, two tests fail", "a", "Two tests fail"],
    ["Tell Ada, don't deploy", "a", "Don't deploy"],
    ["Ada two tests fail", "t", "Tests fail"],
  ])("%s", (said, id, text) => expect(hear(said)).toMatchObject(sent(id, text)));

  it("sends what has no name to the agent on screen, and only there", () => {
    expect(hear("Stop using tabs", { agentId: "g" })).toMatchObject(sent("g", "Stop using tabs"));
    expect(hear("don't stop Ada", { agentId: "g" })).toMatchObject(sent("g", "Don't stop Ada"));
    expect(hear("Make it blue")).toEqual({ kind: "unknown" });
    expect(hear(" . ")).toEqual({ kind: "unknown" });
    expect(hear("Grace period is wrong", { agentId: "a" })).toMatchObject({ kind: "choose", options: [{ command: sent("a", "Grace period is wrong") }, { command: sent("g", "Period is wrong") }] });
    expect(hear("tell Ada and Grace to commit")).toEqual({ kind: "answer", text: "One agent at a time, please." });
    expect(hear("tell grade a story")).toMatchObject(sent("g", "A story"));
  });

  it("stops exactly what is on screen, after a click", () => {
    expect(hear("Stop Ada")).toMatchObject({ kind: "confirm", click: true, detail: "Ends: Fix the cart\nTakes back: Then commit", action: { type: "stop", runIds: ["r1", "r2"] } });
    expect(hear("stop", { agentId: "q" })).toMatchObject({ action: { runIds: ["r3"] } });
    expect(hear("stop")).toMatchObject({ kind: "answer" });
    expect(hear("Stop Grace")).toEqual({ kind: "answer", text: "Grace is not working." });
    expect(hear("stop everything!")).toMatchObject({ kind: "confirm", click: true, detail: expect.stringMatching(/Right now: 3 runs, 1 goal/), action: { type: "stop_all" } });
  });

  it("never makes a message of what was meant to stop agents", () => {
    for (const said of ["stop everything now", "Stop. Stop everything.", "stop all of them", "stop all goals"]) expect(hear(said, { agentId: "g" })).toMatchObject({ action: { type: "stop_all" } });
    for (const said of ["stop the goal", "stop Ada and QA Bot", "pause everything", "yes, allow it", "stop everyone from pushing"]) expect(hear(said, { agentId: "g" })).toMatchObject({ kind: "answer" });
  });

  it("does not take unknown for nothing", () => {
    expect(hear("what needs me", {}, { ...state, approvals: {}, goals: [], goalsRead: false })).toMatchObject({ text: expect.stringMatching(/goals could not be read/) });
    for (const said of ["what is running", "what needs me"]) expect(hear(said, {}, { ...state, connection: "lost" })).toMatchObject({ text: expect.stringMatching(/not connected/) });
  });

  it("tells what is going on", () => {
    expect(hear("What's running?")).toEqual({ kind: "answer", text: "Ada is working. QA Bot waits for your answer. A goal needs your decision: Speed up the checkout." });
    expect(hear("What is blocked")).toMatchObject({ text: expect.stringMatching(/^QA Bot waits/) });
    expect(hear("How is Ada doing?")).toEqual({ kind: "answer", text: "Ada is working on: Fix the cart" });
    expect(hear("what needs me", {}, { ...state, approvals: {}, goals: [] })).toEqual({ kind: "answer", text: "Nothing waits for you." });
    expect(hear("status", {}, { ...state, agents: null })).toMatchObject({ text: expect.stringMatching(/may be out of date/) });
  });

  it("never answers an agent's question", () => {
    for (const said of ["Allow it", "approve", "Deny that", "merge the goal"]) expect(hear(said, { agentId: "q" })).toMatchObject({ kind: "answer" });
  });

  it("opens things", () => {
    expect(hear("open QA bot")).toMatchObject({ kind: "open", place: { agent: "q" } });
    expect(hear("show me the accounts")).toMatchObject({ place: "accounts" });
    expect(hear("open the goal about dark mode")).toMatchObject({ place: { goal: "g1" } });
    expect(hear("New goal: Add a Dark mode, please")).toMatchObject({ place: { newGoal: "Add a Dark mode, please" } });
    expect(hear("open Bob")).toMatchObject({ kind: "answer", text: expect.stringMatching(/no agent called “bob”/) });
  });

  it("pauses and continues goals", () => {
    expect(hear("pause the goal")).toMatchObject({ kind: "confirm", action: { type: "pause", goalId: "g1" } });
    expect(hear("resume goal checkout")).toMatchObject({ action: { type: "resume", goalId: "g2" } });
    expect(hear("resume goal dark")).toMatchObject({ kind: "answer" });
    expect(hear("resume this goal", { goalId: "g1" })).toEqual({ kind: "answer", text: "The goal on screen can't be resumed: working." });
    const two = { ...state, goals: [...state.goals, goal("g4", "Other", "planning")] };
    expect(hear("pause the goal", {}, two)).toMatchObject({ kind: "choose", options: [{ label: "Add a dark mode" }, { label: "Other" }] });
    expect(hear("pause the goal", { goalId: "g4" }, two)).toMatchObject({ action: { goalId: "g4" } });
  });

  it("asks when several agents fit, and sends nothing to one that takes no messages", () => {
    const twins = { ...state, agents: [agent("1", "Dev Shop"), agent("2", "Dev Blog", { project_name: "Blog" })] };
    expect(hear("tell dev to commit", {}, twins)).toMatchObject({ kind: "choose", options: [{ label: "Dev Shop, Shop", command: sent("1", "Commit") }, { command: sent("2", "Commit") }] });
    expect(hear("tell Pauline to commit")).toMatchObject({ kind: "answer", text: expect.stringMatching(/paused/) });
    expect(hear("pause Ada")).toMatchObject({ kind: "answer", text: expect.stringMatching(/stop Ada/) });
    expect(hear("tell Ida to commit")).toMatchObject({ kind: "answer" });
  });
});

it("reads a yes or no only when nothing else was said", () => {
  expect(["Yes.", "Do it", "send it!"].map(readReply)).toEqual(["yes", "yes", "yes"]);
  expect(["No", "Never mind.", "cancel"].map(readReply)).toEqual(["no", "no", "no"]);
  expect(["yes but later", "no tests ran", "send it to Ada"].map(readReply)).toEqual([null, null, null]);
});

it("reads answers aloud without code, and not to the end", () => {
  expect(forSpeech("# Done\n\n- Fixed `cart.ts`\n- See [the docs](https://x.y)\n```ts\nx\n```")).toBe("Done. Fixed cart.ts. See the docs.");
  const long = forSpeech("This is a sentence that goes on for a while. ".repeat(20));
  expect(long.length).toBeLessThan(320);
  expect(long).toMatch(/while\. The rest is on screen\.$/);
});
