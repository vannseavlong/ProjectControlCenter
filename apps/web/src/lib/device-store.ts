import { commandQueueTable, devicesTable, isTabMissing } from "@pcc/db";
import type { Agent, Command, Device } from "@pcc/types";
import { isOnline, isWorking } from "./devices";

export async function findDevice(deviceId: string): Promise<Device | null> {
  try {
    return await devicesTable().findOne({ where: { device_id: deviceId } });
  } catch (err) {
    if (isTabMissing(err, "devices")) return null;
    throw err;
  }
}

export const isKnownDevice = async (deviceId: string): Promise<boolean> => (await findDevice(deviceId)) !== null;

/** The computer that is working for this agent right now, or null. An offline one doesn't count. */
async function workingDevice(agent: Agent, commands: Command[]): Promise<Device | null> {
  if (!agent.device_id) return null;
  const device = await findDevice(agent.device_id);
  if (!device || !isOnline(device, Date.now())) return null;
  const working =
    commands.some((command) => command.status === "in_progress") || isWorking(device.agent_activity?.[agent._id]);
  return working ? device : null;
}

async function closeCommands(commands: Command[], result: string): Promise<void> {
  for (const command of commands) {
    await commandQueueTable().update({ where: { _id: command._id }, data: { status: "failed", result } });
  }
}

const busy = (agent: Agent, device: Device): Problem => ({
  status: 409,
  message:
    device.agent_activity?.[agent._id]?.state === "waiting"
      ? `${agent.agent_name} is waiting for your answer on ${device.name}. Answer or stop it first.`
      : `${agent.agent_name} is working on ${device.name}. Wait until it is done.`,
});

interface Problem {
  status: number;
  message: string;
}

/**
 * Whether the agent may move to another computer. While its current one is online and working for
 * it, no: both could then work on the project. If that computer is offline its unfinished command is
 * closed here, because no other bridge would ever pick it up.
 */
export async function checkDeviceChange(agent: Agent, deviceId: string): Promise<Problem | null> {
  if (!(await isKnownDevice(deviceId))) return { status: 400, message: "device_id must be a connected computer" };
  const running = await commandQueueTable().findMany({ where: { agent_id: agent._id, status: "in_progress" } });
  const device = await workingDevice(agent, running);
  if (device) return busy(agent, device);
  await closeCommands(
    running,
    "Its computer went offline during this, and the agent was moved. It may be partly done there.",
  );
  return null;
}

/** Closes what a deleted agent left unfinished: no bridge takes commands of an agent that is gone. */
export async function prepareAgentDelete(agent: Agent): Promise<Problem | null> {
  const commands = await commandQueueTable().findMany({ where: { agent_id: agent._id } });
  const open = commands.filter((command) => command.status === "pending" || command.status === "in_progress");
  const device = await workingDevice(agent, open);
  if (device) return busy(agent, device);
  await closeCommands(open, "The agent was deleted before this was finished.");
  return null;
}
