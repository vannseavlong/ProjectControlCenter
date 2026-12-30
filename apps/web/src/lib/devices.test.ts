import type { Agent, Device } from "@pcc/types";
import { expect, it } from "vitest";
import { agentWorkState, currentRun, devicesRefetchMs, isOnline, isWorkingNow, lastActive } from "./devices";

const NOW = Date.parse("2026-12-29T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const device = (over: Partial<Device> = {}) =>
  ({ device_id: "d1", name: "MacBook", platform: "darwin", last_seen: ago(20_000), agent_activity: null, ...over }) as Device;
const agent = (over: Partial<Agent> = {}) => ({ _id: "a1", device_id: "d1", status: "active", ...over }) as Agent;
const waiting = { a1: { state: "waiting" as const, at: ago(5_000), command_id: "c1" } };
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

it("shows an agent that waits for an answer, also when paused, but not from an offline computer", () => {
  const expected = { label: "Waiting for your answer", tone: "sleeping" };
  const online = device({ agent_activity: waiting });
  expect(agentWorkState(agent(), [online], NOW)).toEqual(expected);
  expect(agentWorkState(agent({ status: "paused" }), [online], NOW)).toEqual(expected);
  const offline = device({ agent_activity: waiting, last_seen: ago(3 * 3_600_000) });
  expect(agentWorkState(agent(), [offline], NOW).label).toBe("MacBook offline, seen 3h ago");
  expect(currentRun(agent(), [offline], NOW)).toMatchObject({ online: false, activity: waiting.a1 });
  expect(isWorkingNow("a1", [offline], NOW)).toBe(false);
  expect(isWorkingNow("a1", [online], NOW)).toBe(true);
});

it("has a current run only while the agent runs or waits on its own computer", () => {
  const online = device({ agent_activity: running });
  expect(currentRun(agent(), [online], NOW)).toMatchObject({ online: true, activity: running.a1 });
  expect(currentRun(agent({ device_id: "d2" }), [online, device({ device_id: "d2" })], NOW)).toBeNull();
  expect(currentRun(agent(), [device({ agent_activity: { a1: { state: "needs_you", at: ago(0) } } })], NOW)).toBeNull();
  expect(currentRun(agent({ device_id: null }), [online], NOW)).toBeNull();
  expect(currentRun(agent(), undefined, NOW)).toBeNull();
});

it("loads computers faster only while an online one works", () => {
  expect(devicesRefetchMs(undefined, NOW)).toBe(30_000);
  expect(devicesRefetchMs([device()], NOW)).toBe(30_000);
  expect(devicesRefetchMs([device(), device({ agent_activity: waiting })], NOW)).toBe(10_000);
  expect(devicesRefetchMs([device({ agent_activity: running })], NOW)).toBe(10_000);
  expect(devicesRefetchMs([device({ agent_activity: running, last_seen: ago(600_000) })], NOW)).toBe(30_000);
});
