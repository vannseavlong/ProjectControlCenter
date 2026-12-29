import type { Agent, Device } from "@pcc/types";
import { expect, it } from "vitest";
import { agentWorkState, isOnline, lastActive } from "./devices";

const NOW = Date.parse("2026-12-29T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const device = (over: Partial<Device> = {}) =>
  ({ device_id: "d1", name: "MacBook", platform: "darwin", last_seen: ago(20_000), agent_activity: null, ...over }) as Device;
const agent = (over: Partial<Agent> = {}) => ({ _id: "a1", device_id: "d1", status: "active", ...over }) as Agent;
const running = { a1: { state: "running" as const, at: ago(5_000) } };

it("counts a computer as online for 90 seconds, also with a clock slightly ahead", () => {
  expect(isOnline(device({ last_seen: ago(90_000) }), NOW)).toBe(true);
  expect(isOnline(device({ last_seen: ago(91_000) }), NOW)).toBe(false);
  expect(isOnline(device({ last_seen: ago(-30_000) }), NOW)).toBe(true);
  expect(isOnline(device({ last_seen: "" }), NOW)).toBe(false);
  expect(isOnline(device({ last_seen: "soon" }), NOW)).toBe(false);
});

it("shows what the agent is doing", () => {
  expect(agentWorkState(agent(), [device()], NOW).label).toBe("Ready on MacBook");
  expect(agentWorkState(agent(), [device({ agent_activity: running })], NOW).label).toBe("Running on MacBook");
  const needsYou = { a1: { state: "needs_you" as const, at: ago(0) } };
  expect(agentWorkState(agent(), [device({ agent_activity: needsYou })], NOW).label).toBe("Needs you");
});

it("does not call a paused agent ready, but shows a run that is still going", () => {
  const paused = agent({ status: "paused" });
  expect(agentWorkState(paused, [device()], NOW)).toEqual({ label: "Takes no messages", tone: "unknown" });
  expect(agentWorkState(paused, [device({ agent_activity: running })], NOW).label).toBe("Running on MacBook");
});

it("claims nothing it cannot know", () => {
  const offline = device({ last_seen: ago(3 * 3_600_000), agent_activity: running });
  expect(agentWorkState(agent(), [offline], NOW)).toEqual({ label: "MacBook offline, seen 3h ago", tone: "unknown" });
  expect(agentWorkState(agent(), undefined, NOW).label).toBe("Status unknown");
  expect(agentWorkState(agent({ device_id: null }), [device()], NOW).label).toBe("No computer chosen");
  expect(agentWorkState(agent({ device_id: "gone" }), [device()], NOW).label).toBe("Computer not found");
});

it("uses the later activity time", () => {
  const reported = [device({ agent_activity: running })];
  expect(lastActive(agent({ last_active: ago(60_000) }), reported)).toBe(running.a1.at);
  expect(lastActive(agent({ last_active: ago(0) }), reported)).toBe(ago(0));
  expect(lastActive(agent(), [device()])).toBeUndefined();
});
