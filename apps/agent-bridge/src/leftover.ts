import { execFileSync } from "node:child_process";
import type { LocalDb } from "@pcc/local-db";
import { logger } from "./logger";
import { INTERRUPTED } from "./queue";

/**
 * Start time as `ps` prints it. A pid alone may belong to another program by now. Always in one language
 * and time zone: a terminal and launchd differ in both, and then the same process would not be recognised.
 */
function startTime(pid: number): string | null {
  if (process.platform === "win32") return null;
  try {
    const printed = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
    });
    return printed.trim() || null;
  } catch {
    return null; // No such process.
  }
}

export function rememberProcess(db: LocalDb, runId: string, pid: number): void {
  const started = startTime(pid);
  if (started) db.saveProcess({ run_id: runId, pid, started });
}

export async function stopProcess(pid: number, started: string): Promise<void> {
  const alive = () => startTime(pid) === started;
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    if (!alive()) return;
    logger.warn("stopping an agent left over from the last run", { pid, signal });
    try {
      process.kill(-pid, signal);
    } catch {
      // Ended in the meantime.
    }
    for (let i = 0; i < 25 && alive(); i += 1) await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (alive()) throw new Error(`could not stop the agent process ${pid} left over from the last run`);
}

/**
 * Cleans up after a bridge that was killed. Agents that outlived it are ended, because nothing
 * watches them and a new message would start a second one in the same folder. Their runs are
 * reported, not repeated. The conversation is kept.
 */
export async function recover(db: LocalDb): Promise<void> {
  const processes = db.listProcesses();
  await Promise.all(processes.map(({ pid, started }) => stopProcess(pid, started)));
  for (const { run_id } of processes) db.deleteProcess(run_id);
  for (const run of db.listRuns({ status: ["running", "waiting"], limit: 1_000 })) {
    db.endRun(
      run.id,
      { status: "interrupted", result: INTERRUPTED },
      run.command_id ? { command_id: run.command_id, status: "failed", result: INTERRUPTED } : undefined,
    );
    logger.warn("run was interrupted by the last shutdown", { agent_id: run.agent_id, run_id: run.id });
  }
}
