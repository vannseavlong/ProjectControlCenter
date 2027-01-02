import { join } from "node:path";
import { prepareDeviceTables } from "@pcc/db";
import { openLocalDb, type LocalDb } from "@pcc/local-db";
import { PROTOCOL_VERSION } from "@pcc/protocol";
import { listChanges, showDiff } from "./changes";
import { claudeProvider } from "./claude-provider";
import { codexProvider } from "./codex-provider";
import { config } from "./config";
import { acquireDeviceLock, devicePlatform, loadDeviceId } from "./device";
import { listFolder, readText } from "./files";
import { importStateFiles } from "./import-state";
import { recover } from "./leftover";
import { localApiPath, startLocalApi, type LocalApi } from "./local-api";
import { logger } from "./logger";
import { Presence } from "./presence";
import { Runtime } from "./runtime";
import { sheetCall } from "./sheet-call";

const BACKUPS_KEPT = 7;
const BACKUP_CHECK_MS = 60 * 60_000;

let runtime: Runtime | null = null;
let wake: (() => void) | null = null;
let woken = false;
let shuttingDown = false;
let shutdownRequestedAt = 0;

/**
 * Sleeps for `ms`, or until `interrupt()`: on a shutdown request, and when an agent is done and the
 * next message can start. An `interrupt()` during the poll before counts too.
 */
function sleep(ms: number): Promise<void> {
  if (woken) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      wake = null;
      resolve();
    };
    const timer = setTimeout(finish, ms);
    wake = finish;
  });
}

function interrupt(): void {
  woken = true;
  wake?.();
}

/**
 * Everything that must work before any command is taken: nothing left running from last time, a
 * Claude CLI that can ask for approval, and a reachable sheet with this computer registered in it.
 */
async function verifyStartup(db: LocalDb, presence: Presence): Promise<void> {
  await importStateFiles(db);
  await recover(db);
  await claudeProvider.verify();
  await sheetCall(["devices", "agents", "run_signals"], prepareDeviceTables);
  await presence.register();
}

async function backUp(db: LocalDb): Promise<void> {
  try {
    await db.backup(join(config.stateDir, "backups"), BACKUPS_KEPT);
  } catch (err) {
    logger.warn("could not back up the local database", { error: err instanceof Error ? err.message : String(err) });
  }
}

function requestShutdown(signal: string): void {
  if (shuttingDown) {
    // One Ctrl-C can arrive twice: from the terminal, and passed on by pnpm or tsx.
    if (Date.now() - shutdownRequestedAt < 1_000) return;
    logger.warn("second shutdown signal received, exiting immediately", { signal });
    runtime?.kill();
    process.exit(1);
  }
  shuttingDown = true;
  shutdownRequestedAt = Date.now();
  logger.info("shutdown requested — working agents may finish, waiting ones are ended", { signal });
  runtime?.close();
  interrupt();
}

async function main(): Promise<void> {
  // Registered before any `await` — a signal arriving during verifyStartup() (e.g. a slow first OAuth token refresh) must still hit this handler
  // instead of Node's default terminate-immediately behavior, which would skip the "shutdown
  // requested" log and any chance of exiting cleanly. Confirmed this mattered by testing: an
  // earlier version registered these after startup and a SIGTERM during that window silently
  // hard-killed the process instead of logging anything.
  process.on("SIGINT", () => requestShutdown("SIGINT"));
  process.on("SIGTERM", () => requestShutdown("SIGTERM"));

  logger.info("agent-bridge starting", {
    poll_interval_ms: config.pollIntervalMs,
    command_timeout_ms: config.commandTimeoutMs,
  });

  const deviceId = loadDeviceId(config.stateDir);
  if (!(await acquireDeviceLock(config.stateDir, deviceId))) {
    logger.error("another agent-bridge is already running on this computer, exiting");
    process.exit(1);
  }
  const db = openLocalDb(join(config.stateDir, "pcc.db"));
  const presence = new Presence({ device_id: deviceId, name: config.deviceName, platform: devicePlatform() });

  try {
    await verifyStartup(db, presence);
    logger.info("startup check passed", { device_id: deviceId, device_name: config.deviceName });
  } catch (err) {
    logger.error("startup check failed, exiting", {
      error: err instanceof Error ? err.message : String(err),
    });
    process.exit(1);
  }

  if (shuttingDown) {
    logger.info("shutdown requested during startup, exiting without entering the poll loop");
    process.exit(0);
  }

  let api: LocalApi | null = null;
  runtime = new Runtime({
    db,
    presence,
    deviceId,
    providers: { claude: claudeProvider, codex: codexProvider },
    publish: (record) => api?.publish(record),
    publishGoal: (goal) => api?.publishGoal(goal),
    publishAccounts: (accounts) => api?.publishAccounts(accounts),
    onFree: interrupt,
  });
  const running = runtime;
  try {
    api = await startLocalApi(localApiPath(config.stateDir, deviceId), {
      status: () => ({
        protocol: PROTOCOL_VERSION,
        device_id: deviceId,
        device_name: config.deviceName,
        max_parallel: config.maxParallel,
        active: running.activeRuns(),
        queued: db.listRuns({ status: ["queued"], limit: 1_000 }).reverse(),
        approvals: db.pendingApprovals(),
      }),
      "agents.list": ({ fresh }) => running.agents(fresh),
      "agents.forget": ({ agent_id }) => running.forget(agent_id),
      "runs.start": ({ agent_id, instruction }) => running.send(agent_id, instruction),
      "runs.list": (params) => db.listRuns(params),
      "runs.events": ({ run_id, after_seq }) => db.listEvents(run_id, after_seq),
      "runs.stop": ({ run_id }) => running.stop(run_id),
      "approvals.answer": ({ approval_id, decision }) => running.answer(approval_id, decision),
      "worktrees.create": ({ agent_id }) => running.createWorktree(agent_id),
      "worktrees.remove": ({ agent_id }) => running.removeWorktree(agent_id),
      "worktrees.commit": ({ agent_id, message }) => running.commitWorktree(agent_id, message),
      "worktrees.merge": ({ agent_id, base }) => running.mergeWorktree(agent_id, base),
      "goals.list": () => running.goals.list(),
      "projects.list": () => db.listProjects(),
      "projects.add": ({ folder }) => running.addProject(folder),
      "projects.remove": ({ project_id }) => {
        db.deleteProject(project_id);
        return true;
      },
      "goals.create": (params) => running.createGoal(params),
      "goals.use_account": ({ goal_id, agent_id, account_id }) => running.useAccountInGoal(goal_id, agent_id, account_id),
      "goals.set_mode": ({ goal_id, mode }) => running.goals.setMode(goal_id, mode),
      "agents.set_mode": ({ agent_id, mode }) => running.setMode(agent_id, mode),
      "goals.start": ({ goal_id, plan }) => running.goals.start(goal_id, plan),
      "goals.drop": ({ goal_id, plan }) => running.goals.drop(goal_id, plan),
      "goals.message": ({ goal_id, text }) => running.goals.message(goal_id, text),
      "goals.pause": ({ goal_id }) => running.goals.pause(goal_id),
      "goals.resume": ({ goal_id }) => running.goals.resume(goal_id),
      "goals.cancel": ({ goal_id }) => running.goals.cancel(goal_id),
      "goals.update": ({ goal_id }) => running.goals.update(goal_id),
      "goals.merge": ({ goal_id, base }) => running.goals.merge(goal_id, base),
      "goals.changes": ({ goal_id, task_id }) => running.goals.changes(goal_id, task_id),
      "goals.diff": ({ goal_id, task_id, path }) => running.goals.diff(goal_id, task_id, path),
      "tasks.retry": ({ goal_id, task_id }) => running.goals.retry(goal_id, task_id),
      "tasks.accept": ({ goal_id, task_id }) => running.goals.accept(goal_id, task_id),
      stop_all: () => running.stopAll(),
      "accounts.list": () => running.accounts.list(),
      "accounts.add": ({ provider, name }) => running.accounts.add(provider, name),
      "accounts.check": ({ account_id }) => running.accounts.check(account_id),
      "accounts.remove": ({ account_id }) => running.removeAccount(account_id),
      "accounts.unblock": ({ account_id }) => running.unblockAccount(account_id),
      "agents.handoff": ({ agent_id }) => running.handoff(agent_id),
      "agents.use_account": ({ agent_id, account_id, handoff, last_run_id }) => running.useAccount(agent_id, account_id, handoff, last_run_id),
      "changes.list": async ({ agent_id }) => {
        const { cwd, worktree } = await running.workspace(agent_id);
        return listChanges(cwd, worktree);
      },
      "changes.diff": async ({ agent_id, path }) => {
        const { cwd, worktree } = await running.workspace(agent_id);
        return showDiff(cwd, worktree, path);
      },
      "files.list": async ({ agent_id, path }) => listFolder((await running.workspace(agent_id)).cwd, path),
      "files.read": async ({ agent_id, path }) => readText((await running.workspace(agent_id)).cwd, path),
      shutdown: () => {
        // After the answer is on its way.
        setImmediate(() => {
          if (!shuttingDown) requestShutdown("a client on this computer");
        });
        return true;
      },
    });
  } catch (err) {
    // The portal still works without it.
    logger.error("could not open the local connection", { error: err instanceof Error ? err.message : String(err) });
  }

  void backUp(db);
  const backups = setInterval(() => void backUp(db), BACKUP_CHECK_MS);
  // On its own timer, so the computer stays "online" during a long command.
  const heartbeat = setInterval(() => void presence.beat(), config.heartbeatMs);

  let backoffMs = config.pollIntervalMs;
  const maxBackoffMs = 60_000;

  // While stopping it goes on until the last agent is done, so results are saved and Stop still works.
  while (!shuttingDown || running.busy) {
    woken = false;
    try {
      await running.poll();
      backoffMs = config.pollIntervalMs;
      if (!shuttingDown || running.busy) await sleep(config.pollIntervalMs);
    } catch (err) {
      // Covers Sheets' 60-reads/min quota (plan §11) and any other transient adapter error —
      // lsdb's own 2s read cache already absorbs short bursts, so this is just a fallback for
      // when that isn't enough: back off geometrically instead of hammering the API every
      // pollIntervalMs while it's still failing.
      logger.error("poll loop error, backing off", {
        error: err instanceof Error ? err.message : String(err),
        backoff_ms: backoffMs,
      });
      if (!shuttingDown || running.busy) await sleep(backoffMs);
      backoffMs = Math.min(backoffMs * 2, maxBackoffMs);
    }
  }

  clearInterval(heartbeat);
  clearInterval(backups);
  await running.idle();
  await running.flush().catch(() => logger.warn("some results are not in the sheet yet, the next start writes them"));
  await presence.beat();
  await api?.close();
  db.close();
  logger.info("shutdown complete");
  process.exit(0);
}

main().catch((err) => {
  logger.error("fatal error, exiting", { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
