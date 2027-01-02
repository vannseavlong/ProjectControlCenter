#!/usr/bin/env node
// Stands in for the Claude CLI in stream-json mode. Behaves like version 2.1.358 where the provider depends
// on it. Words in the prompt choose what it does.
import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { appendFileSync, writeSync } from "node:fs";
import process from "node:process";
import { createInterface } from "node:readline";
import { setInterval, setTimeout } from "node:timers";
import { setTimeout as sleep } from "node:timers/promises";

const args = process.argv.slice(2);
const after = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const log = (entry) => appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify(entry)}\n`);

if (args.includes("--help")) {
  writeSync(1, process.env.FAKE_CLAUDE_HELP ?? "");
  process.exit(0);
}
if (args[0] === "auth") {
  log({ args, folder: process.env.CLAUDE_CONFIG_DIR, key: process.env.ANTHROPIC_API_KEY });
  const loggedIn = !process.env.CLAUDE_CONFIG_DIR;
  writeSync(1, JSON.stringify(loggedIn ? { loggedIn, email: "me@example.com", subscriptionType: "pro" } : { loggedIn, authMethod: "none" }));
  process.exit(loggedIn ? 0 : 1);
}
log({ args, sheetToken: process.env.ADMIN_OAUTH_REFRESH_TOKEN });

const print = (message) => writeSync(1, `${JSON.stringify(message)}\n`);
const result = (extra = {}) =>
  print({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "All good.",
    terminal_reason: "completed",
    total_cost_usd: 0.01,
    usage: { input_tokens: 10, cache_creation_input_tokens: 20, cache_read_input_tokens: 100, output_tokens: 7 },
    permission_denials: denials,
    ...extra,
  });
const assistant = (content, parent = null) =>
  print({ type: "assistant", message: { role: "assistant", content }, parent_tool_use_id: parent });
const denials = [];
const waiting = new Map();
let prompt = "";

if (after("--resume") === "gone") {
  const error = "No conversation found with session ID: gone";
  writeSync(2, `${error}\n`);
  result({
    subtype: "error_during_execution",
    is_error: true,
    result: undefined,
    terminal_reason: undefined,
    total_cost_usd: 0,
    errors: [error],
    startup_failure_reason: "resume_target_not_found",
  });
  process.exit(1);
}

/** One message to a server in the program that started this one. */
function callServer(server_name, message) {
  const request_id = `mcp-${message.id}`;
  print({ type: "control_request", request_id, request: { subtype: "mcp_message", server_name, message: { jsonrpc: "2.0", ...message } } });
  return new Promise((resolve) => waiting.set(request_id, (response) => resolve(response.mcp_response.result)));
}

/** What the program that started this one says before a tool runs. */
function beforeTool(tool_name, tool_input) {
  const request_id = `hook-${waiting.size}`;
  print({ type: "control_request", request_id, request: { subtype: "hook_callback", callback_id: "gate", input: { hook_event_name: "PreToolUse", tool_name, tool_input } } });
  return new Promise((resolve) => waiting.set(request_id, (response) => resolve(response.hookSpecificOutput?.permissionDecision ?? "mode decides")));
}

/** Asks and waits for the answer. */
function ask(id, tool_name, input) {
  const tool_use_id = `tool-${id}`;
  assistant([{ type: "tool_use", id: tool_use_id, name: tool_name, input }]);
  print({
    type: "control_request",
    request_id: id,
    request: { subtype: "can_use_tool", tool_name, input, tool_use_id },
  });
  return new Promise((resolve) =>
    waiting.set(id, (response) => {
      if (response.behavior === "deny") denials.push({ tool_name, tool_use_id, tool_input: input });
      resolve(response.behavior);
    }),
  );
}

function interrupt(requestId) {
  if (prompt.includes("IGNORE")) return;
  if (prompt.includes("LATE")) return result({ result: "Finished anyway." });
  for (const id of waiting.keys()) {
    denials.push({ tool_name: "Bash", tool_use_id: `tool-${id}`, tool_input: { command: "git push" } });
    print({ type: "control_cancel_request", request_id: id });
  }
  print({ type: "control_response", response: { subtype: "success", request_id: requestId, response: {} } });
  result({
    subtype: "error_during_execution",
    is_error: true,
    result: undefined,
    terminal_reason: "aborted_tools",
    errors: ["[ede_diagnostic]"],
  });
  process.exitCode = 1;
}

/** Each byte on its own, so lines and characters are split. */
async function printInPieces(message) {
  for (const byte of Buffer.from(`${JSON.stringify(message)}\n`)) {
    writeSync(1, Buffer.from([byte]));
    await sleep(1);
  }
}

async function runTurn() {
  if (prompt.includes("IGNORE")) {
    for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => log({ signal }));
    setInterval(() => {}, 1000);
  }
  if (prompt.includes("ASK")) {
    if (prompt.includes("SLOW")) await sleep(200);
    const answers = prompt.includes("SANDBOX")
      ? [
          ask("r1", "Bash", { command: "git push", description: "Push", dangerouslyDisableSandbox: true }),
          ask("r2", "SandboxNetworkAccess", { host: "a.test" }),
        ]
      : prompt.includes("MCP")
      ? [ask("r1", "mcp__web__open", { url: "https://a.test", description: "key=123" })]
      : [ask("r1", "Bash", { command: "git push", description: "Push" })];
    if (prompt.includes("TWO")) answers.push(ask("r2", "Write", { file_path: "/a", content: "é" }));
    if (prompt.includes("WITHDRAW")) print({ type: "control_cancel_request", request_id: "r1" });
    else return result({ result: (await Promise.all(answers)).join(" ") });
  }
  if (prompt.includes("TOOLS")) {
    const call = (id, name, args) => callServer("pcc", { method: "tools/call", id, params: { name, arguments: args } });
    const { tools } = await callServer("pcc", { method: "tools/list", id: 1 });
    const answers = [await call(2, "add", { a: 1, b: 2 }), await call(3, "add", {}), await call(4, "nothing", {})];
    return result({ result: JSON.stringify({ tools, answers: answers.map(({ content, isError }) => [content[0].text, isError]) }) });
  }
  if (prompt.includes("GATE")) {
    const answers = [];
    for (const input of [{ command: "ls" }, { command: "git push" }, { command: "ls", dangerouslyDisableSandbox: true }]) answers.push(await beforeTool("Bash", input));
    return result({ result: answers.join(", ") });
  }
  if (prompt.includes("HANG")) return;
  if (prompt.includes("CRASH")) {
    writeSync(1, "Segmentation something\n");
    writeSync(2, "it broke\n");
    process.exit(3);
  }
  if (prompt.includes("QUOTE")) {
    assistant([{ type: "text", text: "No conversation found with session ID" }]);
    result({ is_error: true, result: "No conversation found with session ID" });
    process.exit(1);
  }
  if (prompt.includes("SERVER")) {
    // Leaves a program behind that holds the output open.
    spawn("sleep", ["3"], { stdio: ["ignore", "inherit", "inherit"], detached: true }).unref();
  }
  if (prompt.includes("SPLIT")) {
    await printInPieces({ type: "assistant", message: { content: [{ type: "text", text: "Ünï 🚀" }] } });
  }
  if (prompt.includes("EVENTS")) printEvents();
  if (prompt.includes("UNKNOWN")) {
    print({ type: "control_request", request_id: "u1", request: { subtype: "something_new" } });
    return;
  }
  if (prompt.includes("STAY")) setInterval(() => {}, 1000);
  result(prompt.includes("EMPTY") ? { result: "" } : {});
}

function printEvents() {
  const delta = (type, field, parent = null) =>
    print({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type, [field]: "x" } },
      parent_tool_use_id: parent,
    });
  delta("text_delta", "text");
  delta("text_delta", "text", "sub");
  delta("thinking_delta", "thinking");
  writeSync(1, "null\nnot json\n[1]\n");
  print({ type: "something_new" });
  assistant([{ type: "thinking", thinking: "secret" }, { type: "text", text: "Hello" }]);
  assistant([{ type: "text", text: "from a helper" }], "sub");
  assistant([{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls", run_in_background: true } }], "sub");
  const content = [{ type: "text", text: "y".repeat(3000) }];
  print({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content }] } });
  const windows = { five_hour: { utilization: 0.1 } };
  const limit = (info) => print({ type: "rate_limit_event", rate_limit_info: info });
  limit({ status: "allowed", resetsAt: 1798517400, rateLimitType: "five_hour", unifiedWindows: windows });
  limit({ status: "rejected", rateLimitType: "new_window", unifiedWindows: windows });
  limit({ status: "rejected", rateLimitType: "paid", overageStatus: "allowed", isUsingOverage: true });
}

if (process.env.FAKE_CLAUDE_CLOSED_STDIN) {
  process.stdin.destroy();
  setTimeout(() => process.exit(4), 200);
} else {
  createInterface({ input: process.stdin }).on("line", (line) => {
    const message = JSON.parse(line);
    log({ stdin: message });
    if (message.type === "user") {
      prompt = message.message.content;
      void runTurn();
    } else if (message.request?.subtype === "initialize") {
      if (process.env.FAKE_CLAUDE_NO_HOOKS) {
        print({ type: "control_response", response: { subtype: "error", request_id: message.request_id, error: "unknown field hooks" } });
        return;
      }
      const answer = () => print({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: {} } });
      const [server] = message.request.sdkMcpServers ?? [];
      if (!server) answer();
      else void callServer(server, { method: "initialize", id: 0, params: { protocolVersion: "x" } }).then(answer);
    } else if (message.type === "control_request") {
      interrupt(message.request_id);
    } else if (message.response.subtype === "error") {
      result({ result: message.response.error });
    } else {
      const answer = waiting.get(message.response.request_id);
      waiting.delete(message.response.request_id);
      answer?.(message.response.response);
    }
  });
}
