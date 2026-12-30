import type { AgentActivity } from "@pcc/types";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DELETE, PATCH } from "@/app/api/agents/[id]/route";
import { createFakeSheet } from "@/test/fake-sheet";
import { POST } from "./route";

const { tabs, calls, install } = createFakeSheet();
const SIGNALS_HEADER = ["_id", "signal_id", "device_id", "kind", "target_id", "_created_at", "_updated_at"];

const request = (body: unknown) => new Request("http://localhost", { method: "POST", body: JSON.stringify(body) });
const context = { params: Promise.resolve({ id: "a1" }) };

async function send(kind: unknown, target_id: unknown, agent_id: unknown = "a1") {
  const response = await POST(request({ agent_id, kind, target_id }));
  return { status: response.status, body: await response.json() };
}

function setDevice(activity: AgentActivity | null, secondsAgo = 10) {
  const lastSeen = new Date(Date.now() - secondsAgo * 1000).toISOString();
  tabs.set("devices", [
    ["_id", "device_id", "name", "platform", "last_seen", "agent_activity", "_created_at", "_updated_at"],
    ["d1", "mac", "MacBook", "darwin", lastSeen, activity ? JSON.stringify({ a1: activity }) : "", "", ""],
    ["d2", "windows", "PC", "win32", lastSeen, "", "", ""],
  ]);
}

const at = "2026-12-29T12:00:00Z";
const WAITING: AgentActivity = {
  state: "waiting",
  at,
  command_id: "c1",
  approvals: [
    { id: "ok", tool: "Bash", detail: "git push", at },
    { id: "long", tool: "Bash", detail: "echo", cut: true, at },
  ],
};
const signals = () => (tabs.get("run_signals") ?? []).slice(1).map((row) => row.slice(2, 5));

beforeEach(() => {
  install();
  tabs.clear();
  calls.length = 0;
  tabs.set("agents", [
    ["_id", "agent_name", "assigned_project_id", "local_project_path", "status", "device_id"],
    ["a1", "Backend", "p1", "/code", "active", "mac"],
    ["a2", "Homeless", "p1", "/code", "active", ""],
  ]);
  tabs.set("command_queue", [["_id", "agent_id", "instruction", "status", "result", "_created_at", "_updated_at"]]);
  tabs.set("run_signals", [[...SIGNALS_HEADER]]);
  setDevice(WAITING);
});
afterEach(() => vi.unstubAllEnvs());

it("adds one row for the agent's computer and changes nothing else", async () => {
  const { status, body } = await send("allow", "ok");
  expect(status).toBe(201);
  expect(body.signal).toMatchObject({ device_id: "mac", kind: "allow", target_id: "ok" });
  expect(signals()).toEqual([["mac", "allow", "ok"]]);
  expect(calls.filter((call) => !call.startsWith("read"))).toEqual(["append run_signals"]);
});

it("refuses malformed requests", async () => {
  expect((await POST(new Request("http://localhost", { method: "POST", body: "no" }))).status).toBe(400);
  for (const [kind, target, agent] of [["yes", "ok", "a1"], [["allow"], "ok", "a1"], ["allow", "", "a1"], ["allow", 5, "a1"], ["allow", "ok", null]]) {
    expect((await send(kind, target, agent)).status).toBe(400);
  }
  expect(signals()).toEqual([]);
});

it("refuses what is not open on an online computer", async () => {
  expect((await send("allow", "ok", "nobody")).status).toBe(404);
  expect((await send("allow", "ok", "a2")).status).toBe(409);
  expect((await send("allow", "other")).status).toBe(409);
  expect((await send("stop", "ok")).status).toBe(409);
  setDevice({ state: "running", at, command_id: "c1" });
  expect((await send("allow", "ok")).status).toBe(409);
  setDevice({ state: "idle", at, command_id: "c1" });
  expect((await send("stop", "c1")).status).toBe(409);
  setDevice(null);
  expect((await send("deny", "ok")).status).toBe(409);
  setDevice(WAITING, 600);
  expect((await send("allow", "ok")).body.error).toMatch(/MacBook is offline/);
  expect(signals()).toEqual([]);
});

it("does not allow what was not shown in full, but denies it", async () => {
  expect((await send("allow", "long")).status).toBe(409);
  expect((await send("deny", "long")).status).toBe(201);
});

it("keeps the first answer and does not repeat it", async () => {
  expect((await send("deny", "ok")).status).toBe(201);
  expect((await send("deny", "ok")).status).toBe(200);
  const { status, body } = await send("allow", "ok");
  expect(status).toBe(409);
  expect(body.error).toMatch(/already answered this with "deny"/);
  expect(signals()).toEqual([["mac", "deny", "ok"]]);
});

it("stops a run that works or waits, once", async () => {
  expect((await send("stop", "c1")).status).toBe(201);
  setDevice({ state: "running", at, command_id: "c1" });
  expect((await send("stop", "c1")).status).toBe(200);
  expect(signals()).toEqual([["mac", "stop", "c1"]]);
});

it("creates the tab when no bridge has", async () => {
  tabs.delete("run_signals");
  expect((await send("allow", "ok")).status).toBe(201);
  expect(signals()).toHaveLength(1);
  expect((await send("allow", "ok")).status).toBe(200);
});

it("does not move or delete an agent that waits, even before its command says so", async () => {
  const move = await PATCH(request({ device_id: "windows" }), context);
  expect(move.status).toBe(409);
  expect((await move.json()).error).toMatch(/waiting for your answer on MacBook/);
  expect((await DELETE(request({}), context)).status).toBe(409);
  // An offline computer can't answer any more, so it doesn't hold the agent.
  setDevice(WAITING, 600);
  expect((await PATCH(request({ device_id: "windows" }), context)).status).toBe(200);
});
