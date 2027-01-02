import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Goal } from "@pcc/protocol";
import { openLocalDb, type LocalDb } from "./index";

let folder: string;
let path: string;
let db: LocalDb;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "pcc-local-db-"));
  path = join(folder, "pcc.db");
  db = openLocalDb(path);
});

afterEach(() => {
  vi.useRealTimers();
  db.close();
  rmSync(folder, { recursive: true, force: true });
});

const newRun = (agent = "a1", command: string | null = null) =>
  db.createRun({ agent_id: agent, agent_name: "Ada", command_id: command, instruction: "do it", cwd: "/work" });
const newApproval = (runId: string, detail = "git push") =>
  db.createApproval({ run_id: runId, agent_id: "a1", tool: "Bash", detail });
const done = { status: "done", result: "ok" } as const;

describe("file", () => {
  it.skipIf(process.platform === "win32")("is only for this user, with its -wal and -shm", () => {
    newRun();
    for (const file of [path, `${path}-wal`, `${path}-shm`]) expect(statSync(file).mode & 0o777).toBe(0o600);
    db.close();
    chmodSync(path, 0o644);
    db = openLocalDb(path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("keeps everything when it is opened again", () => {
    const run = newRun();
    const approval = newApproval(run.id);
    const seq = db.addEvent(run.id, { type: "text", text: "héllo\u0000 \u2028" });
    db.saveSession("a1", "s1");
    db.saveOutcome({ command_id: "c1", status: "failed", result: null });
    db.saveProcess({ run_id: run.id, pid: 42, started: "Mon" });
    db.close();
    db = openLocalDb(path);
    expect(db.getRun(run.id)).toEqual(run);
    expect(db.findRunOfCommand("unknown")).toBeNull();
    expect(db.pendingApprovals()).toEqual([approval]);
    expect(db.listEvents(run.id)).toMatchObject([{ seq, event: { type: "text", text: "héllo\u0000 \u2028" } }]);
    expect(db.getSession("a1")).toBe("s1");
    expect(db.listOutcomes()).toEqual([{ command_id: "c1", status: "failed", result: null }]);
    expect(db.listProcesses()).toEqual([{ run_id: run.id, pid: 42, started: "Mon" }]);
  });

  it("refuses a database from a newer version and leaves it alone", () => {
    const run = newRun();
    db.close();
    const raw = new Database(path);
    const version = raw.pragma("user_version", { simple: true }) as number;
    raw.pragma("user_version = 99");
    raw.close();
    expect(() => openLocalDb(path)).toThrow(/newer version.*99/);
    const again = new Database(path);
    expect(again.pragma("user_version", { simple: true })).toBe(99);
    again.pragma(`user_version = ${version}`);
    again.close();
    db = openLocalDb(path);
    expect(db.getRun(run.id)).toEqual(run);
  });

  it("keeps a copy from before an update", () => {
    const old = join(folder, "old.db");
    const before = openLocalDb(old);
    for (const [agent_id, instruction, session] of [["a1", "old", "s1"], ["a2", "other", "s3"], ["a1", "new", "s2"]] as const) {
      const { id } = before.createRun({ agent_id, agent_name: "Ada", command_id: null, instruction, cwd: "/work" });
      before.setRunSession(id, session);
      before.endRun(id, { status: "done", result: "ok" });
    }
    before.close();
    const raw = new Database(old);
    raw.exec(`DROP TABLE modes; DROP TABLE projects; DROP TABLE placements; DROP TABLE accounts; DROP INDEX runs_by_session; ALTER TABLE sessions DROP COLUMN after_run;
      ALTER TABLE runs DROP COLUMN account_id; ALTER TABLE runs DROP COLUMN input_tokens;
      ALTER TABLE runs DROP COLUMN output_tokens; ALTER TABLE runs DROP COLUMN cost_usd;
      INSERT INTO sessions VALUES ('a1', 's2'), ('a2', ''); CREATE TABLE note (x); INSERT INTO note VALUES (7)`);
    raw.pragma("user_version = 3");
    raw.close();
    const updated = openLocalDb(old);
    expect(updated.getSession("a1")).toBe("s2");
    // Only what belongs to the conversation that goes on.
    expect(updated.conversation("a1", 9).map(({ instruction }) => instruction)).toEqual(["new"]);
    expect(updated.conversation("a2", 9)).toEqual([]);
    expect(updated.listAccounts()).toMatchObject([{ id: "claude", provider: "claude", folder: null, limits: [] }]);
    updated.close();
    const copy = new Database(join(folder, "backups", "before-version-6.db"), { readonly: true });
    expect(copy.pragma("user_version", { simple: true })).toBe(3);
    expect(copy.prepare("SELECT x FROM note").get()).toEqual({ x: 7 });
    copy.close();
  });

  it("changes nothing when a migration fails", () => {
    const other = join(folder, "other.db");
    const raw = new Database(other);
    raw.exec("CREATE TABLE events (x)");
    raw.close();
    expect(() => openLocalDb(other)).toThrow(/events/);
    const again = new Database(other);
    expect(again.pragma("user_version", { simple: true })).toBe(0);
    expect(again.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).toEqual([{ name: "events" }]);
    again.close();
  });
});

describe("runs", () => {
  it("lists newest first, also when they started in the same millisecond", () => {
    vi.useFakeTimers({ now: 1_000, toFake: ["Date"] });
    const [first, second, third] = [newRun("a1"), newRun("a2"), newRun("a1")];
    expect(db.listRuns().map((run) => run.id)).toEqual([third.id, second.id, first.id]);
    expect(db.listRuns({ agent_id: "a1", limit: 1 }).map((run) => run.id)).toEqual([third.id]);
    db.setRunStatus(second.id, "waiting");
    expect(db.listRuns({ status: ["waiting", "done"] }).map((run) => run.id)).toEqual([second.id]);
    expect(db.listRuns({ status: [] })).toEqual([]);
    expect(() => db.listRuns({ limit: -1 })).toThrow(/limit/);
  });

  it("lists 50 by default", () => {
    for (let i = 0; i < 51; i++) newRun();
    expect(db.listRuns()).toHaveLength(50);
  });

  it("ends once, with its approvals, process and outcome", () => {
    const run = newRun("a1", "c1");
    const other = newApproval(newRun("a2").id);
    const answered = newApproval(run.id);
    db.answerApproval(answered.id, "allow");
    const open = newApproval(run.id);
    db.saveProcess({ run_id: run.id, pid: 1, started: "x" });
    const ended = db.endRun(run.id, done, { command_id: "c1", status: "done", result: "ok" });
    expect(ended?.run).toMatchObject({ status: "done", result: "ok", ended_at: expect.any(String) });
    expect(ended?.cancelled).toEqual([{ ...open, status: "cancelled", answered_at: expect.any(String) }]);
    expect(db.pendingApprovals()).toEqual([other]);
    expect(db.listProcesses()).toEqual([]);

    const second = db.endRun(
      run.id,
      { status: "failed", result: "no" },
      { command_id: "c1", status: "failed", result: "no" },
    );
    expect(second).toBeNull();
    expect(db.getRun(run.id)).toEqual(ended?.run);
    expect(db.listOutcomes()).toEqual([{ command_id: "c1", status: "done", result: "ok" }]);
  });

  it("undoes all of endRun when a part of it fails", () => {
    const run = newRun("a1", "c1");
    const approval = newApproval(run.id);
    db.saveProcess({ run_id: run.id, pid: 1, started: "x" });
    const broken = { command_id: null, status: "done", result: "ok" } as unknown as Parameters<LocalDb["saveOutcome"]>[0];
    expect(() => db.endRun(run.id, done, broken)).toThrow(/NOT NULL/);
    expect(db.getRun(run.id)).toEqual(run);
    expect(db.pendingApprovals()).toEqual([approval]);
    expect(db.listProcesses()).toHaveLength(1);
  });

  it("starts a queued run once", () => {
    const queued = db.createRun({ agent_id: "a1", agent_name: "a1", command_id: null, instruction: "x", cwd: "/old", status: "queued" });
    expect(db.listRuns({ status: ["queued"] })).toEqual([queued]);
    expect(db.startRun(queued.id, "/new")).toMatchObject({ status: "running", cwd: "/new" });
    expect(() => db.startRun(queued.id, "/new")).toThrow(/can't change any more, it is running/);
  });

  it("does not bring an ended run back", () => {
    const run = newRun();
    expect(db.setRunSession(run.id, "s1").session_id).toBe("s1");
    const ended = db.endRun(run.id, done);
    expect(() => db.setRunStatus(run.id, "running")).toThrow(/can't change any more/);
    expect(() => db.setRunSession(run.id, "s2")).toThrow(/can't change any more/);
    expect(() => newApproval(run.id)).toThrow(/can't change any more/);
    expect(db.getRun(run.id)).toEqual(ended?.run);
    expect(db.pendingApprovals()).toEqual([]);
  });

  it("throws for a run that does not exist", () => {
    expect(db.getRun("x")).toBeNull();
    expect(() => db.setRunStatus("x", "waiting")).toThrow(/no run/);
    expect(() => db.setRunSession("x", "s")).toThrow(/no run/);
    expect(() => db.endRun("x", done)).toThrow(/no run/);
    expect(() => newApproval("x")).toThrow(/no run/);
    expect(() => db.addEvent("x", { type: "text", text: "" })).toThrow(/FOREIGN KEY/);
  });
});

describe("events", () => {
  it("counts seq over all runs and does not store deltas", () => {
    const [one, two] = [newRun(), newRun()];
    const first = db.addEvent(one.id, { type: "text", text: "1" });
    expect(db.addEvent(one.id, { type: "text_delta", text: "x" })).toBeNull();
    const second = db.addEvent(two.id, { type: "text", text: "2" });
    const third = db.addEvent(one.id, { type: "text", text: "3" });
    expect([first, second, third]).toEqual([1, 2, 3]);
    expect(db.listEvents(one.id).map((record) => record.seq)).toEqual([1, 3]);
    expect(db.listEvents(one.id, 1)).toMatchObject([{ seq: 3, run_id: one.id, event: { type: "text", text: "3" } }]);
  });
});

describe("approvals", () => {
  it("are answered at most once", () => {
    const run = newRun();
    const [first, second] = [newApproval(run.id, "one"), newApproval(run.id, "two")];
    expect(db.pendingApprovals()).toEqual([first, second]);
    const answer = db.answerApproval(first.id, "deny");
    expect(answer).toEqual({ ...first, status: "denied", answered_at: expect.any(String) });
    expect(db.answerApproval(first.id, "allow")).toBeNull();
    expect(db.answerApproval("x", "allow")).toBeNull();
    expect(db.pendingApprovals()).toEqual([second]);
    db.endRun(run.id, done);
    expect(db.answerApproval(second.id, "allow")).toBeNull();
  });

  it("can be cancelled while pending, and not answered after that", () => {
    const run = newRun();
    const [first, second] = [newApproval(run.id), newApproval(run.id)];
    expect(db.cancelApproval(first.id)).toEqual({ ...first, status: "cancelled", answered_at: expect.any(String) });
    expect(db.cancelApproval(first.id)).toBeNull();
    expect(db.answerApproval(first.id, "allow")).toBeNull();
    db.answerApproval(second.id, "allow");
    expect(db.cancelApproval(second.id)).toBeNull();
    expect(db.cancelApproval("x")).toBeNull();
    expect(db.getRun(run.id)).toEqual(run);
  });
});

it("replaces sessions, outcomes and processes, and deletes them", () => {
  const run = newRun();
  expect(db.getSession("a1")).toBeNull();
  db.saveSession("a1", "s1");
  db.saveSession("a1", "s2");
  expect(db.getSession("a1")).toBe("s2");
  db.saveOutcome({ command_id: "c1", status: "pending", result: null });
  db.saveOutcome({ command_id: "c2", status: "done", result: "2" });
  db.saveOutcome({ command_id: "c1", status: "done", result: "1" });
  expect(db.listOutcomes()).toEqual([
    { command_id: "c1", status: "done", result: "1" },
    { command_id: "c2", status: "done", result: "2" },
  ]);
  db.deleteOutcome("c1");
  expect(db.listOutcomes()).toHaveLength(1);
  db.saveProcess({ run_id: run.id, pid: 1, started: "x" });
  db.saveProcess({ run_id: run.id, pid: 2, started: "y" });
  expect(db.listProcesses()).toEqual([{ run_id: run.id, pid: 2, started: "y" }]);
  db.deleteProcess(run.id);
  expect(db.listProcesses()).toEqual([]);
});

it("keeps goals, newest first, and says which runs belong to one", () => {
  const goal = (id: string, text: string) => ({ id, text, tasks: [{ id: "T1" }] }) as unknown as Goal;
  db.saveGoal(goal("g1", "old"));
  db.saveGoal(goal("g2", "x"));
  db.saveGoal(goal("g1", "new"));
  expect(db.listGoals().map(({ id, text }) => [id, text])).toEqual([["g2", "x"], ["g1", "new"]]);
  expect(db.getGoal("g1")).toEqual(goal("g1", "new"));
  expect(db.getGoal("none")).toBeNull();
  expect(newRun()).toMatchObject({ goal_id: null, task_id: null });
  const run = db.createRun({ agent_id: "a", agent_name: "A", command_id: null, goal_id: "g1", task_id: "T1", instruction: "x", cwd: "/" });
  expect(db.getRun(run.id)).toEqual(run);
});

describe("backup", () => {
  it("copies once a day, keeps the newest and touches no other file", async () => {
    vi.useFakeTimers({ now: new Date(2026, 0, 5, 0, 30), toFake: ["Date"] });
    const backups = join(folder, "backups");
    const run = newRun();
    await Promise.all([db.backup(backups, 2), db.backup(backups, 2)]);
    expect(readdirSync(backups)).toEqual(["pcc-2026-01-05.db"]);
    const file = join(backups, "pcc-2026-01-05.db");
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);

    const later = newRun();
    await db.backup(backups, 2);
    for (const name of ["pcc-2026-01-03.db", "pcc-2026-01-04.db", "pcc-2026-01-04.db.tmp", "mine.db", "pcc-old.db"]) {
      writeFileSync(join(backups, name), "");
    }
    vi.setSystemTime(new Date(2026, 0, 6));
    await db.backup(backups, 2);
    expect(readdirSync(backups).sort()).toEqual(["mine.db", "pcc-2026-01-05.db", "pcc-2026-01-06.db", "pcc-old.db"]);

    const copy = openLocalDb(file);
    expect(copy.getRun(run.id)).toEqual(run);
    expect(copy.getRun(later.id)).toBeNull();
    copy.close();
  });

  it("leaves no half file when it fails", async () => {
    const backups = join(folder, "backups");
    const failing = db.backup(backups, 2);
    db.close();
    await expect(failing).rejects.toThrow();
    expect(readdirSync(backups)).toEqual([]);
    expect(existsSync(path)).toBe(true);
  });
});
