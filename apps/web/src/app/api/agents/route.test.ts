import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET as DEVICES } from "@/app/api/devices/route";
import { createFakeSheet } from "@/test/fake-sheet";
import { POST as MESSAGE } from "./[id]/message/route";
import { DELETE, PATCH } from "./[id]/route";
import { POST } from "./route";

const { tabs, install } = createFakeSheet();
/** The production header before this change, plus a column the owner added by hand. */
const OLD_HEADER = ["_id", "agent_name", "assigned_project_id", "local_project_path", "brief", "status", "last_active", "_created_at", "_updated_at", "my notes"];
const DEVICES_HEADER = ["_id", "device_id", "name", "platform", "last_seen", "agent_activity", "_created_at", "_updated_at"];

const request = (body: unknown) => new Request("http://localhost", { method: "POST", body: JSON.stringify(body) });
const context = (id: string) => ({ params: Promise.resolve({ id }) });
const read = async (response: Response) => ({ status: response.status, body: await response.json() });
const patch = async (id: string, body: unknown) => read(await PATCH(request(body), context(id)));
const send = async (id: string) => read(await MESSAGE(request({ message: "hi" }), context(id)));

const addDevice = (id: string, secondsAgo: number) =>
  tabs.get("devices")!.push([id, id, id, "darwin", new Date(Date.now() - secondsAgo * 1000).toISOString(), "", "", ""]);
const addRunning = (id: string, agent: string) => tabs.get("command_queue")!.push([id, agent, "x", "in_progress", "", "", ""]);
const cell = (tab: string, id: string, column: string) => {
  const [header, ...rows] = tabs.get(tab)!;
  return rows.find((row) => row[0] === id)![header!.indexOf(column)];
};

beforeEach(() => {
  install();
  tabs.clear();
  tabs.set("projects", [["_id", "project_name"], ["p1", "Shop"]]);
  tabs.set("agents", [[...OLD_HEADER], ["a1", "Backend", "p1", "/code", "brief", "active", "", "", "", "keep me"]]);
  tabs.set("command_queue", [["_id", "agent_id", "instruction", "status", "result", "_created_at", "_updated_at"]]);
  tabs.set("devices", [[...DEVICES_HEADER]]);
  addDevice("mac", 10);
  addDevice("windows", 10);
});
afterEach(() => vi.unstubAllEnvs());

it("lists computers, and none before the tab exists", async () => {
  expect((await read(await DEVICES())).body.devices).toHaveLength(2);
  tabs.delete("devices");
  tabs.get("command_queue")!.push(["c1", "a1", "x", "pending", "", "", ""], ["c2", "a1", "x", "done", "", "", ""]);
  expect(await read(await DEVICES())).toEqual({ status: 200, body: { devices: [], waiting: { a1: 1 } } });
});

it("deletes an agent only when it is not working, and closes its waiting messages", async () => {
  await patch("a1", { device_id: "mac" });
  addRunning("c1", "a1");
  tabs.get("command_queue")!.push(["c2", "a1", "x", "pending", "", "", ""]);
  expect((await DELETE(request({}), context("a1"))).status).toBe(409);
  tabs.get("command_queue")!.find((row) => row[0] === "c1")![3] = "done";
  expect((await DELETE(request({}), context("a1"))).status).toBe(200);
  expect(cell("command_queue", "c1", "status")).toBe("done");
  expect(cell("command_queue", "c2", "status")).toBe("failed");
  expect(tabs.get("agents")).toHaveLength(1);
});

it("refuses a message until the agent has a computer, then queues it", async () => {
  expect((await send("a1")).status).toBe(409);
  expect(tabs.get("command_queue")).toHaveLength(1);
  expect((await patch("a1", { device_id: "mac" })).body.agent.device_id).toBe("mac");
  expect(cell("agents", "a1", "my notes")).toBe("keep me");
  expect((await send("a1")).status).toBe(200);
  expect(tabs.get("command_queue")).toHaveLength(2);
});

it("refuses unknown computers and wrong values", async () => {
  for (const body of [{ device_id: "nope" }, { device_id: 5 }, { device_id: "" }, { full_access: "yes" }]) {
    expect((await patch("a1", body)).status).toBe(400);
  }
  expect(tabs.get("agents")![0]).toEqual(OLD_HEADER);
});

it("keeps an agent on its computer while it works there", async () => {
  await patch("a1", { device_id: "mac" });
  addRunning("c1", "a1");
  const { status, body } = await patch("a1", { device_id: "windows" });
  expect(status).toBe(409);
  expect(body.error).toMatch(/working on mac/);
  expect((await patch("a1", { device_id: "mac", brief: "new" })).status).toBe(200);
  expect(cell("command_queue", "c1", "status")).toBe("in_progress");
});

it("lets an agent leave an offline computer and closes what was running there", async () => {
  addDevice("old", 600);
  await patch("a1", { device_id: "old" });
  addRunning("c1", "a1");
  addRunning("c2", "someone-else");
  expect((await patch("a1", { device_id: "windows" })).status).toBe(200);
  expect(cell("command_queue", "c1", "status")).toBe("failed");
  expect(cell("command_queue", "c2", "status")).toBe("in_progress");
});

it("hires an agent with a computer, without full access unless asked", async () => {
  const input = { agent_name: "QA", assigned_project_id: "p1", local_project_path: "/code", device_id: "mac" };
  const { status, body } = await read(await POST(request(input)));
  expect(status).toBe(201);
  expect(cell("agents", body.agent._id, "device_id")).toBe("mac");
  expect(cell("agents", body.agent._id, "full_access")).toBe("");
  expect((await read(await POST(request({ ...input, full_access: true })))).body.agent.full_access).toBe(true);
  expect((await read(await POST(request({ ...input, device_id: "nope" })))).status).toBe(400);
});
