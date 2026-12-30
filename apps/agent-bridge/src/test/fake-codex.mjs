#!/usr/bin/env node
// Stands in for `codex app-server`. Messages as recorded from the real 0.180.0. Words in the prompt choose what it does.
import { Buffer } from "node:buffer";
import { appendFileSync, writeSync } from "node:fs";
import process from "node:process";
import { createInterface } from "node:readline";
import { setImmediate } from "node:timers";

const args = process.argv.slice(2);
const log = (entry) => appendFileSync(process.env.FAKE_CODEX_LOG, `${JSON.stringify(entry)}\n`);
const { CODEX_HOME: home, OPENAI_API_KEY: key, ADMIN_OAUTH_REFRESH_TOKEN: sheetToken, ANTHROPIC_API_KEY: otherKey } = process.env;
log({ args, home, key, otherKey, sheetToken });
if (args[0] === "--version") {
  writeSync(1, `codex-cli ${process.env.FAKE_CODEX_VERSION ?? "0.180.0"}\n`);
  process.exit(0);
}
if (args[0] === "login") {
  if (process.env.FAKE_CODEX_SIGNED_OUT) writeSync(2, "Not logged in\n");
  else writeSync(1, "Logged in using ChatGPT\n");
  process.exit(process.env.FAKE_CODEX_SIGNED_OUT ? 1 : 0);
}
if (args[0] !== "app-server") process.exit(0);

const print = (message) => writeSync(1, Buffer.from(`${JSON.stringify(message)}\n`));
const waiting = new Map();
let asked = 0;
let threadId = "t1";
const ask = (method, params) =>
  new Promise((resolve) => {
    waiting.set(asked, resolve);
    print({ method, id: asked++, params: { threadId, turnId: "u1", ...params } });
  });
const tell = (method, params) => print({ method, params: { threadId, turnId: "u1", ...params } });
const item = (value, over) => tell(over ? "item/completed" : "item/started", { item: value });
const say = (text) => {
  tell("item/agentMessage/delta", { itemId: "m", delta: text });
  item({ type: "agentMessage", id: "m", text }, true);
};
let interrupted = false;
let late = false;
const full = { usedPercent: 100, windowDurationMins: 300, resetsAt: 1_999_999_999 };
const end = (status = "completed", error = null) =>
  (interrupted && status !== "interrupted") || tell("turn/completed", { turn: { id: "u1", items: [], status, error } });
const usage = (total, last) =>
  tell("thread/tokenUsage/updated", { tokenUsage: { total: { totalTokens: total }, last: { totalTokens: last, inputTokens: last - 7, outputTokens: 7 } } });
const limits = (primary) => tell("account/rateLimits/updated", { rateLimits: { limitId: "codex", primary, secondary: null } });
const command = "/bin/zsh -lc 'git push'";

async function turn(prompt, cwd) {
  if (prompt.includes("hang")) return;
  if (prompt.includes("limit")) {
    late = prompt.includes("late");
    if (!late) limits(full);
    const error = { message: "You've hit your usage limit.", codexErrorInfo: "usageLimitExceeded" };
    tell("error", { error, willRetry: false });
    return end("failed", error);
  }
  if (prompt.includes("crash")) {
    writeSync(2, "it broke\n");
    process.exit(3);
  }
  if (prompt.includes("command")) {
    const run = { type: "commandExecution", id: "c1", command, cwd, status: "inProgress" };
    item(run);
    const elsewhere = prompt.includes("elsewhere");
    const { decision } = await ask("item/commandExecution/requestApproval", { kind: "command", itemId: "c1", command, cwd: elsewhere ? "/" : cwd, reason: "trust me" });
    item({ ...run, status: decision === "accept" ? "completed" : "declined", exitCode: decision === "accept" ? 0 : null, aggregatedOutput: "pushed" }, true);
  }
  if (prompt.includes("edit")) {
    if (!prompt.includes("blind")) item({ type: "fileChange", id: "e1", changes: [{ path: "/etc/hosts", kind: { type: "update", move_path: null }, diff: "+x" }], status: "inProgress" });
    say(`edit: ${(await ask("item/fileChange/requestApproval", { itemId: "e1", reason: null, grantRoot: null })).decision}`);
  }
  if (prompt.includes("tool")) {
    const { contentItems, success } = await ask("item/tool/call", { callId: "x", tool: "propose_tasks", arguments: { a: 1 } });
    say(`${success}: ${contentItems[0].text}`);
  }
  if (prompt.includes("helper")) print({ method: "item/completed", params: { threadId: "other", item: { type: "agentMessage", id: "h", text: "from a helper" } } });
  print({ method: "thread/tokenUsage/updated", params: { threadId, turnId: "before", tokenUsage: { total: { totalTokens: 9 }, last: { totalTokens: 9, inputTokens: 5, outputTokens: 4 } } } });
  usage(100, 100);
  usage(100, 100); // Repeats itself sometimes.
  usage(150, 50);
  limits({ usedPercent: 42, windowDurationMins: 10_080, resetsAt: 1_999_999_999 });
  if (prompt.includes("hello")) say("All good.");
  end();
}

let cwd = "";
const answers = {
  initialize: () => ({}),
  "account/read": () => ({ account: process.env.FAKE_CODEX_SIGNED_OUT ? null : { type: "chatgpt" }, requiresOpenaiAuth: true }),
  "account/rateLimits/read": () => ({ rateLimits: { limitId: "codex", primary: late ? full : null, secondary: null } }),
  "thread/start": thread,
  "thread/resume": thread,
  "turn/start": ({ input }) => {
    setImmediate(() => void turn(input[0].text, cwd));
    return { turn: { id: "u1" } };
  },
  "turn/interrupt": () => {
    interrupted = true;
    setImmediate(() => end("interrupted"));
    return {};
  },
};
function thread(params) {
  if (params.threadId === "gone") throw new Error("no rollout found for thread id gone");
  cwd = params.cwd;
  threadId = params.threadId ?? "t1";
  const approvalsReviewer = process.env.FAKE_CODEX_REVIEWER ?? params.approvalsReviewer;
  const sandbox = { type: args.at(-1).includes(":read-only") ? "readOnly" : "workspaceWrite", networkAccess: Boolean(process.env.FAKE_CODEX_NETWORK) };
  return { sandbox, thread: { id: threadId }, approvalPolicy: params.approvalPolicy, approvalsReviewer, activePermissionProfile: params.permissions ? { id: params.permissions } : null };
}

createInterface({ input: process.stdin })
  .on("line", (line) => {
    const message = JSON.parse(line);
    log({ stdin: message });
    if (!message.method) return waiting.get(message.id)?.(message.result);
    if (message.id === undefined) return;
    try {
      print({ id: message.id, result: answers[message.method](message.params) });
    } catch (err) {
      print({ id: message.id, error: { code: -32600, message: err.message } });
    }
  })
  .on("close", () => process.exit(0));
