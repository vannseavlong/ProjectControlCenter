import type Database from "better-sqlite3";

/**
 * Entry n brings the database from version n to n + 1. Never change one that has been released, add
 * the next one. `n` columns keep the order of creation, which two equal times would lose.
 */
const MIGRATIONS = [
  `
  CREATE TABLE runs (
    n INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    agent_id TEXT NOT NULL,
    agent_name TEXT NOT NULL,
    command_id TEXT,
    instruction TEXT NOT NULL,
    cwd TEXT NOT NULL,
    session_id TEXT,
    status TEXT NOT NULL,
    result TEXT,
    started_at TEXT NOT NULL,
    ended_at TEXT
  ) STRICT;
  CREATE INDEX runs_by_agent ON runs (agent_id, n);
  CREATE INDEX runs_by_command ON runs (command_id);
  CREATE INDEX runs_by_status ON runs (status, n);

  CREATE TABLE events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL REFERENCES runs (id),
    at TEXT NOT NULL,
    event TEXT NOT NULL
  ) STRICT;
  CREATE INDEX events_by_run ON events (run_id, seq);

  CREATE TABLE approvals (
    n INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    run_id TEXT NOT NULL REFERENCES runs (id),
    agent_id TEXT NOT NULL,
    tool TEXT NOT NULL,
    detail TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    answered_at TEXT
  ) STRICT;
  CREATE INDEX approvals_by_status ON approvals (status, n);

  CREATE TABLE sessions (
    agent_id TEXT NOT NULL PRIMARY KEY,
    session_id TEXT NOT NULL
  ) STRICT;

  CREATE TABLE outcomes (
    n INTEGER PRIMARY KEY AUTOINCREMENT,
    command_id TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL,
    result TEXT
  ) STRICT;

  CREATE TABLE processes (
    run_id TEXT NOT NULL PRIMARY KEY REFERENCES runs (id),
    pid INTEGER NOT NULL,
    started TEXT NOT NULL
  ) STRICT;
  `,
  `
  CREATE TABLE worktrees (
    agent_id TEXT NOT NULL PRIMARY KEY,
    source TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    cwd TEXT NOT NULL,
    git_dir TEXT NOT NULL,
    branch TEXT NOT NULL,
    base TEXT NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;
  `,
  // A goal is read and written as a whole, by one process, so its tasks and log are part of its JSON.
  `
  ALTER TABLE runs ADD COLUMN goal_id TEXT;
  ALTER TABLE runs ADD COLUMN task_id TEXT;
  CREATE TABLE goals (
    n INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    goal TEXT NOT NULL
  ) STRICT;
  `,
  // The first account is the login the vendor's program already has. `after_run`: the conversation has later runs only.
  `
  CREATE TABLE accounts (
    n INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    provider TEXT NOT NULL,
    name TEXT NOT NULL,
    folder TEXT,
    limits TEXT NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;
  INSERT INTO accounts (id, provider, name, folder, limits, created_at)
    VALUES ('claude', 'claude', 'Claude', NULL, '[]', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
  CREATE TABLE placements (
    agent_id TEXT NOT NULL PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts (id),
    handoff TEXT NOT NULL
  ) STRICT;
  ALTER TABLE runs ADD COLUMN account_id TEXT;
  ALTER TABLE runs ADD COLUMN input_tokens INTEGER;
  ALTER TABLE runs ADD COLUMN output_tokens INTEGER;
  ALTER TABLE runs ADD COLUMN cost_usd REAL;
  CREATE INDEX runs_by_session ON runs (session_id);
  ALTER TABLE sessions ADD COLUMN after_run INTEGER NOT NULL DEFAULT 0;
  UPDATE sessions SET after_run = CASE session_id
    WHEN '' THEN (SELECT COALESCE(MAX(n), 0) FROM runs)
    ELSE COALESCE((SELECT MIN(n) - 1 FROM runs WHERE runs.session_id = sessions.session_id), 0) END;
  `,
  `
  CREATE TABLE projects (
    id TEXT NOT NULL PRIMARY KEY,
    name TEXT NOT NULL,
    folder TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  ) STRICT;
  `,
  `
  CREATE TABLE modes (
    agent_id TEXT NOT NULL PRIMARY KEY,
    mode TEXT NOT NULL
  ) STRICT;
  `,
];

/** The login that was there before accounts were. */
export const FIRST_ACCOUNT = "claude";

export const LATEST = MIGRATIONS.length;

export function migrate(db: Database.Database): void {
  const version = db.pragma("user_version", { simple: true }) as number;
  if (version > MIGRATIONS.length) {
    throw new Error(
      `${db.name} was written by a newer version of this program (database version ${version}, ` +
        `this program knows up to ${MIGRATIONS.length}). Update the program before starting it.`,
    );
  }
  MIGRATIONS.slice(version).forEach((sql, index) => {
    db.transaction(() => {
      db.exec(sql);
      db.pragma(`user_version = ${version + index + 1}`);
    }).immediate();
  });
}
