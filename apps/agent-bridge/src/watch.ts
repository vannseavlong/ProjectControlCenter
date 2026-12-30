import { readFileSync, realpathSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { clearLine, createInterface, cursorTo } from "node:readline";
import { fileURLToPath } from "node:url";
import type {
  Approval,
  Decision,
  Run,
  RunEventRecord,
  RuntimeMethod,
  RuntimeMethods,
  RuntimePush,
  RuntimeRequest,
  RuntimeResponse,
  RuntimeStatus,
} from "@pcc/protocol";
import { config } from "./config";
import { localApiPath, readLines } from "./local-api";

const HELP = "Commands: allow <n>, deny <n>, stop <n>, list, quit";
const SHORT = 200;

const ESC = "\u001b";
const ANSI = new RegExp(`${ESC}(?:\\[[0-?]*[ -/]*[@-~]|\\][^${ESC}\u0007\n]*(?:\u0007|${ESC}\\\\))`, "g");
/** Control and invisible characters, such as those that change the writing direction. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;

/** Everything that draws nothing or looks like a normal space. The same as in the portal, see `untrusted-text.ts`. */
const UNSEEN = /(?![ \n\t])[\p{Cc}\p{Cf}\p{Cs}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu;

/** Agent output as harmless text. Only newlines and tabs stay. */
export function plainText(value: string): string {
  return value.replace(ANSI, "").replace(HIDDEN, (char) => (char === "\n" || char === "\t" ? char : ""));
}

/** Like `plainText`, but shows what it takes out: the owner decides on exactly this text. */
export function exactText(value: string): string {
  return value.replace(UNSEEN, (char) => `\\u{${char.codePointAt(0)?.toString(16)}}`);
}

const oneLine = (value: string) => plainText(value).replace(/\s+/g, " ").trim();

function short(value: string): string {
  const chars = [...oneLine(value)];
  return chars.length > SHORT ? `${chars.slice(0, SHORT).join("")}...` : chars.join("");
}

/**
 * Puts a prefix before every line. Wraps long lines itself: the terminal would continue them without
 * the prefix, where an agent could write something that looks like an approval.
 */
export function prefixed(value: string, prefix: string, width: number, wrapPrefix = prefix): string[] {
  const room = Math.max(10, width - Math.max(prefix.length, wrapPrefix.length));
  return value.split("\n").flatMap((line) => {
    const pieces: string[] = [];
    let piece = "";
    let used = 0;
    for (const char of line) {
      const size = char === "\t" ? 8 : (char.codePointAt(0) ?? 0) >= 0x1100 ? 2 : 1;
      if (used + size > room) {
        pieces.push(piece);
        piece = "";
        used = 0;
      }
      piece += char;
      used += size;
    }
    pieces.push(piece);
    return pieces.map((text, index) => (index === 0 ? prefix : wrapPrefix) + text);
  });
}

export type Action =
  | { type: "list" | "quit" }
  | { type: "answer"; approval_id: string; decision: Decision }
  | { type: "stop"; run_id: string }
  | { type: "say"; text: string };

/** What the terminal shows, and which number means what. A number is never used twice. */
export function createView(width: () => number) {
  const numbers = new Map<string, number>();
  const runs = new Map<string, Run>();
  const approvals = new Map<string, Approval>();

  function numberOf(id: string): number {
    const number = numbers.get(id) ?? numbers.size + 1;
    numbers.set(id, number);
    return number;
  }

  function find<T extends { id: string }>(items: Map<string, T>, number: number): T | undefined {
    return [...items.values()].find((item) => numbers.get(item.id) === number);
  }

  const nameOf = (runId: string, fallback: string) => {
    const name = [...oneLine(runs.get(runId)?.agent_name ?? fallback)].slice(0, 30).join("");
    return name || "agent";
  };
  const agentLines = (runId: string, text: string) =>
    prefixed(plainText(text), `[${nameOf(runId, "agent")}] `, width());

  function runLines(run: Run): string[] {
    const number = numberOf(run.id);
    if (run.ended_at === null) return agentLines(run.id, `run ${number} ${run.status}: ${short(run.instruction)}`);
    // The answer of a run that is done has been shown as text.
    const reason = run.status !== "done" && run.result ? `: ${run.result}` : "";
    return agentLines(run.id, `run ${number} ${run.status}${reason}`);
  }

  function approvalLines(approval: Approval): string[] {
    const number = numberOf(approval.id);
    const tool = exactText(approval.tool).replace(/\s+/g, " ");
    return [
      "",
      ...prefixed(`APPROVAL ${number}: ${nameOf(approval.run_id, approval.agent_id)} wants to use ${tool}`, "=== ", width()),
      ...prefixed(exactText(approval.detail), "  | ", width(), "  . "),
      `=== Type "allow ${number}" or "deny ${number}"`,
      "",
    ];
  }

  function changedRun(run: Run): string[] {
    const known = runs.get(run.id);
    runs.set(run.id, run);
    const lines = known?.status === run.status ? [] : runLines(run);
    if (run.ended_at !== null) runs.delete(run.id);
    return lines;
  }

  function changedApproval(approval: Approval): string[] {
    if (approval.status === "pending") {
      if (approvals.has(approval.id)) return [];
      approvals.set(approval.id, approval);
      return approvalLines(approval);
    }
    if (!approvals.delete(approval.id)) return [];
    return [`=== APPROVAL ${numberOf(approval.id)}: ${approval.status}`];
  }

  return {
    /** Replaces everything known. Shows every open approval in full. */
    status(status: RuntimeStatus): string[] {
      runs.clear();
      approvals.clear();
      for (const run of status.active) runs.set(run.id, run);
      for (const approval of status.approvals) approvals.set(approval.id, approval);
      return [
        `${oneLine(status.device_name)}: ${status.active.length} active, at most ${status.max_parallel} at once`,
        ...status.active.flatMap(runLines),
        ...status.approvals.flatMap(approvalLines),
      ];
    },

    event({ run_id, event }: RunEventRecord): string[] {
      switch (event.type) {
        case "run_changed":
          return changedRun(event.run);
        case "approval_changed":
          return changedApproval(event.approval);
        case "text_delta":
          return []; // The whole text follows.
        case "text":
          return agentLines(run_id, event.text);
        case "tool_use":
          return agentLines(run_id, `uses ${short(event.tool)}: ${short(event.detail)}`);
        case "tool_result":
          return agentLines(run_id, `${event.is_error ? "tool failed" : "tool result"}: ${short(event.preview)}`);
        case "limit": {
          const used = event.used === null ? "use unknown" : `${Math.round(event.used * 100)}% used`;
          const window = event.window === null ? "" : ` (${event.window})`;
          const reset = event.resets_at === null ? "" : `, resets at ${event.resets_at}`;
          return agentLines(run_id, `usage limit${window}: ${event.blocked ? "reached, " : ""}${used}${reset}`);
        }
      }
    },

    command(line: string): Action {
      const words = line.trim().toLowerCase();
      if (words === "list" || words === "quit") return { type: words };
      const match = /^(allow|deny|stop) (\d+)$/.exec(words.replace(/\s+/g, " "));
      if (!match) return { type: "say", text: HELP };
      const [, verb, digits] = match;
      const number = Number(digits);
      if (verb === "stop") {
        const run = find(runs, number);
        return run ? { type: "stop", run_id: run.id } : { type: "say", text: `${number} is not an active run` };
      }
      // Only approvals that were shown have a number, so nothing can be allowed unseen.
      const approval = find(approvals, number);
      if (!approval) return { type: "say", text: `${number} is not an open approval` };
      return { type: "answer", approval_id: approval.id, decision: verb === "allow" ? "allow" : "deny" };
    },
  };
}

/** Null when this computer never ran a bridge. */
function socketPath(): string | null {
  if (process.platform !== "win32") return localApiPath(config.stateDir, "");
  try {
    return localApiPath(config.stateDir, readFileSync(join(config.stateDir, "device-id"), "utf8").trim());
  } catch {
    return null;
  }
}

const NO_BRIDGE = "No bridge is running on this computer. Start it with: pnpm --filter @pcc/agent-bridge start";

function main(): void {
  const path = socketPath();
  if (path === null) {
    console.error(NO_BRIDGE);
    process.exitCode = 1;
    return;
  }
  const { stdin, stdout } = process;
  const view = createView(() => (stdout.isTTY ? stdout.columns || 80 : Infinity));
  const socket = connect(path);
  const waiting = new Map<number, (response: RuntimeResponse) => void>();
  let lastId = 0;
  let connected = false;
  let quitting = false;

  const input = createInterface({ input: stdin, output: stdout, prompt: "> " });

  function print(lines: string[]): void {
    if (lines.length === 0) return;
    if (stdout.isTTY) {
      cursorTo(stdout, 0);
      clearLine(stdout, 0);
    }
    stdout.write(`${lines.join("\n")}\n`);
    if (stdout.isTTY && !quitting) input.prompt(true); // Keeps what is being typed.
  }

  function ask<M extends RuntimeMethod>(
    method: M,
    params: RuntimeMethods[M]["params"],
    onResult: (result: RuntimeMethods[M]["result"]) => void,
  ): void {
    const request: RuntimeRequest<M> = { id: ++lastId, method, params };
    waiting.set(request.id, (response) => {
      if ("error" in response) print([`Error: ${plainText(response.error)}`]);
      else onResult((response as { id: number; result: RuntimeMethods[M]["result"] }).result);
    });
    socket.write(`${JSON.stringify(request)}\n`);
  }

  const list = () => ask("status", {}, (status) => print(view.status(status)));

  function quit(): void {
    quitting = true;
    input.close();
    socket.end();
  }

  socket.on("connect", () => {
    connected = true;
    print([HELP]);
    // First, so nothing is missed between the two.
    ask("subscribe", {}, () => {});
    list();
  });
  readLines(socket, Infinity, (line) => {
    const message = JSON.parse(line) as RuntimePush | RuntimeResponse;
    if ("goal" in message || "accounts" in message) return; // These are for the desktop app.
    if ("event" in message) {
      print(view.event(message.event));
      return;
    }
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  socket.on("error", (err: NodeJS.ErrnoException) => {
    if (connected) return; // "close" tells it.
    quitting = true;
    input.close();
    console.error(err.code === "ENOENT" || err.code === "ECONNREFUSED" ? NO_BRIDGE : `Can't connect: ${err.message}`);
    process.exitCode = 1;
  });
  socket.on("close", () => {
    if (quitting) return;
    quitting = true;
    print(["The connection to the bridge ended."]);
    input.close();
    process.exitCode = 1;
  });

  input.on("line", (line) => {
    if (line.trim() === "") {
      input.prompt();
      return;
    }
    const action = view.command(line);
    switch (action.type) {
      case "quit":
        return quit();
      case "list":
        return list();
      case "say":
        return print([action.text]);
      case "stop":
        return ask("runs.stop", { run_id: action.run_id }, (stopped) =>
          print([stopped ? "Stopping." : "That run is already over."]),
        );
      case "answer":
        return ask("approvals.answer", { approval_id: action.approval_id, decision: action.decision }, (accepted) =>
          print([accepted ? "Answer sent." : "That was already answered, or the run is over."]),
        );
    }
  });
  input.on("close", () => {
    if (!quitting) quit(); // Ctrl+C or Ctrl+D.
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
