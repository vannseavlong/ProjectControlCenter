import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { config } from "./config";
import { forgetRun, rememberRun } from "./leftover";
import { logger } from "./logger";

export interface ClaudeRunResult {
  success: boolean;
  text: string;
  timedOut: boolean;
  exitCode: number | null;
  /** Actions Claude wanted to take but may not without approval, such as "Bash: git push". */
  blocked: string[];
  /** `total_cost_usd` from the CLI's JSON result. For a resumed session it covers the whole session. */
  totalCostUsd: number | undefined;
}

export interface ClaudeRunOptions {
  cwd: string;
  prompt: string;
  resumeSessionId?: string;
  fullAccess: boolean;
  /** Called before each launch, so the session is known even if the run never finishes. */
  onSession: (sessionId: string) => void;
}

interface ClaudePrintResult {
  result?: unknown;
  is_error?: unknown;
  total_cost_usd?: unknown;
  permission_denials?: unknown;
}

let running: ChildProcess | null = null;

/** Older versions lack the flag that blocks instead of asking. Without it no agent may start. */
export async function verifyClaudeCli(): Promise<void> {
  const { stdout } = await promisify(execFile)(config.claudeBin, ["--help"], { maxBuffer: 10 * 1024 * 1024 });
  if (!stdout.includes("--permission-prompts")) {
    throw new Error("this Claude Code version is too old, run `claude update`");
  }
}

/**
 * Runs one `claude -p` turn. Checked against the real CLI, 2.1.358:
 * - `--session-id` sets the id of a new session, `--resume` keeps the id of an old one.
 * - `--permission-prompts none` blocks what would need approval and lists it in `permission_denials`.
 * - SIGINT ends the turn and still leaves a session that can be resumed.
 * - `--resume` with an unknown id exits non-zero with "No conversation found" and no JSON.
 */
export async function runClaudeCommand(options: ClaudeRunOptions): Promise<ClaudeRunResult> {
  const { resumeSessionId, onSession } = options;
  if (resumeSessionId) {
    const { sessionMissing, ...result } = await spawnClaude(options, ["--resume", resumeSessionId]);
    if (!sessionMissing) return result;
    logger.warn("stored session no longer exists, starting a new one", { stale_session_id: resumeSessionId });
  }

  const sessionId = randomUUID();
  onSession(sessionId);
  const { sessionMissing: _unused, ...result } = await spawnClaude(options, ["--session-id", sessionId]);
  void _unused;
  return result;
}

/** For a forced exit: the run is in its own process group and would otherwise go on unsupervised. */
export function killRunning(): void {
  if (running) signalGroup(running, "SIGKILL");
}

/** A sleeping Mac freezes the run until its time limit. This stops idle sleep, not closing the lid. */
function keepAwake(child: ChildProcess): void {
  if (process.platform !== "darwin" || child.pid === undefined) return;
  // -w ends it together with the run.
  const caffeinate = spawn("/usr/bin/caffeinate", ["-i", "-w", String(child.pid)], { stdio: "ignore" });
  caffeinate.on("error", (err) => logger.warn("could not keep the computer awake", { error: err.message }));
}

function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    if (process.platform === "win32") child.kill(signal);
    else process.kill(-child.pid, signal);
  } catch {
    // Already gone.
  }
}

function spawnClaude(
  { cwd, prompt, fullAccess }: ClaudeRunOptions,
  sessionArgs: string[],
): Promise<ClaudeRunResult & { sessionMissing: boolean }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const permissionArgs = fullAccess
      ? ["--permission-mode", "bypassPermissions"]
      : ["--permission-mode", "acceptEdits", "--permission-prompts", "none"];

    const child = spawn(
      config.claudeBin,
      ["-p", prompt, "--output-format", "json", ...permissionArgs, ...sessionArgs],
      // Own process group, so Ctrl-C in the bridge's terminal doesn't also cut off the agent.
      { cwd, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" },
    );
    running = child;
    if (child.pid !== undefined) rememberRun(child.pid);
    keepAwake(child);

    // SIGINT first: it ends the turn properly. The others are for a process that doesn't react.
    const timers = (["SIGINT", "SIGTERM", "SIGKILL"] as const).map((signal, step) =>
      setTimeout(() => {
        timedOut = true;
        if (signal === "SIGKILL") signalGroup(child, signal);
        else child.kill(signal);
      }, config.commandTimeoutMs + step * config.killGraceMs),
    );

    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));

    let settled = false;
    let outputTimer: NodeJS.Timeout | undefined;
    const settle = (result: ReturnType<typeof parseOutput>, exitCode: number | null, sessionMissing = false) => {
      if (settled) return;
      settled = true;
      timers.forEach(clearTimeout);
      clearTimeout(outputTimer);
      child.stdout.destroy();
      child.stderr.destroy();
      running = null;
      forgetRun();
      resolve({ ...result, timedOut, exitCode, sessionMissing });
    };

    child.on("error", (err) => {
      const text = `Failed to launch "${config.claudeBin}" in ${cwd}: ${err.message}`;
      settle({ success: false, text, blocked: [], totalCostUsd: undefined }, null);
    });

    const finish = (exitCode: number | null) => {
      const parsed = parseOutput(stdout, stderr, exitCode);
      if (timedOut) {
        const minutes = Math.round(config.commandTimeoutMs / 60_000);
        const text = `Stopped after the ${minutes}-minute limit, so this may be partly done. The conversation is kept: send "continue" to go on.`;
        settle({ ...parsed, success: false, text }, exitCode);
        return;
      }
      const sessionMissing =
        // Nothing on stdout: an answer that happens to contain the words must not start a second run.
        sessionArgs[0] === "--resume" && exitCode !== 0 && !stdout.trim() && /no conversation found/i.test(stderr);
      settle(parsed, exitCode, sessionMissing);
    };

    // "close" waits for everyone who holds the output, such as a server the agent started. The run is
    // over at "exit": the time limit stops there, and the output gets a moment to arrive.
    child.on("exit", (exitCode) => {
      timers.forEach(clearTimeout);
      outputTimer = setTimeout(() => finish(exitCode), config.outputGraceMs);
    });
    child.on("close", finish);
  });
}

function parseOutput(
  stdout: string,
  stderr: string,
  exitCode: number | null,
): Pick<ClaudeRunResult, "success" | "text" | "blocked" | "totalCostUsd"> {
  const trimmed = stdout.trim();
  try {
    const parsed = JSON.parse(trimmed) as ClaudePrintResult;
    if (typeof parsed.result === "string") {
      return {
        success: exitCode === 0 && parsed.is_error !== true,
        text: parsed.result,
        blocked: describeDenials(parsed.permission_denials),
        totalCostUsd: typeof parsed.total_cost_usd === "number" ? parsed.total_cost_usd : undefined,
      };
    }
  } catch {
    // Not JSON: show the raw output below.
  }

  const combined = [trimmed, stderr.trim()].filter(Boolean).join("\n--- stderr ---\n");
  return {
    success: false,
    text: combined || `claude exited with code ${exitCode} and produced no output`,
    blocked: [],
    totalCostUsd: undefined,
  };
}

function describeDenials(denials: unknown): string[] {
  if (!Array.isArray(denials)) return [];
  const lines = denials.map((denial: { tool_name?: unknown; tool_input?: Record<string, unknown> }) => {
    const input = denial.tool_input ?? {};
    const detail = input.command ?? input.file_path ?? input.url ?? JSON.stringify(input);
    return `${String(denial.tool_name)}: ${String(detail).slice(0, 300)}`;
  });
  return [...new Set(lines)];
}
