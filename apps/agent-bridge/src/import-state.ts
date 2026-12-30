import { existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import type { LocalDb } from "@pcc/local-db";
import { config } from "./config";
import { stopProcess } from "./leftover";

/** Reads one of the JSON files the bridge used before it had a database, then sets it aside. */
async function takeOver<T>(name: string, use: (value: T) => void | Promise<void>): Promise<void> {
  const path = join(config.stateDir, name);
  if (!existsSync(path)) return;
  await use(JSON.parse(readFileSync(path, "utf8")) as T);
  renameSync(path, `${path}.imported`); // Last, so a failed import is tried again.
}

/** Moves the state of the bridge from before 2026-12-29 into the database. Runs once. */
export async function importStateFiles(db: LocalDb): Promise<void> {
  await takeOver<Record<string, string>>("sessions.json", (sessions) => {
    for (const [agentId, sessionId] of Object.entries(sessions)) {
      if (!db.getSession(agentId)) db.saveSession(agentId, sessionId);
    }
  });
  await takeOver<Record<string, { status: "pending" | "done" | "failed"; result?: string }>>("outbox.json", (outcomes) => {
    for (const [command_id, { status, result }] of Object.entries(outcomes)) {
      db.saveOutcome({ command_id, status, result: result ?? null });
    }
  });
  await takeOver<{ pid: number; started: string } | null>("running.json", async (run) => {
    if (run) await stopProcess(run.pid, run.started);
  });
}
