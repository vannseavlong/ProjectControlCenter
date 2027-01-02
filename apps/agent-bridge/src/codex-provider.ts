import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { AgentEvent, Decision } from "@pcc/protocol";
import { config } from "./config";
import { git } from "./git";
import { logger } from "./logger";
import type { Provider, Turn, TurnOptions, TurnResult } from "./provider";
import { providerEnv, secretPaths } from "./sandbox";
import { escalate, failure, isoTime, keepAwake, lineReader, NO_USAGE, record, runVendor, safely, shellQuote, signalGroup, stoppedText, WorkClock, type EndReason, type Json } from "./turn-process";

/*
 * One turn of Codex over `codex app-server`, JSON messages on stdin and stdout. Checked against the real program,
 * 0.180.0, with a simulated model:
 * - Questions go to an automatic reviewer unless `approvalsReviewer` is "user". What Codex says it applied is checked.
 * - A question about an edit has no content. That was in the `item/started` before it.
 * - `turn/interrupt` ends the turn and keeps the thread. Closing stdin ends the process.
 * - Its sandbox takes a named profile: it writes in the working folder and temporary folders only, not in `.git`, has
 *   no network, and paths marked "deny" stay closed.
 * - It trusts a project by itself when a thread starts, and then runs the MCP servers in the project's `.codex` outside
 *   the sandbox and merges its settings into ours. So the project is marked as not trusted, and the profile has a name
 *   that no file can know.
 * - The "deny" paths also hold for a command the owner allowed, and keep it without a network. Without them, rules in a
 *   Codex settings folder could let a command out without a question.
 * - Sub-agents report on the same connection, with thread ids of their own.
 */

/** Older versions were not checked, and may treat questions differently. */
const OLDEST = [0, 180, 0] as const;
const PREVIEW_LENGTH = 2_000;
const DENIED_LENGTH = 300;
const LIMITS_WAIT_MS = 3_000;
/** Errors that mean: this account can do no more for now. */
const USED_UP = new Set(["usageLimitExceeded", "apiKeySpendLimitExceeded", "projectSpendLimitExceeded", "organizationSpendLimitExceeded", "gatewaySpendLimitExceeded"]);
const WINDOWS: Record<number, string> = { 300: "five_hour", 10_080: "seven_day" };


export const codexProvider: Provider = {
  id: "codex",
  verify,
  startTurn,
  signInCommand: (folder) => `${folder ? `CODEX_HOME=${shellQuote(folder)} ` : ""}codex login`,
  async whoIsSignedIn(folder) {
    try {
      // Newer versions may print it to stderr, so the exit code decides.
      return { signed_in: true, detail: (await runVendor(config.codexBin, ["login", "status"], providerEnv("codex", folder))).trim() || null };
    } catch (err) {
      const { code, stdout = "", stderr = "" } = err as { code?: unknown; stdout?: string; stderr?: string };
      if (code === 1 && /not logged in/i.test(stdout + stderr)) return { signed_in: false, detail: null };
      throw err;
    }
  },
  signOut: async (folder) => void (await runVendor(config.codexBin, ["logout"], providerEnv("codex", folder))),
};

async function verify(): Promise<void> {
  let printed: string;
  try {
    printed = await runVendor(config.codexBin, ["--version"], providerEnv("codex", null));
  } catch (err) {
    if ((err as { code?: unknown }).code !== "ENOENT") throw err;
    throw new Error("Codex is not installed on this computer. Install it with: npm install -g @openai/codex", { cause: err });
  }
  const version = /(\d+)\.(\d+)\.(\d+)/.exec(printed)?.slice(1).map(Number);
  const difference = version && OLDEST.map((part, index) => version[index]! - part).find((step) => step !== 0);
  if (!version || (difference ?? 0) < 0) {
    throw new Error(`This Codex is too old (${printed.trim()}, needed is ${OLDEST.join(".")}). Update it with: npm install -g @openai/codex@latest`);
  }
}

function startTurn(options: TurnOptions): Turn {
  let current: CodexTurn | null = null;
  let ended: "stopped" | null = null;
  const run = async (): Promise<TurnResult> => {
    try {
      // Codex can't be made to ask about everything these two ask about, so it must not look as if it did.
      if (!options.fullAccess && (options.mode === "manual" || options.mode === "accept_edits")) {
        return failure("Codex can't work in this mode. Choose Plan or Auto, or a Claude account.");
      }
      await verify();
      if (ended) return { ...failure(stoppedText("stopped", options.timeoutMs)), outcome: "stopped" };
      const untrusted = options.fullAccess ? [] : await projectFolders(options.cwd);
      if (ended) return { ...failure(stoppedText("stopped", options.timeoutMs)), outcome: "stopped" };
      current = new CodexTurn(options, untrusted);
    } catch (err) {
      return failure(messageOf(err));
    }
    return current.done;
  };
  return {
    done: run(),
    answer: (requestId, decision) => current?.answer(requestId, decision),
    stop: () => {
      ended = "stopped";
      current?.end("stopped");
    },
    kill: () => {
      ended = "stopped";
      current?.kill();
    },
  };
}

/** Its own `codex` process, so an agent never shares one with another account or folder. */
class CodexTurn {
  readonly done: Promise<TurnResult>;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly clock: WorkClock;
  private readonly calls = new Map<number, { resolve: (result: Json) => void; reject: (err: Error) => void }>();
  /** Open questions, by request id. */
  private readonly open = new Map<string, { rpcId: unknown; label: string; reply: (decision: Decision) => Json }>();
  private readonly edits = new Map<string, unknown>();
  private readonly denied = new Set<string>();
  private readonly limits = new Map<string, AgentEvent & { type: "limit" }>();
  private lastCall = 0;
  private threadId = "";
  private turnId = "";
  private endReason: EndReason | null = null;
  private result: Pick<TurnResult, "outcome" | "text"> | null = null;
  private usage: TurnResult["usage"] = NO_USAGE;
  private seenTotal = -1;
  private usedUp = false;
  private readonly profile = `pcc_${randomBytes(8).toString("hex")}`;
  private lastText = "";
  private stderr = "";
  private exited = false;
  private settled = false;
  private callOff: () => void = () => {};
  private outputTimer: NodeJS.Timeout | undefined;
  private resolve: (result: TurnResult) => void = () => {};

  constructor(
    private readonly options: TurnOptions,
    untrusted: string[],
  ) {
    this.child = spawn(config.codexBin, serverArgs(options, this.profile, untrusted), {
      cwd: options.cwd,
      env: providerEnv("codex", options.accountFolder),
      stdio: "pipe",
      detached: process.platform !== "win32",
    });
    this.done = new Promise((resolve) => (this.resolve = resolve));
    this.clock = new WorkClock(options.timeoutMs, () => this.end("timeout"));
    this.listen();
    const { pid } = this.child;
    if (pid === undefined) return;
    keepAwake(pid);
    safely("onProcess", () => options.onProcess(pid));
    this.begin().catch((err: unknown) => this.finish({ outcome: "failed", text: messageOf(err) }));
  }

  answer(requestId: string, decision: Decision): void {
    const question = this.open.get(requestId);
    if (!question) return;
    this.open.delete(requestId);
    if (decision === "deny") this.denied.add(question.label);
    this.send({ id: question.rpcId, result: question.reply(decision) });
    this.resumeClock();
  }

  end(reason: EndReason): void {
    if (this.endReason || this.result || this.exited) return;
    this.endReason = reason;
    this.clock.pause();
    // Before its question is answered: with a no alone it would go on and try something else.
    if (this.turnId) this.call("turn/interrupt", { threadId: this.threadId, turnId: this.turnId }).catch(() => {});
    else this.child.stdin.end(); // Nothing began yet.
    this.cancelApprovals();
    this.escalate();
  }

  kill(): void {
    if (this.exited) return;
    this.endReason ??= "stopped";
    signalGroup(this.child, "SIGKILL");
  }

  private async begin(): Promise<void> {
    const { options } = this;
    await this.call("initialize", {
      clientInfo: { name: "project-control-center", title: "Project Control Center", version: "1" },
      capabilities: { experimentalApi: true },
    });
    this.send({ method: "initialized" });
    const { account, requiresOpenaiAuth } = await this.call("account/read", { refreshToken: false });
    if (!account && requiresOpenaiAuth) throw new Error("This Codex account is not signed in. Choose Accounts in the desktop app to see how.");

    const thread = await this.openThread();
    this.mustBeSafe(thread);
    this.threadId = String(record(thread.thread).id);
    if (this.endReason) return;
    safely("onSession", () => options.onSession(this.threadId));
    // Only for the display, so nothing waits for it.
    if (account) this.call("account/rateLimits/read", {}).then(({ rateLimits }) => this.readLimits(record(rateLimits)), () => {});
    const { turn } = await this.call("turn/start", {
      threadId: this.threadId,
      input: [{ type: "text", text: options.prompt, text_elements: [] }],
    });
    this.turnId = String(record(turn).id);
    // Stopped while it began: `end` could not name the turn yet.
    if (this.endReason) this.call("turn/interrupt", { threadId: this.threadId, turnId: this.turnId }).catch(() => {});
  }

  private async openThread(): Promise<Json> {
    const { cwd, fullAccess, mode, tools, resumeSessionId } = this.options;
    const readOnly = mode === "plan";
    const settings = {
      cwd,
      approvalsReviewer: "user",
      // Whoever may only read has nothing to ask for.
      approvalPolicy: fullAccess || readOnly ? "never" : "on-request",
      ...(fullAccess ? { sandbox: "danger-full-access" } : { permissions: this.profile }),
    };
    if (resumeSessionId) {
      try {
        return await this.call("thread/resume", { ...settings, threadId: resumeSessionId, excludeTurns: true });
      } catch (err) {
        if (!/no rollout found|thread not found|invalid thread id/i.test(messageOf(err))) throw err;
        logger.warn("stored session no longer exists, starting a new one", { stale_session_id: resumeSessionId });
      }
    }
    const dynamicTools = tools?.map(({ name, description, schema }) => ({ type: "function", name, description, inputSchema: schema }));
    return this.call("thread/start", { ...settings, ...(dynamicTools && { dynamicTools }) });
  }

  /** Settings from elsewhere, such as an administrator's, may overrule what was asked for. */
  private mustBeSafe(thread: Json): void {
    if (this.options.fullAccess) return;
    const policy = (this.options.mode === "plan") ? "never" : "on-request";
    const profile = record(thread.activePermissionProfile).id;
    const { type, networkAccess } = record(thread.sandbox);
    const isClosed = networkAccess === false && (type === "readOnly" || (type === "workspaceWrite" && !(this.options.mode === "plan")));
    if (thread.approvalsReviewer === "user" && thread.approvalPolicy === policy && profile === this.profile && isClosed) return;
    throw new Error("Codex did not take over the limits for this agent, so it was not started.");
  }

  private listen(): void {
    const { child } = this;
    const readLine = lineReader((line) => this.readLine(line));
    const stderrDecoder = new StringDecoder("utf8");
    child.stdout.on("data", (chunk: Buffer) => readLine(chunk));
    child.stderr.on("data", (chunk: Buffer) => (this.stderr = (this.stderr + stderrDecoder.write(chunk)).slice(-4_000)));
    child.stdin.on("error", () => {});
    child.on("error", (err) => {
      if (child.pid === undefined) this.settle(failure(`Failed to launch "${config.codexBin}" in ${this.options.cwd}: ${err.message}`));
    });
    const finish = (exitCode: number | null) => {
      if (this.settled) return;
      readLine(null);
      this.settle(this.outcome(exitCode));
    };
    child.on("exit", (exitCode) => {
      this.exited = true;
      this.clock.pause();
      this.callOff();
      this.cancelApprovals();
      this.outputTimer = setTimeout(() => finish(exitCode), config.outputGraceMs);
    });
    child.on("close", finish);
  }

  private settle(result: TurnResult): void {
    if (this.settled) return;
    this.settled = true;
    this.clock.pause();
    this.callOff();
    clearTimeout(this.outputTimer);
    for (const { reject } of this.calls.values()) reject(new Error("Codex has ended."));
    this.calls.clear();
    this.child.stdin.destroy();
    this.child.stdout.destroy();
    this.child.stderr.destroy();
    this.resolve(result);
  }

  private outcome(exitCode: number | null): TurnResult {
    const base = { denied: [...this.denied], exitCode, usage: this.usage };
    if (this.result?.outcome === "done") return { ...base, ...this.result };
    if (this.endReason) return { ...base, outcome: this.endReason, text: stoppedText(this.endReason, this.options.timeoutMs) };
    return { ...base, ...(this.result ?? { outcome: "failed", text: this.stderr.trim() || `codex exited with code ${exitCode} and gave no answer` }) };
  }

  /** The turn is over. The process gets a moment to write its files. */
  private finish(result: Pick<TurnResult, "outcome" | "text">): void {
    if (this.result || this.exited) return;
    this.result = result;
    this.clock.pause();
    this.cancelApprovals();
    this.child.stdin.end();
    this.escalate();
  }

  private readLine(line: string): void {
    if (this.settled || !line.trim()) return;
    let message: Json;
    try {
      message = record(JSON.parse(line));
    } catch {
      return;
    }
    const params = record(message.params);
    if (typeof message.method !== "string") this.readAnswer(message);
    else if (message.id !== undefined) this.readRequest(message.id, message.method, params);
    else this.readNotice(message.method, params);
  }

  private readAnswer(message: Json): void {
    const call = this.calls.get(message.id as number);
    if (!call) return;
    this.calls.delete(message.id as number);
    if (message.error) call.reject(new Error(String(record(message.error).message ?? "Codex reported an error.")));
    else call.resolve(record(message.result));
  }

  private readNotice(method: string, params: Json): void {
    if (method === "account/rateLimits/updated") return this.readLimits(record(params.rateLimits));
    // Also for sub-agents: their edits need approval too.
    if (method === "item/started" && record(params.item).type === "fileChange") {
      const item = record(params.item);
      this.edits.set(String(item.id), item.changes);
    }
    if (params.threadId !== this.threadId) return;
    switch (method) {
      case "item/agentMessage/delta":
        if (typeof params.delta === "string" && params.delta) this.emit({ type: "text_delta", text: params.delta });
        return;
      case "item/started":
      case "item/completed":
        for (const event of toEvents(record(params.item), method === "item/completed")) this.emit(event);
        return;
      case "thread/tokenUsage/updated":
        // A continued thread repeats the count of its last turn.
        if (params.turnId === this.turnId) this.readUsage(record(params.tokenUsage));
        return;
      case "error":
        if (params.willRetry !== true) this.readError(record(params.error));
        return;
      case "turn/completed":
        return void this.readEnd(record(params.turn));
    }
  }

  private async readEnd(turn: Json): Promise<void> {
    const error = record(turn.error);
    if (turn.status === "completed") return this.finish({ outcome: "done", text: this.lastText || "Finished without an answer." });
    if (turn.status === "interrupted" && this.endReason) return this.finish({ outcome: "stopped", text: "" });
    this.readError(error);
    if (this.usedUp) await this.reportUsedUp();
    this.finish({ outcome: "failed", text: typeof error.message === "string" && error.message ? error.message : "Codex stopped without a reason." });
  }

  private readError(error: Json): void {
    if (typeof error.codexErrorInfo === "string" && USED_UP.has(error.codexErrorInfo)) this.usedUp = true;
  }

  /** The numbers can come later than the error, so they are asked for. */
  private async reportUsedUp(): Promise<void> {
    if (this.limits.size === 0) {
      const asked = this.call("account/rateLimits/read", {}).then(({ rateLimits }) => this.readLimits(record(rateLimits)), () => {});
      await Promise.race([asked, new Promise((resolve) => setTimeout(resolve, LIMITS_WAIT_MS).unref())]);
    }
    const known = [...this.limits.values()];
    const full = known.filter(({ used }) => used !== null && used >= 1);
    // Codex says that a limit is reached, not which one.
    const reached = full.length > 0 ? full : known.slice(0, 1);
    if (reached.length === 0) this.emit({ type: "limit", blocked: true, window: null, used: null, resets_at: null });
    for (const limit of reached) this.emit({ ...limit, blocked: true });
  }

  private readLimits(limits: Json): void {
    // Others are for single models or features.
    if (limits.limitId !== "codex" && limits.limitId !== null && limits.limitId !== undefined) return;
    for (const window of [limits.primary, limits.secondary].map(record)) {
      if (typeof window.usedPercent !== "number") continue;
      const minutes = typeof window.windowDurationMins === "number" ? window.windowDurationMins : null;
      const name = minutes === null ? null : (WINDOWS[minutes] ?? `${minutes}_minutes`);
      const limit = { type: "limit", blocked: false, window: name, used: window.usedPercent / 100, resets_at: isoTime(window.resetsAt) } as const;
      const before = this.limits.get(name ?? "");
      this.limits.set(name ?? "", limit);
      if (before?.used !== limit.used || before.resets_at !== limit.resets_at) this.emit(limit);
    }
  }

  private readUsage(usage: Json): void {
    const total = record(usage.total).totalTokens;
    const { inputTokens, outputTokens } = record(usage.last);
    if (typeof total !== "number" || total === this.seenTotal) return; // Repeated.
    this.seenTotal = total;
    if (typeof inputTokens !== "number" || typeof outputTokens !== "number") return;
    this.usage = {
      input_tokens: (this.usage.input_tokens ?? 0) + inputTokens,
      output_tokens: (this.usage.output_tokens ?? 0) + outputTokens,
      cost_usd: null, // Codex does not say.
    };
  }

  private emit(event: AgentEvent): void {
    if (event.type === "text") this.lastText = event.text;
    safely("onEvent", () => this.options.onEvent(event));
  }

  private readRequest(rpcId: unknown, method: string, params: Json): void {
    switch (method) {
      case "item/tool/call":
        return void this.callTool(params).then((result) => this.send({ id: rpcId, result }));
      case "item/commandExecution/requestApproval": {
        const network = params.networkApprovalContext ? record(params.networkApprovalContext) : null;
        const tool = network ? "Network access" : params.kind === "command" || params.kind === undefined ? "Command with access to more files" : `Command (${String(params.kind)})`;
        return this.ask(rpcId, tool, describeCommand(params, this.options.cwd), (decision) => ({
          decision: decision === "allow" ? "accept" : "decline",
        }));
      }
      case "item/fileChange/requestApproval": {
        const changes = this.edits.get(String(params.itemId));
        // Nobody can agree to an edit that can't be shown.
        const detail = Array.isArray(changes) && changes.length > 0 ? describeEdit(changes, params.grantRoot) : null;
        return this.ask(rpcId, "Edit outside its folder", detail, (decision) => ({ decision: decision === "allow" ? "accept" : "decline" }));
      }
      case "item/permissions/requestApproval":
        return this.ask(rpcId, "More permissions", JSON.stringify({ cwd: params.cwd, permissions: params.permissions }), (decision) => ({
          permissions: decision === "allow" ? params.permissions : {},
          scope: "turn",
        }));
      case "mcpServer/elicitation/request":
        return this.send({ id: rpcId, result: { action: "decline", content: null } });
      default:
        this.send({ id: rpcId, error: { code: -32601, message: `not supported: ${method}` } });
    }
  }

  private ask(rpcId: unknown, tool: string, detail: string | null, reply: (decision: Decision) => Json): void {
    const requestId = `codex-${String(rpcId)}`;
    if (this.options.fullAccess) return this.send({ id: rpcId, result: reply("allow") });
    const label = `${tool}: ${(detail ?? "an edit that Codex did not describe").slice(0, DENIED_LENGTH)}`;
    if (this.endReason || this.result || this.exited || (this.options.mode === "plan") || !detail) {
      if (!this.endReason && !this.result) this.denied.add(label);
      return this.send({ id: rpcId, result: reply("deny") });
    }
    this.open.set(requestId, { rpcId, label, reply });
    this.clock.pause();
    if (!safely("onApproval", () => this.options.onApproval({ requestId, tool, detail }))) this.answer(requestId, "deny");
  }

  /** Never rejects. */
  private async callTool(params: Json): Promise<Json> {
    const answer = (text: string, success: boolean) => ({ contentItems: [{ type: "inputText", text }], success });
    try {
      const tool = this.options.tools?.find(({ name }) => name === params.tool);
      if (!tool || params.threadId !== this.threadId) throw new Error("There is no such tool.");
      if (this.endReason || this.result || this.exited) throw new Error("The turn is over.");
      return answer(await tool.run(record(params.arguments)), true);
    } catch (err) {
      return answer(messageOf(err), false);
    }
  }

  private cancelApprovals(): void {
    for (const [requestId, { rpcId, reply }] of [...this.open]) {
      this.open.delete(requestId);
      this.send({ id: rpcId, result: reply("deny") });
      safely("onApprovalCancelled", () => this.options.onApprovalCancelled(requestId));
    }
  }

  private resumeClock(): void {
    if (this.open.size === 0 && !this.endReason && !this.result && !this.exited) this.clock.start();
  }

  private escalate(): void {
    this.callOff();
    this.callOff = escalate(this.child);
  }

  private call(method: string, params: Json): Promise<Json> {
    const id = ++this.lastCall;
    return new Promise((resolve, reject) => {
      this.calls.set(id, { resolve, reject });
      this.send({ id, method, params });
    });
  }

  private send(message: Json): void {
    if (this.child.stdin.writable) this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }
}

/**
 * Every folder whose trust Codex could apply to this one: itself, those above it, and for a worktree the main repository.
 */
async function projectFolders(cwd: string): Promise<string[]> {
  const starts = [cwd, realpathSync(cwd)];
  try {
    const shared = (await git({ dir: cwd }, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).replace(/\n$/, "");
    starts.push(dirname(shared), dirname(realpathSync(shared)));
  } catch (err) {
    if (!/not a git repository/i.test(messageOf(err))) throw err;
  }
  const all = new Set<string>();
  for (const start of starts) for (let path = start; !all.has(path); path = dirname(path)) all.add(path);
  return [...all];
}

function serverArgs({ fullAccess, mode, protect = [] }: TurnOptions, profile: string, untrusted: string[]): string[] {
  const readOnly = mode === "plan";
  if (fullAccess) return ["app-server"];
  const { files, folders } = secretPaths();
  const rules = new Map([...protect.map((path) => [path, "read"] as const), ...[...files, ...folders].map((path) => [path, "deny"] as const)]);
  // JSON strings are valid TOML strings.
  const projects = untrusted.map((path) => `${JSON.stringify(path)}={trust_level="untrusted"}`).join(",");
  const filesystem = [...rules].map(([path, access]) => `${JSON.stringify(path)}="${access}"`).join(",");
  return [
    "app-server",
    ...["-c", `projects={${projects}}`],
    ...["-c", `default_permissions="${profile}"`],
    ...["-c", `permissions.${profile}={extends="${readOnly ? ":read-only" : ":workspace"}",filesystem={${filesystem}}}`],
  ];
}

/** The command alone when nothing else has a say in what happens, otherwise everything. */
function describeCommand(params: Json, cwd: string): string | null {
  const { command, networkApprovalContext, additionalPermissions } = params;
  const isPlain = typeof command === "string" && command && params.cwd === cwd && !networkApprovalContext && !additionalPermissions;
  if (isPlain) return command;
  if (!command && !networkApprovalContext && !additionalPermissions) return null;
  return JSON.stringify({ command, cwd: params.cwd, network: networkApprovalContext ?? undefined, permissions: additionalPermissions ?? undefined });
}

function describeEdit(changes: unknown[], grantRoot: unknown): string {
  const files = changes.map(record).map(({ path, kind, diff }) => {
    const { type, move_path } = record(kind);
    return `${String(type)} ${String(path)}${typeof move_path === "string" ? ` -> ${move_path}` : ""}\n${String(diff)}`;
  });
  return [...(grantRoot ? [`Also asks to write anywhere in ${String(grantRoot)}`] : []), ...files].join("\n");
}

function toEvents(item: Json, isOver: boolean): AgentEvent[] {
  const id = String(item.id);
  const used = (tool: string, detail: string, isError: boolean, preview: string): AgentEvent[] =>
    isOver
      ? [{ type: "tool_result", tool_use_id: id, is_error: isError, preview: preview.slice(0, PREVIEW_LENGTH) }]
      : [{ type: "tool_use", tool_use_id: id, tool, detail }];
  const failed = item.status === "failed" || item.status === "declined";
  switch (item.type) {
    case "agentMessage":
      return isOver && typeof item.text === "string" && item.text.trim() ? [{ type: "text", text: item.text }] : [];
    case "commandExecution": {
      const code = item.exitCode;
      return used("Command", String(item.command), failed || (typeof code === "number" && code !== 0), String(item.aggregatedOutput ?? (item.status === "declined" ? "Not allowed" : "")));
    }
    case "fileChange":
      return used("Edit", describeEdit(Array.isArray(item.changes) ? item.changes : [], null), failed, String(item.status));
    case "dynamicToolCall": {
      const text = (Array.isArray(item.contentItems) ? item.contentItems : []).map((part) => String(record(part).text ?? "")).join("\n");
      return used(`mcp__pcc__${String(item.tool)}`, JSON.stringify(item.arguments), item.success === false, text);
    }
    case "mcpToolCall":
      return used(`${String(item.server)}: ${String(item.tool)}`, JSON.stringify(item.arguments), failed, item.error ? JSON.stringify(item.error) : "");
    case "webSearch":
      return isOver ? [] : [{ type: "tool_use", tool_use_id: id, tool: "Web search", detail: String(item.query ?? "") }];
    default:
      return [];
  }
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
