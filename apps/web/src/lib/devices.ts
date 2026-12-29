import type { Agent, Device } from "@pcc/types";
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
  const state = device.agent_activity?.[agent._id]?.state;
  // A run that started before the pause goes on, so "running" comes first.
  if (state !== "running" && agent.status !== "active") return { label: "Takes no messages", tone: "unknown" };
  switch (state) {
    case "running":
      return { label: `Running on ${device.name}`, tone: "up" };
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
