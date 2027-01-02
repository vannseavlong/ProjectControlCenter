import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { promisify } from "node:util";
import type { AgentEvent, AgentMode, Decision } from "@pcc/protocol";
import { config } from "./config";
import { criticalReason } from "./gate";
import { logger } from "./logger";
import type { Provider, Turn, TurnOptions, TurnResult, TurnTool } from "./provider";
import { agentSettings, providerEnv, TOOL_SERVER } from "./sandbox";
import { escalate, failure, isoTime, keepAwake, lineReader, record, runVendor, safely, shellQuote, signalGroup, stoppedText, WorkClock, type EndReason, type Json } from "./turn-process";

/*
 * One turn of Claude Code over its stream-json protocol. Checked against the real CLI, 2.1.358:
 * - The prompt goes to stdin as a `user` message. After the `result` line, closing stdin ends the process.
 * - `can_use_tool` asks for approval and waits for as long as it takes. Several can be open at once.
 * - `interrupt` ends the turn with an error result and leaves a session that can be resumed. A request that
 *   was open is withdrawn, but still listed in `permission_denials`.
 * - A server of type `sdk` in `--mcp-config` is this program: its requests arrive as `mcp_message`. It has to be named
 *   in an `initialize` request, and the prompt has to wait for the answer to that.
 * - `--resume` with an unknown id gives only an error result with `startup_failure_reason`.
 */

type LaunchResult = TurnResult & { sessionMissing: boolean };

const INITIALIZE = "initialize";
const GATE = "gate";
const PREVIEW_LENGTH = 2_000;
const DENIED_LENGTH = 300;
const NEEDED_FLAGS = [
  "--input-format",
  "--output-format",
  "--include-partial-messages",
  "--permission-mode",
  "--permission-prompt-tool",
  "--session-id",
  "--resume",
  "--settings",
];

export const claudeProvider: Provider = {
  id: "claude",
  verify,
  startTurn,
  signInCommand: (folder) => `${folder ? `CLAUDE_CONFIG_DIR=${shellQuote(folder)} ` : ""}claude auth login`,
  async whoIsSignedIn(folder) {
    // It exits with 1 when nobody is signed in, and still prints the answer.
    const stdout = await runVendor(config.claudeBin, ["auth", "status", "--json"], providerEnv("claude", folder)).catch(
      (err: { stdout?: string }) => {
        if (err.stdout?.trim()) return err.stdout;
        throw err;
      },
    );
    const status = record(JSON.parse(stdout));
    if (typeof status.loggedIn !== "boolean") throw new Error("Claude Code gave no answer about its login.");
    const parts = [status.email, status.subscriptionType ?? status.authMethod].filter((part) => typeof part === "string" && part);
    return { signed_in: status.loggedIn, detail: status.loggedIn ? parts.join(", ") || null : null };
  },
  signOut: async (folder) => void (await runVendor(config.claudeBin, ["auth", "logout"], providerEnv("claude", folder))),
};

/** Older versions can't ask for approval over stdin. Without that no agent may start. */
async function verify(): Promise<void> {
  const { stdout } = await promisify(execFile)(config.claudeBin, ["--help"], { maxBuffer: 10 * 1024 * 1024 });
  const missing = NEEDED_FLAGS.filter((flag) => !stdout.includes(flag));
  if (missing.length > 0) {
    throw new Error(`this Claude Code version is too old (no ${missing.join(", ")}), run \`claude update\``);
  }
}

function startTurn(options: TurnOptions): Turn {
  let current: Launch | null = null;
  let stopRequested = false;

  const launch = async (sessionId: string, flag: "--resume" | "--session-id"): Promise<LaunchResult> => {
    safely("onSession", () => options.onSession(sessionId));
    try {
      current = new Launch(options, [flag, sessionId]);
    } catch (err) {
      // For example a folder name with a null character: spawn throws instead of emitting "error".
      return { ...failure(launchError(options.cwd, err)), sessionMissing: false };
    }
    return current.done;
  };

  const run = async (): Promise<TurnResult> => {
    if (options.resumeSessionId) {
      const { sessionMissing, ...result } = await launch(options.resumeSessionId, "--resume");
      if (!sessionMissing) return result;
      if (stopRequested) return { ...result, outcome: "stopped", text: stoppedText("stopped", options.timeoutMs) };
      logger.warn("stored session no longer exists, starting a new one", {
        stale_session_id: options.resumeSessionId,
      });
    }
    const { sessionMissing: _unused, ...result } = await launch(randomUUID(), "--session-id");
    void _unused;
    return result;
  };

  return {
    done: run(),
    answer: (requestId, decision) => current?.answer(requestId, decision),
    stop: () => {
      stopRequested = true;
      current?.end("stopped");
    },
    kill: () => {
      stopRequested = true;
      current?.kill();
    },
  };
}

/** One process. A turn needs a second one when the session to continue no longer exists. */
class Launch {
  readonly done: Promise<LaunchResult>;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly clock: WorkClock;
  private readonly open = new Map<string, { tool: string; input: Json; toolUseId: unknown }>();
  private readonly denied = new Set<string>();
  /** Tool uses nobody decided on. The CLI lists them as denied. */
  private readonly undecided = new Set<unknown>();
  private callOff: () => void = () => {};
  private outputTimer: NodeJS.Timeout | undefined;
  private endReason: EndReason | null = null;
  private result: Json | null = null;
  private exited = false;
  private settled = false;
  private turnBegan = false;
  private lastText = "";
  private lastRawLine = "";
  private stderr = "";
  private resolve: (result: LaunchResult) => void = () => {};

  constructor(
    private readonly options: TurnOptions,
    private readonly sessionArgs: string[],
  ) {
    this.child = spawn(config.claudeBin, cliArgs(options, sessionArgs), {
      cwd: options.cwd,
      env: providerEnv("claude", options.accountFolder),
      stdio: "pipe",
      // Own process group, so Ctrl-C in the bridge's terminal doesn't also cut off the agent.
      detached: process.platform !== "win32",
    });
    this.done = new Promise((resolve) => (this.resolve = resolve));
    this.clock = new WorkClock(options.timeoutMs, () => this.end("timeout"));
    this.listen();

    const { pid } = this.child;
    if (pid === undefined) return;
    keepAwake(pid);
    safely("onProcess", () => options.onProcess(pid));
    const request = {
      subtype: "initialize",
      hooks: { PreToolUse: [{ matcher: null, hookCallbackIds: [GATE] }] },
      ...(options.tools && { sdkMcpServers: [TOOL_SERVER] }),
    };
    this.send({ type: "control_request", request_id: INITIALIZE, request });
  }

  private sendPrompt(): void {
    this.send({
      type: "user",
      message: { role: "user", content: this.options.prompt },
      parent_tool_use_id: null,
      session_id: "",
    });
  }

  answer(requestId: string, decision: Decision): void {
    const request = this.open.get(requestId);
    if (!request) return;
    this.open.delete(requestId);
    if (decision === "allow") {
      this.reply(requestId, { behavior: "allow", updatedInput: request.input });
    } else {
      this.denied.add(deniedLabel(request.tool, request.input));
      this.reply(requestId, { behavior: "deny", message: "The owner denied this action." });
    }
    this.resumeClock();
  }

  end(reason: EndReason): void {
    if (this.endReason || this.result || this.exited) return;
    this.endReason = reason;
    this.clock.pause();
    this.cancelApprovals();
    this.send({ type: "control_request", request_id: randomUUID(), request: { subtype: "interrupt" } });
    this.escalate();
  }

  kill(): void {
    if (this.exited) return;
    this.endReason ??= "stopped";
    signalGroup(this.child, "SIGKILL");
  }

  private listen(): void {
    const { child } = this;
    const readLine = lineReader((line) => this.readLine(line));
    const stderrDecoder = new StringDecoder("utf8");
    child.stdout.on("data", (chunk: Buffer) => readLine(chunk));
    child.stderr.on("data", (chunk: Buffer) => (this.stderr += stderrDecoder.write(chunk)));
    // The process can be gone before a write arrives (EPIPE). Its exit tells the outcome.
    child.stdin.on("error", () => {});

    child.on("error", (err) => {
      // Also emitted when a signal can't be sent, which is no reason to give up on a running process.
      if (child.pid === undefined) {
        this.settle({ ...failure(launchError(this.options.cwd, err)), sessionMissing: false });
      }
    });

    const finish = (exitCode: number | null) => {
      if (this.settled) return;
      readLine(null);
      this.settle(this.outcome(exitCode));
    };
    // "close" waits for everyone who holds the output, such as a server the agent started. The run is
    // over at "exit": the clock stops there, and the output gets a moment to arrive.
    child.on("exit", (exitCode) => {
      this.exited = true;
      this.clock.pause();
      this.callOff();
      this.cancelApprovals();
      this.outputTimer = setTimeout(() => finish(exitCode), config.outputGraceMs);
    });
    child.on("close", finish);
  }

  private settle(result: LaunchResult): void {
    if (this.settled) return;
    this.settled = true;
    this.clock.pause();
    this.callOff();
    clearTimeout(this.outputTimer);
    this.child.stdin.destroy();
    this.child.stdout.destroy();
    this.child.stderr.destroy();
    this.resolve(result);
  }

  private readLine(line: string): void {
    if (this.settled || !line.trim()) return;
    let message: Json;
    try {
      message = record(JSON.parse(line));
    } catch {
      this.lastRawLine = line.trim();
      return;
    }
    this.readMessage(message);
  }

  private readMessage(message: Json): void {
    switch (message.type) {
      case "control_request":
        this.turnBegan = true;
        return this.readControlRequest(message);
      case "control_response":
        if (record(message.response).request_id === INITIALIZE) {
          // Without the gate nothing may run.
          if (record(message.response).subtype === "success") this.sendPrompt();
          else {
            this.stderr += `Claude did not accept the check of critical actions: ${String(record(message.response).error)}`;
            signalGroup(this.child, "SIGKILL");
          }
        }
        return;
      case "control_cancel_request":
        return this.withdraw(message.request_id);
      case "result":
        return this.readResult(message);
      case "assistant":
      case "user":
      case "stream_event":
        this.turnBegan = true;
    }
    for (const event of toEvents(message)) {
      if (event.type === "text") this.lastText = event.text;
      safely("onEvent", () => this.options.onEvent(event));
    }
  }

  private readControlRequest(message: Json): void {
    const requestId = message.request_id;
    if (typeof requestId !== "string" || this.open.has(requestId)) return;
    const request = record(message.request);
    if (request.subtype === "mcp_message" && this.options.tools) {
      void this.callTool(record(request.message), this.options.tools).then((mcp_response) =>
        this.reply(requestId, { mcp_response }),
      );
      return;
    }
    if (request.subtype === "hook_callback" && request.callback_id === GATE) {
      const call = record(request.input);
      this.reply(requestId, this.mustAsk(String(call.tool_name), record(call.tool_input)) ? ASK_FIRST : {});
      return;
    }
    if (request.subtype !== "can_use_tool") {
      const error = `not supported: ${String(request.subtype)}`;
      this.send({ type: "control_response", response: { subtype: "error", request_id: requestId, error } });
      return;
    }
    const tool = String(request.tool_name);
    const input = record(request.input);
    if (this.endReason || this.result || this.exited) {
      this.undecided.add(request.tool_use_id);
      this.reply(requestId, { behavior: "deny", message: "The turn is over." });
    } else if (this.options.fullAccess && !this.mustAsk(tool, input)) {
      this.reply(requestId, { behavior: "allow", updatedInput: input });
    } else {
      this.ask(requestId, { tool, input, toolUseId: request.tool_use_id });
    }
  }

  /** Checked before every tool, in every mode. Claude then asks, whatever its mode or settings say. */
  private mustAsk(tool: string, input: Json): boolean {
    return (!this.options.fullAccess && input[OUTSIDE] === true) || this.critical(tool, input) !== null;
  }

  private critical(tool: string, input: Json): string | null {
    const { cwd, fullAccess, protect, accountFolder } = this.options;
    return criticalReason(tool, input, { cwd, sandboxed: !fullAccess && (config.sandbox || !!protect), accountFolder });
  }

  /** Answers one message of the Model Context Protocol. Never rejects. */
  private async callTool(message: Json, tools: TurnTool[]): Promise<Json> {
    const params = record(message.params);
    const answer = (result: Json) => ({ jsonrpc: "2.0", id: message.id ?? 0, result });
    switch (message.method) {
      case "initialize": {
        const serverInfo = { name: TOOL_SERVER, version: "1" };
        return answer({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo });
      }
      case "tools/list":
        return answer({ tools: tools.map(({ name, description, schema }) => ({ name, description, inputSchema: schema })) });
      case "tools/call": {
        const tool = tools.find(({ name }) => name === params.name);
        const text = (value: string, isError: boolean) => answer({ content: [{ type: "text", text: value }], isError });
        try {
          if (!tool) throw new Error("There is no such tool.");
          if (this.endReason || this.result || this.exited) throw new Error("The turn is over.");
          return text(await tool.run(record(params.arguments)), false);
        } catch (err) {
          return text(err instanceof Error ? err.message : String(err), true);
        }
      }
      default:
        return answer({});
    }
  }

  private ask(requestId: string, request: { tool: string; input: Json; toolUseId: unknown }): void {
    this.open.set(requestId, request);
    this.clock.pause();
    const { tool, input } = request;
    const reason = this.critical(tool, input);
    const asked = safely("onApproval", () =>
      this.options.onApproval({ requestId, tool: reason ? `${toolLabel(tool, input)}: ${reason}` : toolLabel(tool, input), detail: describeInput(tool, input) }),
    );
    // Nobody knows about the request, so nobody would ever answer it.
    if (!asked) this.answer(requestId, "deny");
  }

  private withdraw(requestId: unknown): void {
    if (typeof requestId !== "string") return;
    const request = this.open.get(requestId);
    if (!request) return;
    this.open.delete(requestId);
    this.undecided.add(request.toolUseId);
    safely("onApprovalCancelled", () => this.options.onApprovalCancelled(requestId));
    this.resumeClock();
  }

  private cancelApprovals(): void {
    for (const requestId of [...this.open.keys()]) this.withdraw(requestId);
  }

  private resumeClock(): void {
    if (this.open.size === 0 && !this.endReason && !this.result && !this.exited) this.clock.start();
  }

  private readResult(result: Json): void {
    // Work in the background can lead to another answer. Being ended after an answer doesn't undo it.
    if (this.result && !endedNormally(result)) return;
    this.result = result;
    this.clock.pause();
    this.cancelApprovals();
    this.child.stdin.end();
    if (!this.exited) this.escalate();
  }

  private escalate(): void {
    this.callOff();
    this.callOff = escalate(this.child);
  }

  private reply(requestId: string, response: Json): void {
    this.send({ type: "control_response", response: { subtype: "success", request_id: requestId, response } });
  }

  private send(message: Json): void {
    if (this.child.stdin.writable) this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private outcome(exitCode: number | null): LaunchResult {
    const { result, endReason } = this;
    const cost = result?.total_cost_usd;
    const tokens = record(result?.usage);
    const base = {
      denied: this.allDenied(),
      exitCode,
      usage: {
        input_tokens: sum(tokens.input_tokens, tokens.cache_creation_input_tokens, tokens.cache_read_input_tokens),
        output_tokens: sum(tokens.output_tokens),
        cost_usd: typeof cost === "number" ? cost : null,
      },
      sessionMissing: this.sessionMissing(exitCode),
    };
    if (result && endedNormally(result)) {
      return { ...base, outcome: "done", text: resultText(result) || this.lastText || "Finished without an answer." };
    }
    if (endReason) {
      return { ...base, outcome: endReason, text: stoppedText(endReason, this.options.timeoutMs) };
    }
    return { ...base, outcome: "failed", text: this.errorText(exitCode) };
  }

  private errorText(exitCode: number | null): string {
    const fromResult = this.result ? resultText(this.result) || resultErrors(this.result) : "";
    if (fromResult) return fromResult;
    const output = [this.lastRawLine, this.stderr.trim()].filter(Boolean).join("\n--- stderr ---\n");
    return output || `claude exited with code ${exitCode} and gave no answer`;
  }

  private allDenied(): string[] {
    const denials = this.result?.permission_denials;
    for (const denial of Array.isArray(denials) ? denials.map(record) : []) {
      if (this.undecided.has(denial.tool_use_id)) continue;
      this.denied.add(deniedLabel(String(denial.tool_name), record(denial.tool_input)));
    }
    return [...this.denied];
  }

  private sessionMissing(exitCode: number | null): boolean {
    // Once the turn began, an answer that happens to contain the words must not start a second run.
    if (this.sessionArgs[0] !== "--resume" || exitCode === 0 || this.turnBegan) return false;
    if (this.result && endedNormally(this.result)) return false;
    if (this.result?.startup_failure_reason === "resume_target_not_found") return true;
    return /no conversation found/i.test(this.result ? resultErrors(this.result) : this.stderr);
  }
}

const ASK_FIRST = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: "The owner decides about critical actions." } };

/** Claude's own plan mode writes its plan to a file and asks about plain commands. Ours is a sandbox that can't be written in. */
const CLAUDE_MODE: Record<AgentMode, string> = { manual: "manual", accept_edits: "acceptEdits", plan: "acceptEdits", auto: "auto" };

function cliArgs(options: TurnOptions, sessionArgs: string[]): string[] {
  const { cwd, fullAccess, mode, protect, tools, budgetUsd } = options;
  const readOnly = !fullAccess && mode === "plan";
  const settings = agentSettings({ cwd, mode, protect, hasTools: !!tools });
  const servers = { mcpServers: { [TOOL_SERVER]: { type: "sdk", name: TOOL_SERVER } } };
  const permissionArgs = [
    ...["--permission-mode", fullAccess ? "bypassPermissions" : CLAUDE_MODE[mode], "--permission-prompt-tool", "stdio"],
    ...(fullAccess ? [] : ["--settings", settings]),
  ];
  return [
    "-p",
    ...["--input-format", "stream-json", "--output-format", "stream-json"],
    ...["--verbose", "--include-partial-messages"],
    // Its question would arrive as an approval, and "allow" is no answer. Without it the agent asks in its reply.
    ...["--disallowedTools", ["AskUserQuestion", ...(readOnly ? ["Edit", "Write", "NotebookEdit"] : [])].join(",")],
    ...(tools ? ["--mcp-config", JSON.stringify(servers)] : []),
    ...(budgetUsd ? ["--max-budget-usd", String(budgetUsd)] : []),
    ...permissionArgs,
    ...sessionArgs,
  ];
}

function toEvents(message: Json): AgentEvent[] {
  const fromSubagent = typeof message.parent_tool_use_id === "string";
  switch (message.type) {
    case "stream_event": {
      const delta = record(record(message.event).delta);
      if (fromSubagent || delta.type !== "text_delta" || typeof delta.text !== "string" || !delta.text) return [];
      return [{ type: "text_delta", text: delta.text }];
    }
    case "assistant":
      return contentBlocks(message).flatMap((block) => assistantEvent(block, fromSubagent));
    case "user":
      return contentBlocks(message).flatMap(toolResultEvent);
    case "rate_limit_event":
      return [limitEvent(record(message.rate_limit_info))];
    default:
      return [];
  }
}

function assistantEvent(block: Json, fromSubagent: boolean): AgentEvent[] {
  if (block.type === "text" && !fromSubagent && typeof block.text === "string" && block.text.trim()) {
    return [{ type: "text", text: block.text }];
  }
  if (block.type === "tool_use") {
    const tool = String(block.name);
    const detail = describeInput(tool, record(block.input));
    return [{ type: "tool_use", tool_use_id: String(block.id), tool, detail }];
  }
  return [];
}

function toolResultEvent(block: Json): AgentEvent[] {
  if (block.type !== "tool_result") return [];
  const preview = previewOf(block.content).slice(0, PREVIEW_LENGTH);
  return [{ type: "tool_result", tool_use_id: String(block.tool_use_id), is_error: block.is_error === true, preview }];
}

function previewOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map(record)
    .map((part) => (typeof part.text === "string" ? part.text : `[${String(part.type)}]`))
    .join("\n");
}

function limitEvent(info: Json): AgentEvent {
  const window = typeof info.rateLimitType === "string" ? info.rateLimitType : null;
  const used = window ? record(record(info.unifiedWindows)[window]).utilization : null;
  return {
    type: "limit",
    // With extra usage bought, it goes on after the limit.
    blocked: info.status === "rejected" && info.isUsingOverage !== true && !String(info.overageStatus).startsWith("allowed"),
    window,
    used: typeof used === "number" ? used : null,
    resets_at: isoTime(info.resetsAt),
  };
}

/**
 * The owner approves exactly this text. A lone command, path or address is shown as it is. As soon as
 * something else has a say in what happens, everything is shown. Only Bash has a `description` that does
 * nothing: other tools may send theirs somewhere.
 */
function describeInput(tool: string, input: Json): string {
  const shownElsewhere = (name: string) => name === "description" || (name === OUTSIDE && input[OUTSIDE] === true);
  const fields = Object.entries(input).filter(([name]) => tool !== "Bash" || !shownElsewhere(name));
  const [name, value] = fields[0] ?? [];
  const isPlain = fields.length === 1 && ["command", "file_path", "url", "host"].includes(name ?? "");
  return isPlain && typeof value === "string" && value ? value : JSON.stringify(input);
}

const OUTSIDE = "dangerouslyDisableSandbox";

function toolLabel(tool: string, input: Json): string {
  if (tool === "SandboxNetworkAccess") return "Network access";
  return tool === "Bash" && input[OUTSIDE] === true ? "Bash outside the sandbox" : tool;
}

const deniedLabel = (tool: string, input: Json) => `${toolLabel(tool, input)}: ${describeInput(tool, input).slice(0, DENIED_LENGTH)}`;

function endedNormally(result: Json): boolean {
  return result.is_error !== true && result.subtype === "success" && !/^aborted/.test(String(result.terminal_reason));
}

const resultText = (result: Json) =>
  typeof result.result === "string" && result.result.trim() ? result.result : "";

const resultErrors = (result: Json) =>
  Array.isArray(result.errors) ? result.errors.map(String).join("\n").trim() : "";

/** Null without the first: then nothing was reported. */
const sum = (first: unknown, ...more: unknown[]): number | null =>
  typeof first !== "number" ? null : more.reduce<number>((total, next) => total + (typeof next === "number" ? next : 0), first);

const launchError = (cwd: string, err: unknown) =>
  `Failed to launch "${config.claudeBin}" in ${cwd}: ${err instanceof Error ? err.message : String(err)}`;

function contentBlocks(message: Json): Json[] {
  const { content } = record(message.message);
  return Array.isArray(content) ? content.map(record) : [];
}
