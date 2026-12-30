import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AgentEvent, Approval, ApprovalStatus, Goal, Run, Worktree } from "@pcc/protocol";
import Database from "better-sqlite3";
import { backUp } from "./backup";
import { LATEST, migrate } from "./migrations";
import type { LocalDb, Outcome, ProcessRecord } from "./types";

const RUN =
  "id, agent_id, agent_name, command_id, goal_id, task_id, instruction, cwd, session_id, status, result, started_at, ended_at";
const APPROVAL = "id, run_id, agent_id, tool, detail, status, created_at, answered_at";

const now = () => new Date().toISOString();

/** An older program can't read the file after a migration, so a copy from before is kept. */
function keepOldVersion(db: Database.Database, path: string): void {
  const version = db.pragma("user_version", { simple: true }) as number;
  if (version === 0 || version >= LATEST) return;
  const folder = join(dirname(path), "backups");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const copy = join(folder, `before-version-${LATEST}.db`);
  rmSync(copy, { force: true }); // From an update that did not finish.
  closeSync(openSync(copy, "wx", 0o600));
  db.prepare("VACUUM INTO ?").run(copy);
}

function openFile(path: string): Database.Database {
  closeSync(openSync(path, "a", 0o600));
  // SQLite gives new -wal and -shm files the mode of the database. Old ones may have another mode.
  for (const file of [path, `${path}-wal`, `${path}-shm`]) if (existsSync(file)) chmodSync(file, 0o600);
  const db = new Database(path, { timeout: 5_000 });
  try {
    keepOldVersion(db, path);
    migrate(db);
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = FULL"); // An agent's answer may exist only here.
    db.pragma("foreign_keys = ON");
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

export function openLocalDb(path: string): LocalDb {
  const db = openFile(path);

  const selectRun = db.prepare<[string], Run>(`SELECT ${RUN} FROM runs WHERE id = ?`);
  const selectRunOfCommand = db.prepare<[string], Run>(
    `SELECT ${RUN} FROM runs WHERE command_id = ? ORDER BY n DESC LIMIT 1`,
  );
  const selectApproval = db.prepare<[string], Approval>(`SELECT ${APPROVAL} FROM approvals WHERE id = ?`);
  const insertRun = db.prepare<[Run]>(
    `INSERT INTO runs (${RUN}) VALUES (@id, @agent_id, @agent_name, @command_id, @goal_id, @task_id, @instruction, @cwd,
       @session_id, @status, @result, @started_at, @ended_at)`,
  );
  const updateSession = db.prepare<[string, string]>(
    "UPDATE runs SET session_id = ? WHERE id = ? AND ended_at IS NULL",
  );
  const updateStatus = db.prepare<[string, string]>("UPDATE runs SET status = ? WHERE id = ? AND ended_at IS NULL");
  const updateStart = db.prepare<[string, string, string]>(
    "UPDATE runs SET status = 'running', cwd = ?, started_at = ? WHERE id = ? AND status = 'queued'",
  );
  const updateEnd = db.prepare<[string, string, string, string]>(
    "UPDATE runs SET status = ?, result = ?, ended_at = ? WHERE id = ? AND ended_at IS NULL",
  );
  const selectPendingOfRun = db.prepare<[string], Approval>(
    `SELECT ${APPROVAL} FROM approvals WHERE status = 'pending' AND run_id = ? ORDER BY n`,
  );
  const selectPending = db.prepare<[], Approval>(
    `SELECT ${APPROVAL} FROM approvals WHERE status = 'pending' ORDER BY n`,
  );
  const insertApproval = db.prepare<[Approval]>(
    `INSERT INTO approvals (${APPROVAL})
     SELECT @id, @run_id, @agent_id, @tool, @detail, @status, @created_at, @answered_at
     WHERE EXISTS (SELECT 1 FROM runs WHERE id = @run_id AND ended_at IS NULL)`,
  );
  const updateApproval = db.prepare<[string, string, string]>(
    "UPDATE approvals SET status = ?, answered_at = ? WHERE id = ? AND status = 'pending'",
  );
  const insertEvent = db.prepare<[string, string, string]>("INSERT INTO events (run_id, at, event) VALUES (?, ?, ?)");
  const selectEvents = db.prepare<[string, number], { seq: number; run_id: string; at: string; event: string }>(
    "SELECT seq, run_id, at, event FROM events WHERE run_id = ? AND seq > ? ORDER BY seq",
  );
  const selectSession = db.prepare<[string], { session_id: string }>(
    "SELECT session_id FROM sessions WHERE agent_id = ?",
  );
  const upsertSession = db.prepare<[string, string]>(
    `INSERT INTO sessions (agent_id, session_id) VALUES (?, ?)
     ON CONFLICT (agent_id) DO UPDATE SET session_id = excluded.session_id`,
  );
  const upsertOutcome = db.prepare<[Outcome]>(
    `INSERT INTO outcomes (command_id, status, result) VALUES (@command_id, @status, @result)
     ON CONFLICT (command_id) DO UPDATE SET status = excluded.status, result = excluded.result`,
  );
  const selectOutcomes = db.prepare<[], Outcome>("SELECT command_id, status, result FROM outcomes ORDER BY n");
  const removeOutcome = db.prepare<[string]>("DELETE FROM outcomes WHERE command_id = ?");
  const upsertProcess = db.prepare<[ProcessRecord]>(
    `INSERT INTO processes (run_id, pid, started) VALUES (@run_id, @pid, @started)
     ON CONFLICT (run_id) DO UPDATE SET pid = excluded.pid, started = excluded.started`,
  );
  const selectProcesses = db.prepare<[], ProcessRecord>("SELECT run_id, pid, started FROM processes ORDER BY rowid");
  const removeProcess = db.prepare<[string]>("DELETE FROM processes WHERE run_id = ?");

  const selectWorktree = db.prepare<[string], Worktree>("SELECT * FROM worktrees WHERE agent_id = ?");
  const insertWorktree = db.prepare<[Worktree]>(
    `INSERT INTO worktrees (agent_id, source, path, cwd, git_dir, branch, base, created_at)
     VALUES (@agent_id, @source, @path, @cwd, @git_dir, @branch, @base, @created_at)`,
  );
  const removeWorktree = db.prepare<[string]>("DELETE FROM worktrees WHERE agent_id = ?");

  const selectGoal = db.prepare<[string], { goal: string }>("SELECT goal FROM goals WHERE id = ?");
  const selectGoals = db.prepare<[], { goal: string }>("SELECT goal FROM goals ORDER BY n DESC");
  const upsertGoal = db.prepare<[string, string]>(
    "INSERT INTO goals (id, goal) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET goal = excluded.goal",
  );

  function existingRun(id: string): Run {
    const run = selectRun.get(id);
    if (!run) throw new Error(`There is no run ${id}`);
    return run;
  }

  /** The run after a change that is only allowed while it is active. */
  function changedRun(id: string, changes: number): Run {
    const run = existingRun(id);
    if (changes === 0) throw new Error(`Run ${id} can't change any more, it is ${run.status}`);
    return run;
  }

  /** Null when it was not pending. */
  function closeApproval(id: string, status: Exclude<ApprovalStatus, "pending">, at = now()): Approval | null {
    if (updateApproval.run(status, at, id).changes === 0) return null;
    return selectApproval.get(id) ?? null;
  }

  const endRun = db.transaction((...[id, end, outcome]: Parameters<LocalDb["endRun"]>) => {
    const at = now();
    if (updateEnd.run(end.status, end.result, at, id).changes === 0) {
      existingRun(id); // An unknown id is a mistake, not a run that has ended.
      return null;
    }
    const cancelled = selectPendingOfRun.all(id).flatMap(({ id }) => closeApproval(id, "cancelled", at) ?? []);
    removeProcess.run(id);
    if (outcome) upsertOutcome.run(outcome);
    return { run: existingRun(id), cancelled };
  });

  let runningBackup: Promise<void> | null = null;

  return {
    createRun(input) {
      const run: Run = {
        id: randomUUID(),
        agent_id: input.agent_id,
        agent_name: input.agent_name,
        command_id: input.command_id,
        goal_id: input.goal_id ?? null,
        task_id: input.task_id ?? null,
        instruction: input.instruction,
        cwd: input.cwd,
        session_id: null,
        status: input.status ?? "running",
        result: null,
        started_at: now(),
        ended_at: null,
      };
      insertRun.run(run);
      return run;
    },
    findRunOfCommand: (commandId) => selectRunOfCommand.get(commandId) ?? null,
    getRun: (id) => selectRun.get(id) ?? null,
    listRuns({ limit = 50, agent_id, status } = {}) {
      // SQLite reads a negative limit as "no limit".
      if (!Number.isInteger(limit) || limit < 0) throw new RangeError(`Not a valid limit: ${limit}`);
      const where: string[] = [];
      const values: (string | number)[] = [];
      if (agent_id !== undefined) {
        where.push("agent_id = ?");
        values.push(agent_id);
      }
      if (status) {
        where.push(`status IN (${status.map(() => "?").join(", ")})`);
        values.push(...status);
      }
      const condition = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
      return db
        .prepare<(string | number)[], Run>(`SELECT ${RUN} FROM runs ${condition} ORDER BY n DESC LIMIT ?`)
        .all(...values, limit);
    },
    setRunSession: (id, sessionId) => changedRun(id, updateSession.run(sessionId, id).changes),
    startRun: (id, cwd) => changedRun(id, updateStart.run(cwd, now(), id).changes),
    setRunStatus: (id, status) => changedRun(id, updateStatus.run(status, id).changes),
    endRun: (id, end, outcome) => endRun(id, end, outcome),

    addEvent(runId, event) {
      if (event.type === "text_delta") return null;
      return Number(insertEvent.run(runId, now(), JSON.stringify(event)).lastInsertRowid);
    },
    listEvents: (runId, afterSeq = 0) =>
      selectEvents.all(runId, afterSeq).map((row) => ({ ...row, event: JSON.parse(row.event) as AgentEvent })),

    createApproval(input) {
      const approval: Approval = {
        id: randomUUID(),
        run_id: input.run_id,
        agent_id: input.agent_id,
        tool: input.tool,
        detail: input.detail,
        status: "pending",
        created_at: now(),
        answered_at: null,
      };
      if (insertApproval.run(approval).changes === 0) changedRun(input.run_id, 0);
      return approval;
    },
    answerApproval: (id, decision) => closeApproval(id, decision === "allow" ? "allowed" : "denied"),
    cancelApproval: (id) => closeApproval(id, "cancelled"),
    pendingApprovals: () => selectPending.all(),

    getSession: (agentId) => selectSession.get(agentId)?.session_id ?? null,
    saveSession: (agentId, sessionId) => void upsertSession.run(agentId, sessionId),

    getWorktree: (agentId) => selectWorktree.get(agentId) ?? null,
    createWorktree: (worktree) => void insertWorktree.run(worktree),
    deleteWorktree: (agentId) => void removeWorktree.run(agentId),

    getGoal(id) {
      const row = selectGoal.get(id);
      return row ? (JSON.parse(row.goal) as Goal) : null;
    },
    saveGoal: (goal) => void upsertGoal.run(goal.id, JSON.stringify(goal)),
    listGoals: () => selectGoals.all().map(({ goal }) => JSON.parse(goal) as Goal),

    saveOutcome: (outcome) => void upsertOutcome.run(outcome),
    listOutcomes: () => selectOutcomes.all(),
    deleteOutcome: (commandId) => void removeOutcome.run(commandId),

    saveProcess: (process) => void upsertProcess.run(process),
    listProcesses: () => selectProcesses.all(),
    deleteProcess: (runId) => void removeProcess.run(runId),

    backup(folder, keep) {
      // Two at once would write to the same temporary file.
      runningBackup ??= backUp(db, folder, keep).finally(() => (runningBackup = null));
      return runningBackup;
    },
    close: () => void db.close(),
  };
}
