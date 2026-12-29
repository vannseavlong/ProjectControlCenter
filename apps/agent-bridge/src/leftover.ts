import { execFileSync } from "node:child_process";
import { logger } from "./logger";
import { stateFile } from "./state-file";

interface Run {
  pid: number;
  /** Start time as `ps` prints it. A pid alone may belong to another program by now. */
  started: string;
}

const file = stateFile<Run | null>("running.json", null);

function startTime(pid: number): string | null {
  if (process.platform === "win32") return null;
  try {
    return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" }).trim() || null;
  } catch {
    return null; // No such process.
  }
}

export function rememberRun(pid: number): void {
  const started = startTime(pid);
  if (started) file.write({ pid, started });
}

export const forgetRun = (): void => file.write(null);

/**
 * Ends an agent that outlived a killed bridge. Nothing watches it any more, and a new message would
 * start a second one in the same folder.
 */
export async function stopLeftoverRun(): Promise<void> {
  const run = file.read();
  if (!run) return;
  const alive = () => startTime(run.pid) === run.started;
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    if (!alive()) break;
    logger.warn("stopping an agent left over from the last run", { pid: run.pid, signal });
    try {
      process.kill(-run.pid, signal);
    } catch {
      // Ended in the meantime.
    }
    for (let i = 0; i < 25 && alive(); i += 1) await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (alive()) throw new Error(`could not stop the agent process ${run.pid} left over from the last run`);
  forgetRun();
}
