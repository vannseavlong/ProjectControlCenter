import { prepareDeviceTables } from "@pcc/db";
import { killRunning, verifyClaudeCli } from "./claude-cli";
import { config } from "./config";
import { acquireDeviceLock, devicePlatform, loadDeviceId } from "./device";
import { executeCommand } from "./execute";
import { stopLeftoverRun } from "./leftover";
import { logger } from "./logger";
import { flushOutbox } from "./outbox";
import { Presence } from "./presence";
import { claimNextPending, failInterrupted } from "./queue";
import { sheetCall } from "./sheet-call";

let wake: (() => void) | null = null;
let shuttingDown = false;
let shutdownRequestedAt = 0;

/**
 * Sleeps for `ms`, but resolves immediately if `interrupt()` is called while sleeping — used so
 * a SIGINT/SIGTERM during the idle poll wait doesn't leave the daemon hanging for up to a full
 * `pollIntervalMs` before it notices the shutdown request and exits.
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      wake = null;
      resolve();
    }, ms);
    wake = () => {
      clearTimeout(timer);
      wake = null;
      resolve();
    };
  });
}

function interrupt(): void {
  wake?.();
}

/**
 * Everything that must work before any command is taken: a Claude CLI that can block unapproved
 * actions, and a reachable sheet with this computer registered in it.
 */
async function verifyStartup(presence: Presence): Promise<void> {
  await stopLeftoverRun();
  await verifyClaudeCli();
  await sheetCall(["devices", "agents"], prepareDeviceTables);
  await presence.register();
}

function requestShutdown(signal: string): void {
  if (shuttingDown) {
    // One Ctrl-C can arrive twice: from the terminal, and passed on by pnpm or tsx.
    if (Date.now() - shutdownRequestedAt < 1_000) return;
    logger.warn("second shutdown signal received, exiting immediately", { signal });
    killRunning();
    process.exit(1);
  }
  shuttingDown = true;
  shutdownRequestedAt = Date.now();
  logger.info("shutdown requested — will finish the in-flight command (if any) and stop, not abandon it", { signal });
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
  const presence = new Presence({ device_id: deviceId, name: config.deviceName, platform: devicePlatform() });

  try {
    await verifyStartup(presence);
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

  // On its own timer, so the computer stays "online" during a long command.
  const heartbeat = setInterval(() => void presence.beat(), config.heartbeatMs);

  let backoffMs = config.pollIntervalMs;
  const maxBackoffMs = 60_000;

  while (!shuttingDown) {
    try {
      await flushOutbox(); // First, or a finished command would count as interrupted.
      await failInterrupted(deviceId);
      const claimed = await claimNextPending(deviceId);

      if (claimed) {
        await executeCommand(claimed, deviceId, presence);
        backoffMs = config.pollIntervalMs;
        continue;
      }

      backoffMs = config.pollIntervalMs;
      // Guards a race with requestShutdown(): if the signal arrived while claimNextPending()
      // was still in flight, `interrupt()` already fired-and-missed (sleep()
      // hadn't been called yet, so `wake` was still null) — without this check we'd start a
      // fresh, un-interrupted full-length sleep right after shuttingDown flipped to true.
      if (!shuttingDown) {
        await sleep(config.pollIntervalMs);
      }
    } catch (err) {
      // Covers Sheets' 60-reads/min quota (plan §11) and any other transient adapter error —
      // lsdb's own 2s read cache already absorbs short bursts, so this is just a fallback for
      // when that isn't enough: back off geometrically instead of hammering the API every
      // pollIntervalMs while it's still failing.
      logger.error("poll loop error, backing off", {
        error: err instanceof Error ? err.message : String(err),
        backoff_ms: backoffMs,
      });
      if (!shuttingDown) {
        await sleep(backoffMs);
      }
      backoffMs = Math.min(backoffMs * 2, maxBackoffMs);
    }
  }

  clearInterval(heartbeat);
  await presence.beat();
  logger.info("shutdown complete");
  process.exit(0);
}

main().catch((err) => {
  logger.error("fatal error, exiting", { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
