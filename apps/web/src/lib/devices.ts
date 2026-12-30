import type { Agent, AgentActivity, Device } from "@pcc/types";
import { formatRelativeTime } from "./format";

/** The bridge reports every 30 s (`heartbeatMs` in apps/agent-bridge), so this is three missed reports. */
export const DEVICE_ONLINE_MS = 90_000;

export function isOnline(device: Pick<Device, "last_seen">, now: number): boolean {
  if (!device.last_seen) return false;
  // Symmetric, so a laptop clock that is slightly ahead doesn't count as offline.
  return Math.abs(now - new Date(device.last_seen).getTime()) <= DEVICE_ONLINE_MS;
}

const PLATFORM_LABELS: Record<string, string> = { darwin: "macOS", win32: "Windows", linux: "Linux", wsl: "Windows (WSL)" };
export const devicePlatformLabel = (platform: string): string => PLATFORM_LABELS[platform] ?? platform;

/** A run that stands still for an answer is not over: its command and project folder stay in use. */
export const isWorking = (activity: AgentActivity | undefined): activity is AgentActivity =>
  activity?.state === "running" || activity?.state === "waiting";

export interface CurrentRun {
  device: Device;
  activity: AgentActivity;
  /** False: this is what the computer said last, and it may have changed since. */
  online: boolean;
}

/** The run the agent's computer reported last, or null when it reported none. */
export function currentRun(
  agent: Pick<Agent, "_id" | "device_id">,
  devices: Device[] | undefined,
  now: number,
): CurrentRun | null {
  const device = agent.device_id ? devices?.find((d) => d.device_id === agent.device_id) : undefined;
  const activity = device?.agent_activity?.[agent._id];
  return device && isWorking(activity) ? { device, activity, online: isOnline(device, now) } : null;
}

export const isWorkingNow = (agentId: string, devices: Device[], now: number): boolean =>
  devices.some((device) => isOnline(device, now) && isWorking(device.agent_activity?.[agentId]));

/** As often as a computer reports. */
const IDLE_REFETCH_MS = 30_000;
/** As often as a computer looks for answers. Each load is one of the 60 sheet reads a minute that everything shares. */
const WORKING_REFETCH_MS = 10_000;

export function devicesRefetchMs(devices: Device[] | undefined, now: number): number {
  const working = devices?.some((d) => isOnline(d, now) && Object.values(d.agent_activity ?? {}).some(isWorking));
  return working ? WORKING_REFETCH_MS : IDLE_REFETCH_MS;
}

export interface AgentWorkState {
  label: string;
  tone: "up" | "down" | "sleeping" | "unknown";
}

/**
 * What the agent is doing right now, as far as its computer has told us. `devices` is undefined
 * while loading or after a failed load, and then nothing is claimed.
 */
export function agentWorkState(
  agent: Pick<Agent, "_id" | "device_id" | "status">,
  devices: Device[] | undefined,
  now: number,
): AgentWorkState {
  if (!devices) return { label: "Status unknown", tone: "unknown" };
  if (!agent.device_id) return { label: "No computer chosen", tone: "unknown" };
  const device = devices.find((d) => d.device_id === agent.device_id);
  if (!device) return { label: "Computer not found", tone: "unknown" };
  if (!isOnline(device, now)) {
    return { label: `${device.name} offline, seen ${formatRelativeTime(device.last_seen, now)}`, tone: "unknown" };
  }
  const activity = device.agent_activity?.[agent._id];
  // A run that started before the pause goes on, and can still need an answer.
  if (!isWorking(activity) && agent.status !== "active") return { label: "Takes no messages", tone: "unknown" };
  switch (activity?.state) {
    case "running":
      return { label: `Running on ${device.name}`, tone: "up" };
    case "waiting":
      return { label: "Waiting for your answer", tone: "sleeping" };
    case "needs_you":
      return { label: "Needs you", tone: "sleeping" };
    default:
      return { label: `Ready on ${device.name}`, tone: "up" };
  }
}

/** The later of the portal's own time and the computer's report. */
export function lastActive(agent: Agent, devices: Device[] | undefined): string | undefined {
  const reported = devices?.find((d) => d.device_id === agent.device_id)?.agent_activity?.[agent._id]?.at;
  if (!reported) return agent.last_active;
  if (!agent.last_active) return reported;
  return new Date(reported) > new Date(agent.last_active) ? reported : agent.last_active;
}
