import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentEvent } from "@pcc/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { codexProvider } from "./codex-provider";
import { config } from "./config";
import type { TurnOptions } from "./provider";

let dir: string;
let log: string;
interface LogEntry {
  args?: string[];
  home?: string;
  key?: string;
  otherKey?: string;
  sheetToken?: string;
  stdin?: { method?: string; params?: Record<string, unknown>; result?: unknown };
}
const logged = () => readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as LogEntry);
const server = () => logged().find(({ args }) => args?.[0] === "app-server")!;
const sent = (method: string) => logged().flatMap(({ stdin }) => (stdin?.method === method ? [stdin.params!] : []));
const replies = () => logged().flatMap(({ stdin }) => (stdin && !stdin.method ? [stdin.result] : []));

function start(prompt: string, extra: Partial<TurnOptions> = {}) {
  const seen = { sessions: [] as string[], events: [] as AgentEvent[], approvals: [] as { requestId: string; tool: string; detail: string }[], cancelled: [] as string[] };
  const turn = codexProvider.startTurn({
    accountFolder: null,
    cwd: dir,
    prompt,
    fullAccess: false,
    mode: "auto",
    timeoutMs: 10_000,
    onSession: (id) => seen.sessions.push(id),
    onProcess: () => {},
    onEvent: (event) => seen.events.push(event),
    onApproval: (request) => seen.approvals.push(request),
    onApprovalCancelled: (id) => seen.cancelled.push(id),
    ...extra,
  });
  const asked = () => vi.waitFor(() => expect(seen.approvals).toHaveLength(1), 5_000);
  return { turn, seen, asked };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pcc-codex-provider-"));
  log = join(dir, "codex.log");
  writeFileSync(log, "");
  vi.stubEnv("FAKE_CODEX_LOG", log);
  config.codexBin = fileURLToPath(new URL("./test/fake-codex.mjs", import.meta.url));
  for (const level of ["log", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

it("runs a turn and reports session, answer, tokens and limits", async () => {
  const { turn, seen } = start("hello helper");
  expect(await turn.done).toEqual({ outcome: "done", text: "All good.", denied: [], exitCode: 0, usage: { input_tokens: 136, output_tokens: 14, cost_usd: null } });
  expect(seen.sessions).toEqual(["t1"]);
  expect(seen.events).toEqual([
    { type: "limit", blocked: false, window: "seven_day", used: 0.42, resets_at: "2033-05-18T03:33:19.000Z" },
    { type: "text_delta", text: "All good." },
    { type: "text", text: "All good." },
  ]);
});

it("asks the owner, stays in its sandbox and keeps logins and the sheet out of reach", async () => {
  vi.stubEnv("ADMIN_OAUTH_REFRESH_TOKEN", "secret");
  vi.stubEnv("OPENAI_API_KEY", "other account");
  vi.stubEnv("ANTHROPIC_API_KEY", "other vendor");
  await start("hello", { accountFolder: "/accounts/work", protect: ["/shop/.git/HEAD"] }).turn.done;
  const { args, home, key, otherKey, sheetToken } = server();
  expect({ home, key, otherKey, sheetToken }).toEqual({ home: "/accounts/work", key: undefined, otherKey: undefined, sheetToken: undefined });
  const profile = args!.at(-1)!;
  expect(profile).toContain('extends=":workspace"');
  expect(profile).toContain(`${JSON.stringify(join(config.stateDir, "bridge.env"))}="deny"`);
  expect(profile).toMatch(/\.codex\/auth\.json"="deny"/);
  expect(profile).toContain('"/shop/.git/HEAD"="read"');
  expect(sent("thread/start")).toMatchObject([{ approvalsReviewer: "user", approvalPolicy: "on-request", permissions: expect.stringMatching(/^pcc_\w{16}$/) }]);
});

it("does not start when Codex overrules the limits", async () => {
  vi.stubEnv("FAKE_CODEX_REVIEWER", "auto_review");
  expect(await start("hello").turn.done).toMatchObject({ outcome: "failed", text: expect.stringMatching(/limits for this agent/) });
  vi.unstubAllEnvs();
  vi.stubEnv("FAKE_CODEX_LOG", log);
  vi.stubEnv("FAKE_CODEX_NETWORK", "1");
  expect(await start("hello").turn.done).toMatchObject({ outcome: "failed", text: expect.stringMatching(/limits for this agent/) });
  expect(sent("turn/start")).toEqual([]);
});

it("does not let Codex trust the project, also not through the repository of a worktree", async () => {
  const repo = join(realpathSync(dir), "repo");
  const copy = join(realpathSync(dir), "elsewhere", "copy");
  const sh = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
  sh("init", "-q", repo);
  sh("-C", repo, "commit", "-q", "--allow-empty", "-m", "first");
  sh("-C", repo, "worktree", "add", "-q", copy);
  await start("hello", { cwd: copy }).turn.done;
  const projects = server().args!.find((arg) => arg.startsWith("projects="))!;
  for (const path of [copy, join(copy, ".."), repo]) expect(projects).toContain(`${JSON.stringify(path)}={trust_level="untrusted"}`);
});

it("waits for the answer about a command, and tells what was denied", async () => {
  const { turn, seen, asked } = start("command hello");
  await asked();
  expect(seen.approvals[0]).toMatchObject({ tool: "Command with access to more files", detail: "/bin/zsh -lc 'git push'" });
  turn.answer(seen.approvals[0]!.requestId, "deny");
  expect(await turn.done).toMatchObject({ outcome: "done", denied: ["Command with access to more files: /bin/zsh -lc 'git push'"] });
  expect(replies()).toEqual([{ decision: "decline" }]);

  writeFileSync(log, "");
  const second = start("command elsewhere hello");
  await second.asked();
  expect(JSON.parse(second.seen.approvals[0]!.detail)).toEqual({ command: "/bin/zsh -lc 'git push'", cwd: "/" });
  second.turn.answer(second.seen.approvals[0]!.requestId, "allow");
  expect(await second.turn.done).toMatchObject({ outcome: "done", denied: [] });
  expect(replies()).toEqual([{ decision: "accept" }]);
});

it("shows an edit before it asks about it, and refuses one it can't show", async () => {
  const { turn, seen, asked } = start("edit");
  await asked();
  expect(seen.approvals[0]!.detail).toBe("update /etc/hosts\n+x");
  turn.answer(seen.approvals[0]!.requestId, "allow");
  expect(await turn.done).toMatchObject({ text: "edit: accept" });

  const blind = start("blind edit");
  expect(await blind.turn.done).toMatchObject({ text: "edit: decline", denied: [expect.stringMatching(/did not describe/)] });
  expect(blind.seen.approvals).toEqual([]);
});

it("lets a manager read and use its tools only", async () => {
  const tools = [{ name: "propose_tasks", description: "Plan", schema: { type: "object" }, run: async (input: unknown) => `got ${JSON.stringify(input)}` }];
  const { turn } = start("tool", { mode: "plan", tools });
  expect(await turn.done).toMatchObject({ text: 'true: got {"a":1}' });
  expect(server().args!.at(-1)).toContain('extends=":read-only"');
  expect(sent("thread/start")).toMatchObject([{ approvalPolicy: "never", dynamicTools: [{ type: "function", name: "propose_tasks" }] }]);
});

it("continues a thread, or starts a new one when it is gone", async () => {
  await start("hello", { resumeSessionId: "t7" }).turn.done;
  expect(sent("thread/resume")).toMatchObject([{ threadId: "t7", permissions: expect.stringMatching(/^pcc_/) }]);
  expect(sent("thread/start")).toEqual([]);
  const { turn, seen } = start("hello", { resumeSessionId: "gone" });
  expect(await turn.done).toMatchObject({ outcome: "done" });
  expect(seen.sessions).toEqual(["t1"]);
});

it("reports a reached limit with its window", async () => {
  const { turn, seen } = start("limit");
  expect(await turn.done).toMatchObject({ outcome: "failed", text: "You've hit your usage limit.", usage: { input_tokens: null } });
  const reached = { type: "limit", blocked: true, window: "five_hour", used: 1, resets_at: "2033-05-18T03:33:19.000Z" };
  expect(seen.events.at(-1)).toEqual(reached);
  const late = start("late limit");
  await late.turn.done;
  expect(late.seen.events.at(-1)).toEqual(reached);
});

it("stops properly, withdraws its question and keeps to the time limit", async () => {
  const { turn, seen, asked } = start("command");
  await asked();
  turn.stop();
  expect(await turn.done).toMatchObject({ outcome: "stopped", denied: [] });
  expect(seen.cancelled).toEqual([seen.approvals[0]!.requestId]);
  expect(sent("turn/interrupt")).toHaveLength(1);
  expect(await start("hang", { timeoutMs: 1_000 }).turn.done).toMatchObject({ outcome: "timeout" });
  const early = start("hello");
  early.turn.stop();
  expect(await early.turn.done).toMatchObject({ outcome: "stopped" });
});

it("says what is wrong: signed out, too old, missing, crashed", async () => {
  expect(await start("crash").turn.done).toMatchObject({ outcome: "failed", text: "it broke", exitCode: 3 });
  vi.stubEnv("FAKE_CODEX_VERSION", "0.99.0");
  expect((await start("hello").turn.done).text).toMatch(/too old/);
  vi.stubEnv("FAKE_CODEX_VERSION", "1.0.0");
  await codexProvider.verify();
  expect(await codexProvider.whoIsSignedIn(null)).toEqual({ signed_in: true, detail: "Logged in using ChatGPT" });
  vi.stubEnv("FAKE_CODEX_SIGNED_OUT", "1");
  expect((await start("hello").turn.done).text).toMatch(/not signed in/);
  expect(await codexProvider.whoIsSignedIn(null)).toEqual({ signed_in: false, detail: null });
  config.codexBin = "/nowhere/codex";
  expect((await start("hello").turn.done).text).toMatch(/not installed/);
});

it("refuses the modes it can't keep, without starting Codex", async () => {
  for (const mode of ["manual", "accept_edits"] as const) {
    expect(await start("hello", { mode }).turn.done).toMatchObject({ outcome: "failed", text: expect.stringContaining("can't work in this mode") });
  }
});
