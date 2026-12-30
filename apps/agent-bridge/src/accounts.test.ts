import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { prepareDeviceTables } from "@pcc/db";
import { createFakeSheet } from "@pcc/db/testing";
import { openLocalDb, type LocalDb } from "@pcc/local-db";
import type { AccountInfo, AgentEvent, ProviderId } from "@pcc/protocol";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { config } from "./config";
import { Presence } from "./presence";
import type { Provider, TurnOptions, TurnResult } from "./provider";
import { Runtime } from "./runtime";
import { NO_USAGE } from "./turn-process";

const { tabs, install } = createFakeSheet();
interface FakeTurn {
  provider: ProviderId;
  options: TurnOptions;
  end(result?: Partial<TurnResult>): Promise<void>;
}
let turns: FakeTurn[];
let signedOut: string[];
const fake = (id: ProviderId): Provider => ({
  id,
  verify: async () => {},
  signInCommand: (folder) => `${id} login ${folder}`,
  whoIsSignedIn: async () => ({ signed_in: true, detail: "pro" }),
  signOut: async (folder) => void signedOut.push(folder),
  startTurn(options) {
    let resolve!: (result: TurnResult) => void;
    const done = new Promise<TurnResult>((r) => (resolve = r));
    const end = async (result?: Partial<TurnResult>) => {
      resolve({ outcome: "done", text: "Fixed the cart.", denied: [], exitCode: 0, usage: NO_USAGE, ...result });
      await vi.waitFor(() => expect(runtime.activeRuns()).toEqual([]));
    };
    turns.push({ provider: id, options, end });
    options.onSession(options.resumeSessionId ?? `${id}-session-${turns.length}`);
    return { done, answer: () => {}, stop: () => void end({ outcome: "stopped" }), kill: () => void end({ outcome: "stopped" }) };
  },
});

let db: LocalDb;
let runtime: Runtime;
let pushed: AccountInfo[][];
let shop: string;
const soon = () => new Date(Date.now() + 60 * 60_000).toISOString();
const reached = (resets_at: string | null = soon()): AgentEvent => ({ type: "limit", blocked: true, window: "five_hour", used: 1, resets_at });
const send = async (text: string) => {
  const run = await runtime.send("ada", text);
  await runtime.poll();
  return run;
};
const statusOf = (id: string) => db.getRun(id)!.status;

beforeEach(async () => {
  rmSync(config.stateDir, { recursive: true, force: true });
  shop = join(config.stateDir, "projects/shop");
  mkdirSync(shop, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: shop });
  for (const level of ["log", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
  install((name, value) => vi.stubEnv(name, value));
  tabs.clear();
  const agents = ["_id", "agent_name", "local_project_path", "brief", "status", "last_active", "claude_session_id", "device_id", "full_access"];
  tabs.set("agents", [agents, ["ada", "Ada", shop, "Be careful", "active", "", "", "mac", ""]]);
  tabs.set("command_queue", [["_id", "agent_id", "instruction", "status", "result", "_created_at", "_updated_at"]]);
  tabs.set("projects", [["_id", "project_name"]]);
  await prepareDeviceTables();
  turns = [];
  signedOut = [];
  pushed = [];
  db = openLocalDb(join(config.stateDir, "pcc.db"));
  runtime = new Runtime({
    db,
    providers: { claude: fake("claude"), codex: fake("codex") },
    presence: new Presence({ device_id: "mac", name: "mac", platform: "darwin" }),
    deviceId: "mac",
    publish: () => {},
    publishGoal: () => {},
    publishAccounts: (accounts) => pushed.push(accounts),
    onFree: () => {},
  });
});
afterEach(async () => {
  runtime.kill();
  runtime.close();
  await runtime.idle();
  db.close();
  vi.restoreAllMocks();
});
afterAll(() => rmSync(config.stateDir, { recursive: true, force: true }));

it("goes on with another vendor and tells it what happened, once", async () => {
  await send("Fix the cart");
  turns[0]!.options.onEvent({ type: "text", text: "Looking" });
  await turns[0]!.end();
  await send("Now the tests");
  expect(turns[1]).toMatchObject({ provider: "claude", options: { resumeSessionId: "claude-session-1", accountFolder: null } });
  turns[1]!.options.onEvent({ type: "tool_use", tool_use_id: "1", tool: "Edit", detail: "cart.test.ts" });
  turns[1]!.options.onEvent(reached());
  writeFileSync(join(shop, "cart.test.ts"), "");
  await turns[1]!.end({ outcome: "failed", text: "You've hit your session limit" });

  const { id, folder } = await runtime.accounts.add("codex", " Work ");
  expect(existsSync(folder!)).toBe(true);
  const { text: handoff } = await runtime.handoff("ada");
  for (const part of ["Fix the cart", "Fixed the cart.", "Now the tests", "[Edit] cart.test.ts", 'untracked "cart.test.ts"']) expect(handoff).toContain(part);
  await runtime.useAccount("ada", id, `${handoff}\nMind the coupons.`);
  expect((await runtime.agents())[0]!.account_id).toBe(id);

  await send("continue");
  expect(turns[2]).toMatchObject({ provider: "codex", options: { resumeSessionId: undefined, accountFolder: folder } });
  expect(turns[2]!.options.prompt).toMatch(/^You take over[\s\S]*Mind the coupons\.[\s\S]*Instruction:\ncontinue$/);
  await turns[2]!.end({ outcome: "failed", text: "No network" });
  await send("again"); // It never got to read it.
  expect(turns[3]!.options.prompt).toContain("Mind the coupons.");
  turns[3]!.options.onEvent({ type: "text", text: "Reading" });
  await turns[3]!.end();
  await send("more");
  expect(turns[4]!.options).toMatchObject({ resumeSessionId: "codex-session-3", prompt: expect.not.stringContaining("coupons") });
});

it("keeps messages back at a limit until it is over, the owner says so, or another account takes over", async () => {
  await send("one");
  turns[0]!.options.onEvent(reached());
  await turns[0]!.end({ outcome: "failed", text: "limit" });
  const waiting = await send("two");
  expect(statusOf(waiting.id)).toBe("queued");
  expect(runtime.accounts.limitOf("ada")).toMatch(/"Claude" reached its usage limit until/);

  runtime.unblockAccount("claude");
  await runtime.poll();
  expect(statusOf(waiting.id)).toBe("running");
  turns[1]!.options.onEvent(reached(new Date(Date.now() - 1).toISOString()));
  await turns[1]!.end({ outcome: "failed", text: "limit" });
  await send("three"); // That limit is over already.
  turns[2]!.options.onEvent(reached(null));
  await turns[2]!.end({ outcome: "failed", text: "limit" });
  const last = await send("four");
  expect(statusOf(last.id)).toBe("queued");
  await runtime.useAccount("ada", (await runtime.accounts.add("claude", "Private")).id, "");
  await runtime.poll();
  expect(statusOf(last.id)).toBe("running");
  expect(turns[3]!.options.prompt).toMatch(/^You are "Ada"/);
});

it("keeps a reached limit when another agent only reports numbers", () => {
  const { accounts } = runtime;
  const resets_at = soon();
  const plain = { type: "limit", blocked: false, window: "five_hour", used: 1 } as const;
  accounts.report("claude", { ...plain, blocked: true, resets_at });
  accounts.report("claude", { ...plain, resets_at });
  expect(accounts.limitOf("ada")).not.toBeNull();
  accounts.report("claude", { ...plain, used: 0, resets_at: new Date(Date.now() + 5 * 60 * 60_000).toISOString() });
  expect(accounts.limitOf("ada")).toBeNull();
});

it("goes on when a run finished in spite of the limit it reported", async () => {
  await send("one");
  turns[0]!.options.onEvent(reached());
  await turns[0]!.end();
  expect(statusOf((await send("two")).id)).toBe("running");
});

it("refuses a record that lacks the latest work, and forgets the old conversation when it is emptied", async () => {
  const { id } = await runtime.accounts.add("codex", "Work");
  const before = await runtime.handoff("ada");
  await send("one");
  await turns[0]!.end();
  await expect(runtime.useAccount("ada", id, before.text, before.last_run_id)).rejects.toThrow(/in the meantime/);
  const { last_run_id } = await runtime.handoff("ada");
  await runtime.useAccount("ada", id, "", last_run_id);
  expect(await runtime.handoff("ada")).toEqual({ text: "", last_run_id: null });
});

it("does not bring an old conversation into a new account after a new start", async () => {
  await send("Secret plan");
  await turns[0]!.end();
  expect(runtime.forget("ada")).toBe(true);
  expect((await runtime.handoff("ada")).text).toBe("");
  await send("Fresh");
  await turns[1]!.end();
  expect((await runtime.handoff("ada")).text).toMatch(/Fresh/);
  expect((await runtime.handoff("ada")).text).not.toMatch(/Secret/);
});

it("changes and removes accounts only when no agent is in the way", async () => {
  const { id, folder } = await runtime.accounts.add("codex", "Work");
  await expect(runtime.accounts.add("claude", "work")).rejects.toThrow(/already/);
  await expect(runtime.accounts.add("claude", " ")).rejects.toThrow(/name/);
  await expect(runtime.removeAccount("claude")).rejects.toThrow(/was there before/);
  await expect(runtime.useAccount("ada", "nobody", "")).rejects.toThrow(/no such account/);
  await send("one");
  await expect(runtime.useAccount("ada", id, "")).rejects.toThrow(/while this agent works/);
  await turns[0]!.end();
  await runtime.useAccount("ada", id, "");
  await expect(runtime.useAccount("ada", id, "")).rejects.toThrow(/already/);
  await expect(runtime.removeAccount(id)).rejects.toThrow(/still uses/);
  expect(signedOut).toEqual([]);
  await runtime.useAccount("ada", "claude", "");
  expect(await runtime.removeAccount(id)).toEqual({ folder });
  expect(signedOut).toEqual([folder]);
  expect(existsSync(folder!)).toBe(true);
  expect(pushed.at(-1)!.map(({ name }) => name)).toEqual(["Claude"]);
});

it("adds up what was used and says what is missing", async () => {
  await send("one");
  await turns[0]!.end({ usage: { input_tokens: 100, output_tokens: 5, cost_usd: 0.5 } });
  await send("two");
  await turns[1]!.end();
  expect(runtime.accounts.get("claude").week).toEqual({ runs: 2, unmeasured: 1, input_tokens: 100, output_tokens: 5, cost_usd: 0.5 });
  expect((await runtime.accounts.add("codex", "Work")).week).toMatchObject({ runs: 0, cost_usd: null });
  expect(await runtime.accounts.check("claude")).toEqual({ signed_in: true, detail: "pro", problem: null, sign_in_command: "claude login null" });
});
