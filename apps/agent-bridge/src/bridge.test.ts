import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commandQueueTable, prepareDeviceTables } from "@pcc/db";
import { createFakeSheet } from "@pcc/db/testing";
import type { Device } from "@pcc/types";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { config } from "./config";
import { acquireDeviceLock, loadDeviceId } from "./device";
import { executeCommand } from "./execute";
import { rememberRun, stopLeftoverRun } from "./leftover";
import { flushOutbox } from "./outbox";
import { Presence } from "./presence";
import { claimNextPending, failInterrupted } from "./queue";
import { getSession, saveSession } from "./sessions";
import { sheetCall } from "./sheet-call";

const { tabs, install } = createFakeSheet();
const log = join(config.stateDir, "claude.log");

const AGENTS = ["_id", "agent_name", "local_project_path", "brief", "status", "last_active", "claude_session_id", "device_id", "full_access"];
const COMMANDS = ["_id", "agent_id", "instruction", "status", "result", "_created_at", "_updated_at"];

const cell = (tab: string, id: string, column: string) => {
  const [header, ...rows] = tabs.get(tab)!;
  return rows.find((row) => row[0] === id)![header!.indexOf(column)];
};
const addAgent = (id: string, device: string, { status = "active", session = "", fullAccess = "" } = {}) =>
  tabs.get("agents")!.push([id, id, config.stateDir, "Be careful", status, "", session, device, fullAccess]);
let clock = 0;
const addCommand = (id: string, agent: string, instruction = "hello", status = "pending") =>
  tabs.get("command_queue")!.push([id, agent, instruction, status, "", new Date(++clock * 1000).toISOString(), ""]);

const presence = (id = "mac") => new Presence({ device_id: id, name: id, platform: "darwin" });
const activity = (device: string): Device["agent_activity"] => {
  const [header, ...rows] = tabs.get("devices")!;
  const row = rows.find((r) => r[header!.indexOf("device_id")] === device)!;
  return JSON.parse(row[header!.indexOf("agent_activity")]!);
};
/** Arguments of each launch of the CLI. */
const launches = () =>
  readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as string[]);

async function run(id: string, device = "mac") {
  const command = await claimNextPending(device);
  expect(command?._id).toBe(id);
  const status = presence(device);
  await executeCommand(command!, device, status);
  await status.beat();
}

beforeEach(async () => {
  rmSync(config.stateDir, { recursive: true, force: true });
  mkdirSync(config.stateDir, { recursive: true });
  writeFileSync(log, "");
  vi.stubEnv("FAKE_CLAUDE_LOG", log);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  install((name, value) => vi.stubEnv(name, value));
  tabs.clear();
  tabs.set("agents", [[...AGENTS]]);
  tabs.set("command_queue", [[...COMMANDS]]);
  await prepareDeviceTables();
});
afterAll(() => rmSync(config.stateDir, { recursive: true, force: true }));

it("gives each command to the computer its agent is on, also when two bridges ask at once", async () => {
  addAgent("a1", "mac");
  addAgent("a2", "windows");
  addCommand("c1", "a1");
  addCommand("c2", "a2");
  const [mac, windows] = await Promise.all([claimNextPending("mac"), claimNextPending("windows")]);
  expect([mac?._id, windows?._id]).toEqual(["c1", "c2"]);
  expect(await claimNextPending("mac")).toBeNull();
  expect(await claimNextPending("windows")).toBeNull();
});

it("takes the oldest command and leaves paused, unassigned and deleted agents alone", async () => {
  addAgent("paused", "mac", { status: "paused" });
  addAgent("nowhere", "");
  addAgent("a1", "mac");
  for (const [id, agent] of [["c1", "paused"], ["c2", "nowhere"], ["c3", "deleted"], ["c4", "a1"], ["c5", "a1"]] as const) {
    addCommand(id, agent);
  }
  expect((await claimNextPending("mac"))?._id).toBe("c4");
  expect((await claimNextPending("mac"))?._id).toBe("c5");
  expect(await claimNextPending("mac")).toBeNull();
});

it("reports its own interrupted commands without repeating them, and not those of another computer", async () => {
  addAgent("a1", "mac");
  addAgent("a2", "windows");
  addCommand("c1", "a1", "x", "in_progress");
  addCommand("c2", "a2", "x", "in_progress");
  expect(await failInterrupted("mac")).toBe(1);
  expect(cell("command_queue", "c1", "status")).toBe("failed");
  expect(cell("command_queue", "c1", "result")).toMatch(/not repeated/);
  expect(cell("command_queue", "c2", "status")).toBe("in_progress");
});

it("never writes the agents tab, so a portal edit during a run is kept", async () => {
  addAgent("a1", "mac");
  addCommand("c1", "a1");
  const before = JSON.stringify(tabs.get("agents"));
  await run("c1");
  expect(JSON.stringify(tabs.get("agents"))).toBe(before);
  expect(cell("command_queue", "c1", "status")).toBe("done");
  expect(cell("command_queue", "c1", "result")).toBe("All good.");
  expect(activity("mac")!.a1!.state).toBe("idle");
});

it("blocks unapproved actions by default and says what needs the owner", async () => {
  addAgent("a1", "mac");
  addCommand("c1", "a1", "BLOCKED");
  await run("c1");
  const [args] = launches();
  expect(args).toContain("--permission-prompts");
  expect(args).not.toContain("bypassPermissions");
  expect(cell("command_queue", "c1", "result")).toMatch(/Needs you[\s\S]*- Bash: git push$/);
  expect(activity("mac")!.a1!.state).toBe("needs_you");
});

it("skips approval only for an agent with full access", async () => {
  addAgent("a1", "mac", { fullAccess: "TRUE" });
  addCommand("c1", "a1");
  await run("c1");
  expect(launches()[0]).toContain("bypassPermissions");
});

it("continues the agent's session, starting from the one an older bridge stored", async () => {
  addAgent("old", "mac", { session: "from-sheet" });
  addAgent("new", "mac");
  addCommand("c1", "old");
  addCommand("c2", "new");
  addCommand("c3", "new");
  await run("c1");
  await run("c2");
  await run("c3");
  const [first, second, third] = launches();
  expect(first!.slice(-2)).toEqual(["--resume", "from-sheet"]);
  expect(second!.at(-2)).toBe("--session-id");
  expect(third!.slice(-2)).toEqual(["--resume", second!.at(-1)]);
});

it("starts a new session when the stored one is gone", async () => {
  saveSession("a1", "gone");
  addAgent("a1", "mac");
  addCommand("c1", "a1");
  await run("c1");
  expect(cell("command_queue", "c1", "status")).toBe("done");
  expect(getSession("a1")).toBe(launches()[1]!.at(-1));
});

it.each(["HANG", "HANG IGNORE"])("stops a run at the time limit and keeps its session (%s)", async (instruction) => {
  addAgent("a1", "mac");
  addCommand("c1", "a1", instruction);
  await run("c1");
  expect(cell("command_queue", "c1", "status")).toBe("failed");
  expect(cell("command_queue", "c1", "result")).toMatch(/^Stopped after/);
  expect(getSession("a1")).toBe(launches()[0]!.at(-1));
});

it("puts a command back when its agent moved between claim and run", async () => {
  addAgent("a1", "mac");
  addCommand("c1", "a1");
  const command = await claimNextPending("mac");
  tabs.get("agents")![1]![AGENTS.indexOf("device_id")] = "windows";
  await executeCommand(command!, "mac", presence());
  expect(cell("command_queue", "c1", "status")).toBe("pending");
  expect(launches().flat()).toEqual([]);
});

const failingUpdate = () =>
  vi.spyOn(Object.getPrototypeOf(commandQueueTable()), "update").mockRejectedValue(new Error("Quota exceeded"));

it("keeps an answer the sheet refuses, and writes it later", async () => {
  addAgent("a1", "mac");
  addCommand("c1", "a1");
  const command = await claimNextPending("mac");
  const update = failingUpdate();
  await executeCommand(command!, "mac", presence());
  await expect(flushOutbox()).rejects.toThrow("Quota");
  update.mockRestore();
  expect(cell("command_queue", "c1", "status")).toBe("in_progress");
  await flushOutbox();
  expect(await failInterrupted("mac")).toBe(0);
  expect(cell("command_queue", "c1", "result")).toBe("All good.");
});

it("gives a command an outcome when it can't be run at all", async () => {
  const file = join(config.stateDir, "a-file");
  writeFileSync(file, "");
  addAgent("a1", "mac");
  tabs.get("agents")![1]![AGENTS.indexOf("local_project_path")] = file;
  addCommand("c1", "a1");
  await run("c1");
  expect(cell("command_queue", "c1", "status")).toBe("failed");
  expect(cell("command_queue", "c1", "result")).toMatch(/ENOTDIR/);
});

it("puts the command back when the agent can't be read", async () => {
  addAgent("a1", "mac");
  addCommand("c1", "a1");
  const command = await claimNextPending("mac");
  const agents = tabs.get("agents")!;
  tabs.delete("agents");
  await executeCommand(command!, "mac", presence());
  tabs.set("agents", agents);
  expect(cell("command_queue", "c1", "status")).toBe("pending");
});

it("does not run twice when the answer mentions a missing session", async () => {
  saveSession("a1", "known");
  addAgent("a1", "mac");
  addCommand("c1", "a1", "QUOTE");
  await run("c1");
  expect(launches()).toHaveLength(1);
});

it("takes the answer when a program left behind keeps the output open", async () => {
  addAgent("a1", "mac");
  addCommand("c1", "a1", "SERVER");
  await run("c1");
  expect(cell("command_queue", "c1", "status")).toBe("done");
  expect(cell("command_queue", "c1", "result")).toBe("Started it.");
});

it("stops an agent that outlived a killed bridge, and nothing else", async () => {
  const orphan = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
  const ended = new Promise((resolve) => orphan.on("exit", (_code, signal) => resolve(signal)));
  rememberRun(orphan.pid!);
  const file = join(config.stateDir, "running.json");
  const stored = readFileSync(file, "utf8");

  // Same pid, other start time: a different program that got the number later.
  writeFileSync(file, JSON.stringify({ ...JSON.parse(stored), started: "Mon Jan  1 00:00:00 2024" }));
  await stopLeftoverRun();
  expect(orphan.exitCode ?? orphan.signalCode).toBeNull();

  writeFileSync(file, stored);
  await stopLeftoverRun();
  expect(await ended).toBe("SIGTERM");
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

it("keeps one row per computer and marks work cut off by a restart", async () => {
  const mac = presence("mac");
  await mac.register();
  await presence("windows").register();
  await Promise.all([mac.setAgent("a1", "running"), mac.setAgent("a2", "idle")]);
  expect(tabs.get("devices")).toHaveLength(3);
  await presence("mac").register();
  expect(tabs.get("devices")).toHaveLength(3);
  expect(activity("mac")).toMatchObject({ a1: { state: "needs_you" }, a2: { state: "idle" } });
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
