import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentsTable, commandQueueTable, prepareDeviceTables } from "@pcc/db";
import { createFakeSheet } from "@pcc/db/testing";
import { openLocalDb, type LocalDb } from "@pcc/local-db";
import type { Decision, RunEventRecord } from "@pcc/protocol";
import type { AgentActivity } from "@pcc/types";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { config } from "./config";
import { acquireDeviceLock, loadDeviceId } from "./device";
import { importStateFiles } from "./import-state";
import { recover, rememberProcess } from "./leftover";
import { Presence } from "./presence";
import type { Provider, TurnOptions, TurnResult } from "./provider";
import { claimNextPending } from "./queue";
import { Runtime } from "./runtime";
import { NO_USAGE } from "./turn-process";
import { sheetCall } from "./sheet-call";

const { tabs, calls, install } = createFakeSheet();
const AGENTS = ["_id", "agent_name", "local_project_path", "brief", "status", "last_active", "claude_session_id", "device_id", "full_access"];
const COMMANDS = ["_id", "agent_id", "instruction", "status", "result", "_created_at", "_updated_at"];

const cell = (tab: string, id: string, column: string) => {
  const [header, ...rows] = tabs.get(tab)!;
  return rows.find((row) => row[0] === id)![header!.indexOf(column)];
};
const folder = (name: string) => {
  const path = join(config.stateDir, "projects", name);
  mkdirSync(path, { recursive: true });
  return path;
};
/** Every agent has its own folder unless a test says otherwise. */
const addAgent = (id: string, { device = "mac", status = "active", session = "", fullAccess = "", path = folder(id) } = {}) =>
  tabs.get("agents")!.push([id, id, path, "Be careful", status, "", session, device, fullAccess]);
let clock = 0;
const addCommand = (id: string, agent: string, status = "pending") =>
  tabs.get("command_queue")!.push([id, agent, `do ${id}`, status, "", new Date(++clock * 1000).toISOString(), ""]);
const signal = (kind: string, target: string, device = "mac") => {
  const [header] = tabs.get("run_signals")!;
  const row: Record<string, string> = { _id: `s${++clock}`, signal_id: `s${clock}`, device_id: device, kind, target_id: target };
  tabs.get("run_signals")!.push(header!.map((column) => row[column] ?? ""));
};
const activity = (agent: string): AgentActivity => {
  const [header, row] = tabs.get("devices")!;
  return JSON.parse(row![header!.indexOf("agent_activity")]!)[agent];
};

/** One started turn, driven by the test. */
interface FakeTurn {
  options: TurnOptions;
  answers: [string, Decision][];
  stopped: boolean;
  end(result?: Partial<TurnResult>): void;
}
let turns: FakeTurn[];
const provider: Provider = {
  id: "claude",
  verify: async () => {},
  signInCommand: (folder) => `sign in ${folder}`,
  whoIsSignedIn: async () => ({ signed_in: true, detail: "max" }),
  signOut: async () => {},
  startTurn(options) {
    let resolve!: (result: TurnResult) => void;
    const done = new Promise<TurnResult>((r) => (resolve = r));
    const turn: FakeTurn = {
      options,
      answers: [],
      stopped: false,
      end: (result) => resolve({ outcome: "done", text: "All good.", denied: [], exitCode: 0, usage: NO_USAGE, ...result }),
    };
    turns.push(turn);
    options.onSession(options.resumeSessionId ?? `session-${turns.length}`);
    const stop = () => {
      turn.stopped = true;
      turn.end({ outcome: "stopped", text: "stopped" });
    };
    return { done, answer: (id, decision) => turn.answers.push([id, decision]), stop, kill: stop };
  },
};

let db: LocalDb;
let events: RunEventRecord[];
let presence: Presence;
let runtime: Runtime;

/** One poll, and everything it set off. */
async function poll() {
  await runtime.poll();
  await new Promise((resolve) => setTimeout(resolve, 30));
  await presence.beat();
}
async function end(turn: FakeTurn, result?: Partial<TurnResult>) {
  turn.end(result);
  await new Promise((resolve) => setTimeout(resolve, 20));
  await presence.beat();
}

beforeEach(async () => {
  rmSync(config.stateDir, { recursive: true, force: true });
  mkdirSync(config.stateDir, { recursive: true });
  for (const level of ["log", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
  install((name, value) => vi.stubEnv(name, value));
  tabs.clear();
  tabs.set("agents", [[...AGENTS]]);
  tabs.set("command_queue", [[...COMMANDS]]);
  tabs.set("projects", [["_id", "project_name"]]);
  await prepareDeviceTables();
  turns = [];
  events = [];
  db = openLocalDb(join(config.stateDir, "pcc.db"));
  presence = new Presence({ device_id: "mac", name: "mac", platform: "darwin" });
  runtime = new Runtime({ db, providers: { claude: provider, codex: provider }, presence, deviceId: "mac", publish: (e) => events.push(e), publishGoal: () => {}, publishAccounts: () => {}, onFree: () => {} });
});
afterEach(async () => {
  runtime.kill();
  await runtime.idle();
  db.close();
  vi.restoreAllMocks();
});
afterAll(() => rmSync(config.stateDir, { recursive: true, force: true }));

it("gives each command to the computer its agent is on, also when two bridges ask at once", async () => {
  addAgent("a1");
  addAgent("a2", { device: "windows" });
  addCommand("c1", "a1");
  addCommand("c2", "a2");
  const claims = await Promise.all([claimNextPending("mac"), claimNextPending("windows")]);
  expect(claims.map((claim) => claim?.command._id)).toEqual(["c1", "c2"]);
  expect(await claimNextPending("mac")).toBeNull();
});

it("leaves paused, unassigned and deleted agents alone", async () => {
  addAgent("paused", { status: "paused" });
  addAgent("nowhere", { device: "" });
  addAgent("a1");
  for (const [id, agent] of [["c1", "paused"], ["c2", "nowhere"], ["c3", "deleted"], ["c4", "a1"]] as const) addCommand(id, agent);
  await poll();
  expect(runtime.activeRuns().map((run) => run.command_id)).toEqual(["c4"]);
});

it("runs three agents at once, and the next one when a place is free", async () => {
  for (const id of ["a1", "a2", "a3", "a4"]) {
    addAgent(id);
    addCommand(`c-${id}`, id);
  }
  await poll();
  expect(runtime.activeRuns().map((run) => run.agent_id)).toEqual(["a1", "a2", "a3"]);
  await poll();
  expect(turns).toHaveLength(3);
  await end(turns[1]!);
  await poll();
  expect(runtime.activeRuns().map((run) => run.agent_id)).toEqual(["a1", "a3", "a4"]);
  await Promise.all([turns[0]!, turns[2]!, turns[3]!].map((turn) => end(turn)));
  for (const id of ["a1", "a2", "a3", "a4"]) expect(cell("command_queue", `c-${id}`, "result")).toBe("All good.");
});

it("never has two agents in one folder, or in a folder inside it, and one agent does one thing at a time", async () => {
  addAgent("a1", { path: folder("shared") });
  addAgent("same", { path: folder("shared") });
  addAgent("inside", { path: folder("shared/web") });
  const link = join(config.stateDir, "link");
  symlinkSync(folder("shared"), link);
  addAgent("linked", { path: link });
  addAgent("beside", { path: folder("shared-2") });
  for (const [id, agent] of [["c1", "a1"], ["c2", "a1"], ["c3", "same"], ["c4", "inside"], ["c5", "linked"], ["c6", "beside"]] as const) {
    addCommand(id, agent);
  }
  await poll();
  expect(runtime.activeRuns().map((run) => run.command_id)).toEqual(["c1", "c6"]);
  await end(turns[0]!);
  await poll();
  expect(runtime.activeRuns().map((run) => run.command_id)).toEqual(["c6", "c2"]);
});

it("asks the portal, waits without taking a place, and goes on after the answer", async () => {
  for (const id of ["a1", "a2", "a3", "a4"]) {
    addAgent(id);
    addCommand(`c-${id}`, id);
  }
  await poll();
  turns[0]!.options.onApproval({ requestId: "r1", tool: "Bash", detail: "git push" });
  turns[0]!.options.onApproval({ requestId: "r2", tool: "Bash", detail: "git tag" });
  await poll();
  expect(turns).toHaveLength(4);
  const { state, command_id, approvals } = activity("a1");
  expect({ state, command_id }).toEqual({ state: "waiting", command_id: "c-a1" });
  expect(approvals).toMatchObject([{ tool: "Bash", detail: "git push" }, { detail: "git tag" }]);

  signal("allow", approvals![0]!.id);
  await poll();
  expect(turns[0]!.answers).toEqual([["r1", "allow"]]);
  expect(activity("a1").state).toBe("waiting");
  signal("deny", approvals![1]!.id);
  await poll();
  await poll();
  expect(turns[0]!.answers).toEqual([["r1", "allow"], ["r2", "deny"]]);
  expect(activity("a1")).toMatchObject({ state: "running" });
  expect(activity("a1").approvals).toBeUndefined();
});

it("ignores answers that are not for an open question here, and takes no over yes", async () => {
  addAgent("a1");
  addCommand("c1", "a1");
  await poll();
  turns[0]!.options.onApproval({ requestId: "r1", tool: "Bash", detail: "git push" });
  await presence.beat();
  const { id } = db.pendingApprovals()[0]!;
  signal("allow", "someone-else");
  signal("allow", id, "windows");
  await poll();
  expect(turns[0]!.answers).toEqual([]);
  signal("allow", id);
  signal("deny", id);
  await poll();
  expect(turns[0]!.answers).toEqual([["r1", "deny"]]);
});

it("does not let the portal allow what it could not show in full", async () => {
  addAgent("a1");
  addCommand("c1", "a1");
  await poll();
  turns[0]!.options.onApproval({ requestId: "r1", tool: "Bash", detail: `echo ${"x".repeat(5000)}; rm -rf .` });
  await presence.beat();
  const [approval] = activity("a1").approvals!;
  expect(approval!.cut).toBe(true);
  signal("allow", approval!.id);
  await poll();
  expect(turns[0]!.answers).toEqual([]);
  expect(runtime.answer(approval!.id, "allow")).toBe(true);
  expect(runtime.answer(approval!.id, "allow")).toBe(false);
});

it("fits the questions of many agents into one sheet cell", async () => {
  const detail = "\u0001".repeat(600); // Six characters each when stored.
  for (let i = 0; i < 12; i += 1) {
    addAgent(`a${i}`);
    addCommand(`c${i}`, `a${i}`);
    await poll();
    for (let n = 0; n < 6; n += 1) turns[i]!.options.onApproval({ requestId: `r${n}`, tool: "Write", detail });
  }
  await presence.beat();
  const [header, row] = tabs.get("devices")!;
  expect(row![header!.indexOf("agent_activity")]!.length).toBeLessThan(50_000);
  expect(activity("a7").approvals).toHaveLength(5);
  expect(activity("a11").state).toBe("waiting");
});

it("withdraws a question the agent no longer asks", async () => {
  addAgent("a1");
  addCommand("c1", "a1");
  await poll();
  turns[0]!.options.onApproval({ requestId: "r1", tool: "Bash", detail: "git push" });
  turns[0]!.options.onApprovalCancelled("r1");
  await presence.beat();
  expect(activity("a1").state).toBe("running");
  expect(db.pendingApprovals()).toEqual([]);
});

it("stops a run from the portal and says so", async () => {
  addAgent("a1");
  addCommand("c1", "a1");
  await poll();
  signal("stop", "c1");
  await poll();
  await end(turns[0]!);
  expect(turns[0]!.stopped).toBe(true);
  expect(cell("command_queue", "c1", "status")).toBe("failed");
  expect(cell("command_queue", "c1", "result")).toMatch(/^Stopped by you/);
  expect(activity("a1").state).toBe("idle");
  expect(db.listRuns()[0]!.status).toBe("stopped");
});

it("ends a run nobody answers", async () => {
  const wait = config.approvalWaitMs;
  config.approvalWaitMs = 30;
  addAgent("a1");
  addCommand("c1", "a1");
  await poll();
  turns[0]!.options.onApproval({ requestId: "r1", tool: "Bash", detail: "git push" });
  await vi.waitFor(() => expect(cell("command_queue", "c1", "result")).toMatch(/was not answered/));
  config.approvalWaitMs = wait;
});

it("lets working agents finish on shutdown, ends waiting ones, and takes nothing new", async () => {
  for (const id of ["a1", "a2", "a3"]) addAgent(id);
  addCommand("c1", "a1");
  addCommand("c2", "a2");
  await poll();
  turns[0]!.options.onApproval({ requestId: "r1", tool: "Bash", detail: "git push" });
  runtime.close();
  addCommand("c3", "a3");
  await poll();
  expect(cell("command_queue", "c1", "result")).toMatch(/waited for your answer/);
  expect(cell("command_queue", "c2", "status")).toBe("in_progress");
  expect(runtime.busy).toBe(true);
  await end(turns[1]!);
  expect(cell("command_queue", "c2", "status")).toBe("done");
  expect(cell("command_queue", "c3", "status")).toBe("pending");
  expect(runtime.busy).toBe(false);
});

const setStatus = (id: string, status: string, result = "") => {
  const row = tabs.get("command_queue")!.find((cells) => cells[0] === id)!;
  row[3] = status;
  row[4] = result;
};

it.each(["in_progress", "pending"])("sends a result again that a late request undid (%s), also after a restart", async (status) => {
  addAgent("a1");
  addCommand("c1", "a1");
  await poll();
  await end(turns[0]!);
  setStatus("c1", status);
  await poll();
  expect(cell("command_queue", "c1", "result")).toBe("All good.");
  setStatus("c1", status);
  runtime = new Runtime({ db, providers: { claude: provider, codex: provider }, presence, deviceId: "mac", publish: () => {}, publishGoal: () => {}, publishAccounts: () => {}, onFree: () => {} });
  await poll();
  await poll();
  expect(cell("command_queue", "c1", "status")).toBe("done");
  expect(turns).toHaveLength(1);
});

it("doesn't report a command as interrupted while it is being put back", async () => {
  addAgent("a1");
  addCommand("c1", "a1", "in_progress");
  db.saveOutcome({ command_id: "c1", status: "pending", result: null });
  vi.spyOn(db, "listOutcomes").mockReturnValueOnce([]); // Saved just after the flush.
  await runtime.poll();
  expect(cell("command_queue", "c1", "status")).toBe("in_progress");
  await poll();
  expect(turns).toHaveLength(1);
});

it("stops an agent also while a result can't be saved", async () => {
  addAgent("a1");
  addAgent("a2");
  addCommand("c1", "a1");
  addCommand("c2", "a2");
  await poll();
  const update = vi.spyOn(Object.getPrototypeOf(commandQueueTable()), "update").mockRejectedValue(new Error("Quota exceeded"));
  await end(turns[0]!);
  signal("stop", "c2");
  await expect(runtime.poll()).rejects.toThrow("Quota");
  expect(turns[1]!.stopped).toBe(true);
  await runtime.idle();
  update.mockRestore();
});

it("puts many changes at once into few writes, and ends with the newest", async () => {
  calls.length = 0;
  for (let i = 0; i < 20; i += 1) void presence.setAgent("a1", { state: i % 2 ? "idle" : "running" });
  await presence.setAgent("a1", { state: "needs_you" });
  expect(calls.filter((call) => /^(append|write) devices$/.test(call)).length).toBeLessThanOrEqual(2);
  expect(activity("a1").state).toBe("needs_you");
});

it("refuses an agent without a full folder path, and goes on with the others", async () => {
  addAgent("a1");
  addAgent("empty", { path: "" });
  addCommand("c1", "a1");
  addCommand("c2", "empty");
  await poll();
  expect(runtime.activeRuns().map((run) => run.agent_id)).toEqual(["a1"]);
  expect(cell("command_queue", "c2", "result")).toMatch(/no full path/);
});

it("recognises a leftover agent under another language and time zone", async () => {
  const child = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
  const ended = new Promise((resolve) => child.on("exit", (_code, reason) => resolve(reason)));
  vi.stubEnv("LANG", "en_NZ.UTF-8");
  const run = db.createRun({ agent_id: "a1", agent_name: "x", command_id: null, instruction: "x", cwd: "/" });
  rememberProcess(db, run.id, child.pid!);
  vi.stubEnv("LANG", "");
  vi.stubEnv("TZ", "Asia/Tokyo");
  await recover(db);
  expect(await ended).toBe("SIGTERM");
  vi.unstubAllEnvs();
});

it("never writes the agents tab, so a portal edit during a run is kept", async () => {
  addAgent("a1");
  addCommand("c1", "a1");
  const before = JSON.stringify(tabs.get("agents"));
  await poll();
  await end(turns[0]!);
  expect(JSON.stringify(tabs.get("agents"))).toBe(before);
  expect(activity("a1")).toMatchObject({ state: "idle" });
});

it("gives full access only to an agent that has it, and lists what was not allowed", async () => {
  addAgent("a1");
  addAgent("free", { fullAccess: "TRUE" });
  addCommand("c1", "a1");
  addCommand("c2", "free");
  await poll();
  expect(turns.map((turn) => turn.options.fullAccess)).toEqual([false, true]);
  await end(turns[0]!, { text: "x".repeat(config.maxResultLength + 1), denied: ["Bash: git push"] });
  expect(cell("command_queue", "c1", "result")).toMatch(/left out 1 characters[\s\S]*not allowed:\n- Bash: git push$/);
});

it("continues the agent's conversation, starting from the one an older bridge stored", async () => {
  addAgent("old", { session: "from-sheet" });
  addAgent("new");
  addCommand("c1", "old");
  addCommand("c2", "new");
  await poll();
  await end(turns[0]!);
  await end(turns[1]!, { outcome: "timeout" });
  expect(cell("command_queue", "c2", "result")).toMatch(/^Stopped after/);
  addCommand("c3", "new");
  await poll();
  expect(turns.map((turn) => turn.options.resumeSessionId)).toEqual(["from-sheet", undefined, "session-2"]);
});

it("puts a command back when its agent moved between claim and start", async () => {
  addAgent("a1");
  addCommand("c1", "a1");
  const update = Object.getPrototypeOf(commandQueueTable()).update;
  vi.spyOn(Object.getPrototypeOf(commandQueueTable()), "update").mockImplementationOnce(async function (this: unknown, ...args) {
    const count = await update.apply(this, args);
    tabs.get("agents")![1]![AGENTS.indexOf("device_id")] = "windows";
    return count;
  });
  await poll();
  expect(turns).toEqual([]);
  expect(cell("command_queue", "c1", "status")).toBe("pending");
});

/** Two agents in one project, and work in a2's own copy that can be merged. */
async function projectWithCopy() {
  const shop = folder("shop");
  const git = (cwd: string, ...args: string[]) => spawnSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd });
  git(shop, "init", "-q", "-b", "main");
  // For the merge by the runtime, on a computer without a git name.
  git(shop, "config", "user.name", "T");
  git(shop, "config", "user.email", "t@example.com");
  for (const path of ["web", "api"]) {
    mkdirSync(join(shop, path));
    writeFileSync(join(shop, path, "x"), "x");
  }
  git(shop, "add", "-A");
  git(shop, "commit", "-qm", "x");
  addAgent("a1", { path: join(shop, "api") });
  addAgent("a2", { path: join(shop, "web") });
  const copy = await runtime.createWorktree("a2");
  git(copy.path, "commit", "-q", "--allow-empty", "-m", "y");
  return copy;
}

/** Runs `job` after a command was claimed and before its agent starts. */
function afterClaim(job: () => void) {
  const update = Object.getPrototypeOf(commandQueueTable()).update;
  vi.spyOn(Object.getPrototypeOf(commandQueueTable()), "update").mockImplementationOnce(async function (this: unknown, ...args) {
    const count = await update.apply(this, args);
    job();
    return count;
  });
}

it("starts nobody in a project that is being merged, waits for the merge when stopping, and takes no new one", async () => {
  await projectWithCopy();
  addCommand("c1", "a1");
  let merge: Promise<true> | undefined;
  afterClaim(() => (merge = runtime.mergeWorktree("a2", "main")));
  await runtime.poll();
  expect(runtime.busy).toBe(true);
  runtime.close();
  await expect(runtime.commitWorktree("a2", "x")).rejects.toThrow(/stopping/);
  let merged = false;
  void merge!.then(() => (merged = true));
  await runtime.idle();
  expect(merged).toBe(true);
  expect(turns).toEqual([]);
  expect(cell("command_queue", "c1", "status")).toBe("pending");
});

it("does not merge into a project while an agent works in another part of it", async () => {
  await projectWithCopy();
  await runtime.send("a1", "x");
  await poll();
  await expect(runtime.mergeWorktree("a2", "main")).rejects.toThrow(/Another agent works/);
});

it("puts a command back when the agent's copy went away between claim and start", async () => {
  await projectWithCopy();
  addCommand("c1", "a2");
  const read = vi.spyOn(Object.getPrototypeOf(agentsTable()), "findOne").mockImplementationOnce(async () => {
    db.deleteWorktree("a2");
    return (await agentsTable().findMany()).find(({ _id }) => _id === "a2") ?? null;
  });
  await poll();
  read.mockRestore();
  expect(turns).toEqual([]);
  expect(cell("command_queue", "c1", "status")).toBe("pending");
});

it("keeps an answer the sheet refuses, and writes it later", async () => {
  addAgent("a1");
  addCommand("c1", "a1");
  await poll();
  const update = vi.spyOn(Object.getPrototypeOf(commandQueueTable()), "update").mockRejectedValue(new Error("Quota exceeded"));
  await end(turns[0]!);
  await expect(runtime.poll()).rejects.toThrow("Quota");
  update.mockRestore();
  expect(cell("command_queue", "c1", "status")).toBe("in_progress");
  await poll();
  expect(cell("command_queue", "c1", "result")).toBe("All good.");
  expect(turns).toHaveLength(1);
});

it("gives a command an outcome when the provider fails to start", async () => {
  vi.spyOn(provider, "startTurn").mockImplementation(() => {
    throw new Error("no such program");
  });
  addAgent("a1");
  addCommand("c1", "a1");
  await runtime.poll();
  await runtime.idle();
  await presence.beat();
  expect(cell("command_queue", "c1", "result")).toMatch(/no such program/);
  expect(activity("a1").state).toBe("needs_you");
});

it("reports what an earlier process was cut off in, and leaves its own and other computers' work alone", async () => {
  addAgent("a1");
  addAgent("a2", { device: "windows" });
  addAgent("a3");
  addCommand("c1", "a1", "in_progress");
  addCommand("c2", "a2", "in_progress");
  addCommand("c3", "a3");
  await poll();
  await poll();
  expect(cell("command_queue", "c1", "result")).toMatch(/not repeated/);
  expect(cell("command_queue", "c2", "status")).toBe("in_progress");
  expect(cell("command_queue", "c3", "status")).toBe("in_progress");
});

it("after a crash ends the agents that go on alone, and nothing else, and keeps their conversations", async () => {
  const start = () => {
    const child = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
    return { child, ended: new Promise((resolve) => child.on("exit", (_code, reason) => resolve(reason))) };
  };
  const base = { agent_name: "x", instruction: "x", cwd: "/" };
  const first = db.createRun({ ...base, agent_id: "a1", command_id: "c1" });
  const second = db.createRun({ ...base, agent_id: "a2", command_id: "c2" });
  db.saveSession("a1", "kept");
  const [own, reused] = [start(), start()];
  rememberProcess(db, first.id, own.child.pid!);
  // Same pid, other start time: a different program that got the number later.
  db.saveProcess({ run_id: second.id, pid: reused.child.pid!, started: "Mon Jan  1 00:00:00 2024" });
  await recover(db);
  expect(await own.ended).toBe("SIGTERM");
  expect(reused.child.exitCode ?? reused.child.signalCode).toBeNull();
  reused.child.kill();
  expect(db.listRuns().map((run) => run.status)).toEqual(["interrupted", "interrupted"]);
  expect(db.listOutcomes().map((outcome) => outcome.status)).toEqual(["failed", "failed"]);
  expect(db.listProcesses()).toEqual([]);
  expect(db.getSession("a1")).toBe("kept");
});

it("takes over the files of the bridge before the database, once", async () => {
  writeFileSync(join(config.stateDir, "sessions.json"), JSON.stringify({ a1: "s1", a2: "old" }));
  writeFileSync(join(config.stateDir, "outbox.json"), JSON.stringify({ c1: { status: "done", result: "Answer" } }));
  writeFileSync(join(config.stateDir, "running.json"), "null");
  db.saveSession("a2", "newer");
  await importStateFiles(db);
  expect([db.getSession("a1"), db.getSession("a2")]).toEqual(["s1", "newer"]);
  expect(db.listOutcomes()).toEqual([{ command_id: "c1", status: "done", result: "Answer" }]);
  expect(existsSync(join(config.stateDir, "outbox.json"))).toBe(false);
});

it("runs messages from this computer without the command queue, in order, and takes them back", async () => {
  addAgent("a1");
  addAgent("other", { device: "windows" });
  const first = await runtime.send("a1", "one");
  const second = await runtime.send("a1", "two");
  const third = await runtime.send("a1", "three");
  await expect(runtime.send("other", "x")).rejects.toThrow("not on this computer");
  expect(first.status).toBe("queued");
  await poll();
  await poll();
  expect(turns.map((turn) => turn.options.prompt)).toEqual([expect.stringContaining("one")]);
  expect(runtime.stop(second.id)).toBe(true);
  expect(runtime.stop(second.id)).toBe(false);
  await end(turns[0]!);
  await poll();
  expect(turns[1]!.options).toMatchObject({ resumeSessionId: "session-1", prompt: expect.stringContaining("three") });
  expect(db.getRun(first.id)).toMatchObject({ status: "done", result: "All good.", command_id: null });
  expect([second.id, third.id].map((id) => db.getRun(id)!.status)).toEqual(["stopped", "running"]);
  expect(db.listOutcomes()).toEqual([]);
});

it("shares places and folders between both kinds of messages, and keeps queued ones over a restart", async () => {
  addAgent("a1", { path: folder("shared") });
  addAgent("a2", { path: folder("shared") });
  addCommand("c1", "a1");
  await poll();
  const run = await runtime.send("a2", "wait for the folder");
  await poll();
  expect(turns).toHaveLength(1);
  await recover(db);
  expect(db.getRun(run.id)!.status).toBe("queued");
  await end(turns[0]!);
  await poll();
  expect(db.getRun(run.id)!.status).toBe("running");
});

it("does not start a queued message for an agent that was paused meanwhile", async () => {
  addAgent("a1");
  const run = await runtime.send("a1", "x");
  tabs.get("agents")![1]![AGENTS.indexOf("status")] = "paused";
  await poll();
  expect(turns).toEqual([]);
  expect(db.getRun(run.id)).toMatchObject({ status: "failed", result: expect.stringContaining("paused") });
});

it("lists this computer's agents without asking the sheet each time", async () => {
  addAgent("a1", { fullAccess: "TRUE" });
  addAgent("other", { device: "windows" });
  tabs.get("projects")!.push(["p1", "Portal"]);
  const [header, row] = tabs.get("agents")!;
  row![header!.push("assigned_project_id") - 1] = "p1";
  expect(await runtime.agents()).toMatchObject([{ id: "a1", project_name: "Portal", full_access: true, last_run: null }]);
  calls.length = 0;
  const run = await runtime.send("a1", "x");
  expect((await runtime.agents())[0]!.last_run?.id).toBe(run.id);
  expect(calls).toEqual([]);
  await runtime.agents(true);
  expect(calls).toContain("read agents");
});

it("starts a new conversation when asked, but not while the agent works", async () => {
  addAgent("a1", { session: "from-sheet" });
  expect(runtime.forget("a1")).toBe(true);
  await runtime.send("a1", "x");
  await poll();
  expect(turns[0]!.options.resumeSessionId).toBeUndefined();
  expect(runtime.forget("a1")).toBe(false);
});

it("reads the signals only while an agent is active", async () => {
  addAgent("a1");
  calls.length = 0;
  await poll();
  expect(calls).not.toContain("read run_signals");
  addCommand("c1", "a1");
  await poll();
  await poll();
  expect(calls).toContain("read run_signals");
});

it("marks work cut off by a restart, and drops its questions", async () => {
  await presence.register();
  await presence.setAgent("a1", { state: "running", command_id: "c1" });
  const again = new Presence({ device_id: "mac", name: "mac", platform: "darwin" });
  await again.register();
  expect(tabs.get("devices")).toHaveLength(2);
  expect(activity("a1")).toEqual({ state: "needs_you", at: expect.any(String) });
});

it("passes on what happens, with stored events numbered", async () => {
  addAgent("a1");
  addCommand("c1", "a1");
  await poll();
  turns[0]!.options.onEvent({ type: "text_delta", text: "Al" });
  turns[0]!.options.onEvent({ type: "text", text: "All good." });
  await end(turns[0]!);
  const runId = db.listRuns()[0]!.id;
  expect(db.listEvents(runId).map((record) => record.event.type)).toEqual(["text"]);
  expect(events.filter((e) => e.event.type.startsWith("text")).map((e) => typeof e.seq)).toEqual(["object", "number"]);
  expect(events.at(-1)!.event).toMatchObject({ type: "run_changed", run: { status: "done", session_id: "session-1" } });
});

it("gives up on a sheet request that never answers", async () => {
  await expect(sheetCall(["agents"], () => new Promise(() => {}))).rejects.toThrow(/did not answer/);
});

it("lets only one of two bridges take over the socket of a killed one", async () => {
  const path = join(config.stateDir, "bridge.sock");
  for (let i = 0; i < 5; i += 1) {
    const killed = spawnSync(process.execPath, [
      "-e",
      `require("net").createServer().listen(${JSON.stringify(path)}, () => process.kill(process.pid, "SIGKILL"))`,
    ]);
    expect(killed.signal).toBe("SIGKILL");
    const locks = await Promise.all([acquireDeviceLock(config.stateDir, "x"), acquireDeviceLock(config.stateDir, "x")]);
    const held = locks.filter((lock) => lock !== null);
    expect(held).toHaveLength(1);
    await new Promise((resolve) => held[0]!.close(resolve));
  }
});

it("keeps the computer's id and allows one bridge at a time", async () => {
  const id = loadDeviceId(config.stateDir);
  expect(loadDeviceId(config.stateDir)).toBe(id);
  const lock = await acquireDeviceLock(config.stateDir, id);
  expect(lock).not.toBeNull();
  expect(await acquireDeviceLock(config.stateDir, id)).toBeNull();
  await new Promise((resolve) => lock!.close(resolve));
  const again = await acquireDeviceLock(config.stateDir, id);
  expect(again).not.toBeNull();
  again!.close();
});

it("lets two agents with their own copies work on one project at the same time", async () => {
  const shop = folder("shop");
  for (const args of [["init", "-q", "-b", "main"], ["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "x"]]) {
    spawnSync("git", args, { cwd: shop });
  }
  addAgent("a1", { path: shop });
  addAgent("a2", { path: shop });
  await runtime.send("a1", "x");
  await runtime.send("a2", "x");
  await poll();
  expect(turns).toHaveLength(1);
  await expect(runtime.createWorktree("a1")).rejects.toThrow(/while this agent works/);

  const copy = await runtime.createWorktree("a2");
  await poll();
  expect(turns.map(({ options }) => options.cwd)).toEqual([shop, copy.cwd]);
  expect((await runtime.agents()).map(({ worktree }) => worktree?.branch)).toEqual([undefined, "agent/a2"]);
  await end(turns[1]!);
  await expect(runtime.mergeWorktree("a2", "main")).rejects.toThrow(/Another agent works in the same project/);

  // Deleted by hand: the agent must not work in the project folder instead.
  rmSync(copy.path, { recursive: true });
  const lost = await runtime.send("a2", "x");
  await poll();
  expect(db.getRun(lost.id)).toMatchObject({ status: "failed", result: expect.stringMatching(/no longer exists/) });
  expect(await runtime.removeWorktree("a2")).toEqual({ kept_branches: [] });
});
