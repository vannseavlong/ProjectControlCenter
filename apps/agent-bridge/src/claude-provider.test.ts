import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentEvent } from "@pcc/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { claudeProvider } from "./claude-provider";
import { config } from "./config";
import type { Turn, TurnOptions } from "./provider";

const fake = fileURLToPath(new URL("./test/fake-claude-stream.mjs", import.meta.url));
let dir: string;
let log: string;

interface LogEntry {
  args?: string[];
  signal?: string;
  stdin?: { type: string; request?: { subtype: string }; response?: { response: unknown } };
}
const logged = () =>
  readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as LogEntry);
const launches = () => logged().flatMap((entry) => (entry.args ? [entry.args] : []));
const replies = () => logged().flatMap(({ stdin }) => (stdin?.response ? [stdin.response.response] : []));

function start(prompt: string, extra: Partial<TurnOptions> = {}) {
  const seen = {
    sessions: [] as string[],
    pids: [] as number[],
    events: [] as AgentEvent[],
    approvals: [] as { requestId: string; tool: string; detail: string }[],
    cancelled: [] as string[],
  };
  const turn: Turn = claudeProvider.startTurn({
    accountFolder: null,
    cwd: dir,
    prompt,
    fullAccess: false,
    mode: "accept_edits",
    timeoutMs: 10_000,
    onSession: (id) => seen.sessions.push(id),
    onProcess: (pid) => seen.pids.push(pid),
    onEvent: (event) => seen.events.push(event),
    onApproval: (request) => seen.approvals.push(request),
    onApprovalCancelled: (id) => seen.cancelled.push(id),
    ...extra,
  });
  const asked = (count = 1) => vi.waitFor(() => expect(seen.approvals).toHaveLength(count), 5_000);
  const prompted = () => vi.waitFor(() => expect(logged().some((entry) => entry.stdin?.type === "user")).toBe(true), 5_000);
  return { turn, seen, asked, prompted };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pcc-claude-provider-"));
  log = join(dir, "claude.log");
  writeFileSync(log, "");
  vi.stubEnv("FAKE_CLAUDE_LOG", log);
  config.claudeBin = fake;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

it("runs a turn and reports session, process and answer", async () => {
  const { turn, seen } = start("hello");
  expect(await turn.done).toEqual({ outcome: "done", text: "All good.", denied: [], exitCode: 0, usage: { input_tokens: 130, output_tokens: 7, cost_usd: 0.01 } });
  expect(seen.pids).toHaveLength(1);
  const [args] = launches();
  expect(args!.slice(-2)).toEqual(["--session-id", seen.sessions[0]]);
  expect(args!.join(" ")).toContain("--permission-mode acceptEdits --permission-prompt-tool stdio");
});

it("asks with full access about critical actions only", async () => {
  const { turn, seen, asked } = start("ASK TWO", { fullAccess: true });
  await asked(2);
  expect(seen.approvals.map(({ tool }) => tool)).toEqual(["Bash: pushes code", "Write: changes a file outside the project"]);
  turn.answer("r1", "deny");
  turn.answer("r2", "allow");
  expect((await turn.done).text).toBe("deny allow");
  expect(launches()[0]).toContain("bypassPermissions");

  const other = start("ASK MCP", { fullAccess: true });
  expect((await other.turn.done).text).toBe("allow");
  expect(other.seen.approvals).toEqual([]);
});

it("tells Claude before each tool whether it has to ask, in every mode", async () => {
  for (const mode of ["manual", "accept_edits", "plan", "auto"] as const) {
    expect((await start("GATE", { mode }).turn.done).text).toBe("mode decides, ask, ask");
  }
  // There is no sandbox to leave.
  expect((await start("GATE", { fullAccess: true }).turn.done).text).toBe("mode decides, ask, mode decides");
});

it("runs nothing when Claude does not take the gate", async () => {
  vi.stubEnv("FAKE_CLAUDE_NO_HOOKS", "1");
  const result = await start("hello").turn.done;
  expect(result).toMatchObject({ outcome: "failed", text: expect.stringContaining("did not accept the check of critical actions") });
  expect(logged().some(({ stdin }) => stdin?.type === "user")).toBe(false);
});

it("starts each mode with what it may do", async () => {
  for (const mode of ["manual", "accept_edits", "plan", "auto"] as const) await start("hello", { mode }).turn.done;
  const seen = launches().map((args) => {
    const after = (flag: string) => args[args.indexOf(flag) + 1]!;
    const { sandbox } = JSON.parse(after("--settings"));
    return [after("--permission-mode"), sandbox.autoAllowBashIfSandboxed, sandbox.filesystem.denyWrite.includes(dir), after("--disallowedTools").includes("Write")];
  });
  expect(seen).toEqual([["manual", false, false, false], ["acceptEdits", false, false, false], ["acceptEdits", true, true, true], ["auto", true, false, false]]);
});

it("runs commands in the sandbox, asks for all others, and keeps the bridge's own files and credentials away", async () => {
  vi.stubEnv("ADMIN_OAUTH_REFRESH_TOKEN", "test");
  await start("hello", { mode: "auto" }).turn.done;
  await start("hello", { fullAccess: true }).turn.done;
  const [limited, full] = launches();
  const settings = JSON.parse(limited![limited!.indexOf("--settings") + 1]!);
  expect(settings.sandbox).toMatchObject({ enabled: true, autoAllowBashIfSandboxed: true, network: { deniedDomains: ["*"] } });
  for (const name of ["bridge.env", "pcc.db", "runtime.sock", "backups"]) {
    expect(settings.sandbox.filesystem.denyRead).toContain(join(config.stateDir, name));
  }
  expect(settings.permissions.deny).toContain(`Read(/${join(config.stateDir, "bridge.env")})`);
  expect(settings.sandbox.filesystem.denyRead).not.toContain(join(config.stateDir, "worktrees"));
  expect(full).not.toContain("--settings");
  const launched = logged().filter((entry) => entry.args);
  expect(launched.map((entry) => "sheetToken" in entry)).toEqual([false, false]);
});

it("says when a command would leave the sandbox, and which server it wants to reach", async () => {
  const { turn, seen, asked } = start("ASK SANDBOX");
  await asked(2);
  expect(seen.approvals).toEqual([
    { requestId: "r1", tool: "Bash outside the sandbox: pushes code", detail: "git push" },
    { requestId: "r2", tool: "Network access", detail: "a.test" },
  ]);
  turn.answer("r1", "allow");
  turn.answer("r2", "deny");
  expect(await turn.done).toMatchObject({ denied: ["Network access: a.test"] });
  expect(replies()[0]).toMatchObject({ updatedInput: { dangerouslyDisableSandbox: true } });
});

it("offers this program's tools before the prompt arrives, and tells the agent what went wrong", async () => {
  const add = {
    name: "add",
    description: "Adds",
    schema: { type: "object" },
    run: async ({ a, b }: Record<string, unknown>) => {
      if (typeof a !== "number" || typeof b !== "number") throw new Error("Two numbers, please.");
      return String(a + b);
    },
  };
  const { turn } = start("TOOLS", { tools: [add], mode: "plan", protect: ["/shared/.git"], budgetUsd: 3 });
  expect(JSON.parse((await turn.done).text)).toEqual({
    tools: [{ name: "add", description: "Adds", inputSchema: { type: "object" } }],
    answers: [["3", false], ["Two numbers, please.", true], ["There is no such tool.", true]],
  });
  const [args] = launches();
  const after = (flag: string) => args![args!.indexOf(flag) + 1]!;
  expect(after("--disallowedTools")).toBe("AskUserQuestion,Edit,Write,NotebookEdit");
  expect(after("--max-budget-usd")).toBe("3");
  const { permissions, sandbox } = JSON.parse(after("--settings"));
  expect(permissions.allow).toEqual(["mcp__pcc__*"]);
  expect(sandbox.allowUnsandboxedCommands).toBe(false);
  expect(sandbox.filesystem.denyWrite).toEqual(expect.arrayContaining([dir, "/shared/.git"]));
});

it("passes on an approval with the unchanged input", async () => {
  const { turn, seen, asked } = start("ASK");
  await asked();
  expect(seen.approvals).toEqual([{ requestId: "r1", tool: "Bash: pushes code", detail: "git push" }]);
  turn.answer("unknown", "deny");
  turn.answer("r1", "allow");
  turn.answer("r1", "deny");
  expect(await turn.done).toMatchObject({ outcome: "done", text: "allow", denied: [] });
  expect(replies()).toEqual([{ behavior: "allow", updatedInput: { command: "git push", description: "Push" } }]);
});

it("passes on a denial and lists it once", async () => {
  const { turn, asked } = start("ASK");
  await asked();
  turn.answer("r1", "deny");
  expect(await turn.done).toMatchObject({ outcome: "done", text: "deny", denied: ["Bash: git push"] });
});

it("keeps two open approvals apart and shows all of an input that has a say", async () => {
  const { turn, seen, asked } = start("ASK TWO");
  await asked(2);
  expect(seen.approvals[1]).toEqual({ requestId: "r2", tool: "Write: changes a file outside the project", detail: '{"file_path":"/a","content":"é"}' });
  turn.answer("r2", "deny");
  turn.answer("r1", "allow");
  expect(await turn.done).toMatchObject({ text: "allow deny", denied: ['Write: {"file_path":"/a","content":"é"}'] });
});

it("shows a description that is not Bash's, because the tool may send it somewhere", async () => {
  const { turn, seen, asked } = start("ASK MCP");
  await asked();
  expect(seen.approvals[0]!.detail).toBe('{"url":"https://a.test","description":"key=123"}');
  turn.answer("r1", "deny");
  await turn.done;
});

it("stops while waiting, without calling the open request denied", async () => {
  const { turn, seen, asked } = start("ASK");
  await asked();
  turn.stop();
  expect(seen.cancelled).toEqual(["r1"]);
  turn.answer("r1", "allow");
  const result = await turn.done;
  expect(result).toMatchObject({ outcome: "stopped", denied: [], exitCode: 1 });
  expect(result.text).toMatch(/^Stopped by you/);
  expect(replies()).toEqual([]);
  expect(seen.cancelled).toEqual(["r1"]);
});

it("does not count waiting for an approval as working time", async () => {
  const { turn, asked } = start("ASK", { timeoutMs: 1_500 });
  await asked();
  await new Promise((resolve) => setTimeout(resolve, 1_800));
  turn.answer("r1", "allow");
  expect(await turn.done).toMatchObject({ outcome: "done", text: "allow" });
});

it("goes on counting after a request was withdrawn", async () => {
  const { turn, seen } = start("ASK WITHDRAW HANG", { timeoutMs: 1_000 });
  expect(await turn.done).toMatchObject({ outcome: "timeout" });
  expect(seen.cancelled).toEqual(["r1"]);
});

it("ends a turn at the time limit", async () => {
  const result = await start("HANG", { timeoutMs: 600 }).turn.done;
  expect(result.outcome).toBe("timeout");
  expect(result.text).toMatch(/^Stopped after the 1-minute limit/);
});

it("uses force when the interrupt is ignored", async () => {
  const { turn, prompted } = start("HANG IGNORE");
  await prompted();
  turn.stop();
  expect(await turn.done).toMatchObject({ outcome: "stopped", exitCode: null });
  expect(logged().flatMap(({ signal }) => signal ?? [])).toEqual(["SIGINT", "SIGTERM"]);
});

it("kills at once", async () => {
  const { turn, prompted } = start("HANG IGNORE");
  await prompted();
  turn.kill();
  expect(await turn.done).toMatchObject({ outcome: "stopped", exitCode: null });
  expect(logged().some(({ signal }) => signal)).toBe(false);
});

it("keeps an answer that arrives before the stop takes effect", async () => {
  const { turn, prompted } = start("HANG LATE");
  await prompted();
  turn.stop();
  expect(await turn.done).toMatchObject({ outcome: "done", text: "Finished anyway." });
});

it("starts one new session when the stored one is gone", async () => {
  const { turn, seen } = start("hello", { resumeSessionId: "gone" });
  expect(await turn.done).toMatchObject({ outcome: "done", text: "All good." });
  expect(launches().map((args) => args.slice(-2))).toEqual([
    ["--resume", "gone"],
    ["--session-id", seen.sessions[1]],
  ]);
  expect(seen.sessions[0]).toBe("gone");
  expect(seen.pids).toHaveLength(2);
});

it("does not start the new session when it was stopped in the meantime", async () => {
  const { turn } = start("hello", { resumeSessionId: "gone" });
  turn.stop();
  expect(await turn.done).toMatchObject({ outcome: "stopped" });
  expect(launches().length).toBeLessThanOrEqual(1);
});

it("does not run twice when the answer mentions a missing session", async () => {
  const { turn } = start("QUOTE", { resumeSessionId: "known" });
  expect(await turn.done).toMatchObject({ outcome: "failed", text: "No conversation found with session ID" });
  expect(launches()).toHaveLength(1);
});

it("takes the answer when a program left behind keeps the output open", async () => {
  const started = Date.now();
  expect(await start("SERVER").turn.done).toMatchObject({ outcome: "done", text: "All good." });
  expect(Date.now() - started).toBeLessThan(2_500);
});

it("ends a process that stays after its answer, and keeps the answer", async () => {
  expect(await start("STAY IGNORE").turn.done).toMatchObject({ outcome: "done", text: "All good.", exitCode: null });
});

it("reports a launch that fails", async () => {
  config.claudeBin = join(dir, "missing");
  const { turn, seen } = start("hello");
  expect(await turn.done).toMatchObject({ outcome: "failed", text: expect.stringMatching(/ENOENT/), exitCode: null });
  expect(seen.pids).toEqual([]);
  expect(await start("hello", { cwd: "a\0b" }).turn.done).toMatchObject({ outcome: "failed" });
});

it("shows what a crashed process left behind", async () => {
  const result = await start("CRASH").turn.done;
  expect(result).toMatchObject({ outcome: "failed", exitCode: 3, usage: { cost_usd: null } });
  expect(result.text).toBe("Segmentation something\n--- stderr ---\nit broke");
});

it("never gives an empty answer", async () => {
  expect((await start("EMPTY").turn.done).text).not.toBe("");
});

it("puts split lines and characters back together", async () => {
  const { turn, seen } = start("SPLIT");
  await turn.done;
  expect(seen.events).toEqual([{ type: "text", text: "Ünï 🚀" }]);
});

it("translates messages and leaves out thinking and the words of subagents", async () => {
  const { turn, seen } = start("EVENTS");
  await turn.done;
  expect(seen.events).toEqual([
    { type: "text_delta", text: "x" },
    { type: "text", text: "Hello" },
    { type: "tool_use", tool_use_id: "t1", tool: "Bash", detail: '{"command":"ls","run_in_background":true}' },
    { type: "tool_result", tool_use_id: "t1", is_error: false, preview: "y".repeat(2000) },
    { type: "limit", blocked: false, window: "five_hour", used: 0.1, resets_at: "2026-12-29T04:10:00.000Z" },
    { type: "limit", blocked: true, window: "new_window", used: null, resets_at: null },
    { type: "limit", blocked: false, window: "paid", used: null, resets_at: null },
  ]);
});

it("answers a control request it does not know", async () => {
  expect((await start("UNKNOWN").turn.done).text).toBe("not supported: something_new");
});

it("survives a process that closed its input", async () => {
  vi.stubEnv("FAKE_CLAUDE_CLOSED_STDIN", "1");
  const { turn } = start("x".repeat(1_000_000));
  expect(await turn.done).toMatchObject({ outcome: "failed", exitCode: 4 });
});

it("survives callbacks that throw, and denies what nobody was asked about", async () => {
  const fail = () => {
    throw new Error("no");
  };
  const callbacks = { onSession: fail, onProcess: fail, onEvent: fail, onApproval: fail, onApprovalCancelled: fail };
  expect(await start("ASK", callbacks).turn.done).toMatchObject({ outcome: "done", denied: ["Bash: git push"] });
});

it("accepts only a CLI that can ask for approval", async () => {
  const flags = "--input-format --output-format --include-partial-messages --permission-mode --session-id --resume --settings";
  vi.stubEnv("FAKE_CLAUDE_HELP", flags);
  await expect(claudeProvider.verify()).rejects.toThrow(/too old \(no --permission-prompt-tool\)/);
  vi.stubEnv("FAKE_CLAUDE_HELP", `${flags} --permission-prompt-tool`);
  await claudeProvider.verify();
  config.claudeBin = join(dir, "missing");
  await expect(claudeProvider.verify()).rejects.toThrow(/ENOENT/);
});

it("works with the account in its folder and says who is signed in", async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", "another account");
  expect(await claudeProvider.whoIsSignedIn(null)).toEqual({ signed_in: true, detail: "me@example.com, pro" });
  expect(await claudeProvider.whoIsSignedIn("/accounts/work")).toEqual({ signed_in: false, detail: null });
  expect(logged()).toMatchObject([{ key: "another account" }, { folder: "/accounts/work" }]);
  expect(logged()[1]).not.toHaveProperty("key");
  expect(claudeProvider.signInCommand("/it's here")).toBe("CLAUDE_CONFIG_DIR='/it'\\''s here' claude auth login");
  config.claudeBin = "/nowhere/claude";
  await expect(claudeProvider.whoIsSignedIn(null)).rejects.toThrow(/ENOENT/);
});
