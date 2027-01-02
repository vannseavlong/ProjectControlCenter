import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Account, AccountInfo, AgentEvent, AgentMode, Approval, ApprovalStatus, Goal, ProjectFolder, Run, Worktree } from "@pcc/protocol";
import Database from "better-sqlite3";
import { backUp } from "./backup";
import { FIRST_ACCOUNT, LATEST, migrate } from "./migrations";
import type { LocalDb, Outcome, Placement, ProcessRecord } from "./types";

const RUN =
  "id, agent_id, agent_name, command_id, goal_id, task_id, instruction, cwd, session_id, account_id, input_tokens, output_tokens, cost_usd, status, result, started_at, ended_at";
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
       @session_id, @account_id, @input_tokens, @output_tokens, @cost_usd, @status, @result, @started_at, @ended_at)`,
  );
  const updateSession = db.prepare<[string, string]>(
    "UPDATE runs SET session_id = ? WHERE id = ? AND ended_at IS NULL",
  );
  const updateAccount = db.prepare<[string, string]>("UPDATE runs SET account_id = ? WHERE id = ? AND ended_at IS NULL");
  const updateStatus = db.prepare<[string, string]>("UPDATE runs SET status = ? WHERE id = ? AND ended_at IS NULL");
  const updateStart = db.prepare<[string, string, string]>(
    "UPDATE runs SET status = 'running', cwd = ?, started_at = ? WHERE id = ? AND status = 'queued'",
  );
  const updateEnd = db.prepare<[string, string, string, number | null, number | null, number | null, string]>(
    "UPDATE runs SET status = ?, result = ?, ended_at = ?, input_tokens = ?, output_tokens = ?, cost_usd = ? WHERE id = ? AND ended_at IS NULL",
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
  const forgetSession = db.prepare<[string]>(
    `INSERT INTO sessions (agent_id, session_id, after_run) VALUES (?, '', (SELECT COALESCE(MAX(n), 0) FROM runs))
     ON CONFLICT (agent_id) DO UPDATE SET session_id = '', after_run = excluded.after_run`,
  );
  const selectConversation = db.prepare<[string, string, number], Run>(
    `SELECT ${RUN} FROM runs WHERE agent_id = ? AND goal_id IS NULL AND ended_at IS NOT NULL
       AND n > COALESCE((SELECT after_run FROM sessions WHERE agent_id = ?), 0) ORDER BY n DESC LIMIT ?`,
  );
  const selectJobRuns = db.prepare<[string, string | null, number], Run>(
    `SELECT ${RUN} FROM runs WHERE goal_id = ? AND task_id IS ? AND ended_at IS NOT NULL ORDER BY n DESC LIMIT ?`,
  );
  const selectSessionAccount = db.prepare<[string], { account_id: string | null }>(
    "SELECT account_id FROM runs WHERE session_id = ? ORDER BY n DESC LIMIT 1",
  );
  const selectAccounts = db.prepare<[], Omit<Account, "limits"> & { limits: string }>(
    "SELECT id, provider, name, folder, limits, created_at FROM accounts ORDER BY n",
  );
  const insertAccount = db.prepare<[Omit<Account, "limits"> & { limits: string }]>(
    `INSERT INTO accounts (id, provider, name, folder, limits, created_at)
     VALUES (@id, @provider, @name, @folder, @limits, @created_at)`,
  );
  const removeAccount = db.prepare<[string]>("DELETE FROM accounts WHERE id = ?");
  const updateLimits = db.prepare<[string, string]>("UPDATE accounts SET limits = ? WHERE id = ?");
  const selectUsage = db.prepare<[string, string], AccountInfo["week"] & { account_id: string }>(
    `SELECT COALESCE(account_id, ?) AS account_id, COUNT(*) AS runs, SUM(input_tokens IS NULL OR output_tokens IS NULL) AS unmeasured,
       COALESCE(SUM(input_tokens), 0) AS input_tokens, COALESCE(SUM(output_tokens), 0) AS output_tokens, SUM(cost_usd) AS cost_usd
     FROM runs WHERE ended_at > ? AND session_id IS NOT NULL GROUP BY 1`,
  );
  const selectPlacement = db.prepare<[string], Placement>("SELECT agent_id, account_id, handoff FROM placements WHERE agent_id = ?");
  const selectPlacements = db.prepare<[], Placement>("SELECT agent_id, account_id, handoff FROM placements");
  const upsertPlacement = db.prepare<[Placement]>(
    `INSERT INTO placements (agent_id, account_id, handoff) VALUES (@agent_id, @account_id, @handoff)
     ON CONFLICT (agent_id) DO UPDATE SET account_id = excluded.account_id, handoff = excluded.handoff`,
  );
  const selectMode = db.prepare<[string], { mode: AgentMode }>("SELECT mode FROM modes WHERE agent_id = ?");
  const upsertMode = db.prepare<[string, AgentMode]>("INSERT INTO modes (agent_id, mode) VALUES (?, ?) ON CONFLICT (agent_id) DO UPDATE SET mode = excluded.mode");
  const removeMode = db.prepare<[string]>("DELETE FROM modes WHERE agent_id = ?");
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

  const selectProjects = db.prepare<[], ProjectFolder>("SELECT id, name, folder, created_at FROM projects ORDER BY name COLLATE NOCASE, folder");
  const insertProject = db.prepare<[ProjectFolder]>("INSERT INTO projects (id, name, folder, created_at) VALUES (@id, @name, @folder, @created_at)");
  const removeProject = db.prepare<[string]>("DELETE FROM projects WHERE id = ?");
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
    const usage = end.usage ?? { input_tokens: null, output_tokens: null, cost_usd: null };
    if (updateEnd.run(end.status, end.result, at, usage.input_tokens, usage.output_tokens, usage.cost_usd, id).changes === 0) {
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
        account_id: null,
        input_tokens: null,
        output_tokens: null,
        cost_usd: null,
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
    setRunAccount: (id, accountId) => changedRun(id, updateAccount.run(accountId, id).changes),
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
    forgetSession: (agentId) => void forgetSession.run(agentId),
    conversation: (agentId, limit) => selectConversation.all(agentId, agentId, limit).reverse(),
    jobConversation: (goalId, taskId, limit) => selectJobRuns.all(goalId, taskId, limit).reverse(),
    accountOfSession: (sessionId) => selectSessionAccount.get(sessionId)?.account_id ?? null,

    listAccounts: () => selectAccounts.all().map((row) => ({ ...row, limits: JSON.parse(row.limits) as Account["limits"] })),
    createAccount: (account) => void insertAccount.run({ ...account, limits: JSON.stringify(account.limits) }),
    deleteAccount: (id) => void removeAccount.run(id),
    saveLimits: (id, limits) => void updateLimits.run(JSON.stringify(limits), id),
    usageSince: (since) =>
      new Map(selectUsage.all(FIRST_ACCOUNT, since).map(({ account_id, ...usage }) => [account_id, usage])),
    getPlacement: (agentId) => selectPlacement.get(agentId) ?? null,
    listPlacements: () => selectPlacements.all(),
    savePlacement: (placement) => void upsertPlacement.run(placement),

    getMode: (agentId) => selectMode.get(agentId)?.mode ?? null,
    saveMode: (agentId, mode) => void (mode ? upsertMode.run(agentId, mode) : removeMode.run(agentId)),

    getWorktree: (agentId) => selectWorktree.get(agentId) ?? null,
    createWorktree: (worktree) => void insertWorktree.run(worktree),
    deleteWorktree: (agentId) => void removeWorktree.run(agentId),

    listProjects: () => selectProjects.all(),
    createProject: (project) => void insertProject.run(project),
    deleteProject: (id) => void removeProject.run(id),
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
