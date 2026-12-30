import { execFile, spawn, type ChildProcess } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { promisify } from "node:util";
import { config } from "./config";
import { logger } from "./logger";
import type { TurnResult } from "./provider";

/* What the providers have in common: one process per turn that talks in JSON lines. */

export type Json = Record<string, unknown>;
export type EndReason = "stopped" | "timeout";

export const NO_USAGE: TurnResult["usage"] = { input_tokens: null, output_tokens: null, cost_usd: null };

/** Counts working time only. */
export class WorkClock {
  private timer: NodeJS.Timeout | undefined;
  private startedAt = 0;

  constructor(
    private leftMs: number,
    private readonly onEnd: () => void,
  ) {
    this.start();
  }

  start(): void {
    if (this.timer) return;
    this.startedAt = performance.now();
    this.timer = setTimeout(this.onEnd, Math.max(0, this.leftMs));
  }

  pause(): void {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.leftMs -= performance.now() - this.startedAt;
  }
}

/** Turns chunks into lines. A chunk can end inside a line or a character. `null` is the end. */
export function lineReader(onLine: (line: string) => void): (chunk: Buffer | null) => void {
  const decoder = new StringDecoder("utf8");
  let rest = "";
  return (chunk) => {
    const lines = (rest + (chunk ? decoder.write(chunk) : decoder.end())).split("\n");
    rest = chunk ? lines.pop()! : "";
    lines.forEach(onLine);
  };
}

export function isoTime(epochSeconds: unknown): string | null {
  if (typeof epochSeconds !== "number") return null;
  const date = new Date(epochSeconds * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function stoppedText(reason: EndReason, timeoutMs: number): string {
  const why = reason === "timeout" ? `after the ${Math.max(1, Math.round(timeoutMs / 60_000))}-minute limit` : "by you";
  return `Stopped ${why}, so this may be partly done. The conversation is kept: send "continue" to go on.`;
}

export const failure = (text: string): TurnResult => ({ outcome: "failed", text, denied: [], exitCode: null, usage: NO_USAGE });

export function record(value: unknown): Json {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};
}

/** An error in a callback must not cost the turn. */
export function safely(name: string, callback: () => void): boolean {
  try {
    callback();
    return true;
  } catch (err) {
    logger.error("turn callback failed", { callback: name, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/** A sleeping Mac freezes the run until its time limit. This stops idle sleep, not closing the lid. */
export function keepAwake(pid: number): void {
  if (process.platform !== "darwin") return;
  // -w ends it together with the run.
  const caffeinate = spawn("/usr/bin/caffeinate", ["-i", "-w", String(pid)], { stdio: "ignore" });
  caffeinate.on("error", (err) => logger.warn("could not keep the computer awake", { error: err.message }));
}

export function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    if (process.platform === "win32") child.kill(signal);
    else process.kill(-child.pid, signal);
  } catch {
    // Already gone.
  }
}

/** SIGINT first: it ends the turn properly. The others are for a process that doesn't react. Returns the way to call it off. */
export function escalate(child: ChildProcess): () => void {
  const timers = (["SIGINT", "SIGTERM", "SIGKILL"] as const).map((signal, step) =>
    setTimeout(
      () => {
        if (signal === "SIGKILL") signalGroup(child, signal);
        else child.kill(signal);
      },
      (step + 1) * config.killGraceMs,
    ),
  );
  return () => timers.forEach(clearTimeout);
}

const VENDOR_TIMEOUT_MS = 20_000;

/** One short command of a vendor's program. Rejects when it fails. */
export async function runVendor(bin: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await promisify(execFile)(bin, args, { env, timeout: VENDOR_TIMEOUT_MS });
  return stdout;
}

export const shellQuote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;
