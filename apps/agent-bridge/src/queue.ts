import { agentsTable, commandQueueTable } from "@pcc/db";
import type { Agent, Command, CommandStatus } from "@pcc/types";
import { logger } from "./logger";
import { sheetCall } from "./sheet-call";

const INTERRUPTED =
  "Interrupted: agent-bridge stopped or lost its connection during this, so it may be partly done. It was not repeated. " +
  "Check the project, then send a new message to continue.";

// Each request has its own time limit, so nothing after a timed-out one goes on in the background.
const ownAgents = (deviceId: string): Promise<Agent[]> =>
  sheetCall(["agents"], () => agentsTable().findMany({ where: { device_id: deviceId } }));
const commandsWith = (status: CommandStatus): Promise<Command[]> =>
  sheetCall(["command_queue"], () =>
    commandQueueTable().findMany({ where: { status }, orderBy: "_created_at", order: "asc" }),
  );

/**
 * Takes the oldest pending command of an active agent assigned to this computer.
 *
 * The sheet has no atomic update: lsdb reads the tab, then writes the row back, so two bridges
 * claiming one command would both succeed. What makes this safe is that a command has exactly one
 * possible claimer: the computer its agent is assigned to, which runs one bridge (`acquireDeviceLock`).
 */
export async function claimNextPending(deviceId: string): Promise<Command | null> {
  const pending = await commandsWith("pending");
  if (pending.length === 0) return null; // The usual case: one sheet read per poll.

  const runnable = new Set((await ownAgents(deviceId)).filter((a) => a.status === "active").map((a) => a._id));
  const command = pending.find((c) => runnable.has(c.agent_id));
  if (!command) return null;

  const claimed = await sheetCall(["command_queue"], () =>
    commandQueueTable().update({
      where: { _id: command._id, status: "pending" },
      data: { status: "in_progress" },
    }),
  );
  return claimed === 1 ? { ...command, status: "in_progress" } : null;
}

/**
 * Call only while nothing runs here: then this computer's `in_progress` commands were cut off. Costs
 * no extra read before a claim, lsdb shares it. They are reported, not repeated: half-done work may not be safe to do twice. Other computers' commands are
 * left alone, they may be running right now.
 */
export async function failInterrupted(deviceId: string): Promise<number> {
  const running = await commandsWith("in_progress");
  if (running.length === 0) return 0;

  const own = new Set((await ownAgents(deviceId)).map((agent) => agent._id));
  const interrupted = running.filter((command) => own.has(command.agent_id));
  for (const command of interrupted) {
    await sheetCall(["command_queue"], () =>
      commandQueueTable().update({ where: { _id: command._id }, data: { status: "failed", result: INTERRUPTED } }),
    );
    logger.warn("command was interrupted by the last shutdown", {
      agent_id: command.agent_id,
      command_id: command._id,
    });
  }
  return interrupted.length;
}
