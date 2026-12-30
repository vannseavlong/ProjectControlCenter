import { agentsTable, commandQueueTable, prefetchTabs, runSignalsTable } from "@pcc/db";
import type { Agent, Command, CommandStatus, RunSignal } from "@pcc/types";
import { logger } from "./logger";
import { sheetCall } from "./sheet-call";

export const INTERRUPTED =
  "Interrupted: agent-bridge stopped or lost its connection during this, so it may be partly done. It was not repeated. " +
  "Check the project, then send a new message to continue.";

// A request that ran into the time limit can still reach the sheet later, and undo a newer status. The
// runtime repairs that from its own record of the run, see `Runtime.repair`.
const ownAgents = (deviceId: string): Promise<Agent[]> =>
  sheetCall(["agents"], () => agentsTable().findMany({ where: { device_id: deviceId } }));
const commandsWith = (status: CommandStatus): Promise<Command[]> =>
  sheetCall(["command_queue"], () =>
    commandQueueTable().findMany({ where: { status }, orderBy: "_created_at", order: "asc" }),
  );

/**
 * Takes the oldest pending command of an active agent assigned to this computer that `canRun` accepts.
 *
 * The sheet has no atomic update: lsdb reads the tab, then writes the row back, so two bridges
 * claiming one command would both succeed. What makes this safe is that a command has exactly one
 * possible claimer: the computer its agent is assigned to, which runs one bridge (`acquireDeviceLock`).
 */
export async function claimNextPending(
  deviceId: string,
  canRun: (command: Command, agent: Agent) => boolean = () => true,
): Promise<{ command: Command; agent: Agent } | null> {
  const pending = await commandsWith("pending");
  if (pending.length === 0) return null; // The usual case: one sheet read per poll.

  const runnable = new Map((await ownAgents(deviceId)).filter((a) => a.status === "active").map((a) => [a._id, a]));
  const command = pending.find((c) => {
    const agent = runnable.get(c.agent_id);
    return agent !== undefined && canRun(c, agent);
  });
  if (!command) return null;

  const claimed = await sheetCall(["command_queue"], () =>
    commandQueueTable().update({
      where: { _id: command._id, status: "pending" },
      data: { status: "in_progress" },
    }),
  );
  if (claimed !== 1) return null;
  return { command: { ...command, status: "in_progress" }, agent: runnable.get(command.agent_id)! };
}

/**
 * Closes this computer's `in_progress` commands that this process does not know: an earlier one was cut
 * off during them. They are reported, not repeated, because half-done work may not be safe to do
 * twice. Other computers' commands are left alone. Costs no extra read before a claim, lsdb shares it.
 */
export async function failInterrupted(
  deviceId: string,
  isKnown: (commandId: string) => boolean,
  /** Commands of other computers, filled here. Looking them up again on every poll would cost a read each. */
  foreign: Set<string> = new Set(),
): Promise<number> {
  const running = (await commandsWith("in_progress")).filter(({ _id }) => !foreign.has(_id) && !isKnown(_id));
  if (running.length === 0) return 0;

  const own = new Set((await ownAgents(deviceId)).map((agent) => agent._id));
  for (const command of running) if (!own.has(command.agent_id)) foreign.add(command._id);
  const interrupted = running.filter((command) => own.has(command.agent_id) && !isKnown(command._id));
  for (const command of interrupted) {
    await sheetCall(["command_queue"], () =>
      commandQueueTable().update({
        where: { _id: command._id, status: "in_progress" },
        data: { status: "failed", result: INTERRUPTED },
      }),
    );
    logger.warn("command was interrupted by the last shutdown", {
      agent_id: command.agent_id,
      command_id: command._id,
    });
  }
  return interrupted.length;
}

/** The owner's answers from the portal. Read again on every poll, so handling one twice must be harmless. */
export async function readSignals(deviceId: string): Promise<RunSignal[]> {
  const tabs = ["run_signals", "command_queue"]; // The poll needs the second one right after.
  await sheetCall(tabs, () => prefetchTabs(tabs));
  return sheetCall(["run_signals"], () => runSignalsTable().findMany({ where: { device_id: deviceId } }));
}
