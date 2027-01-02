import type { Goal, Task } from "@pcc/protocol";
import { expect, it } from "vitest";
import { initialState, type State } from "./state";
import { managerOf, memberState, teamLinks, teamRows } from "./team";

const task = (id: string, agent: string, status: Task["status"], ...depends_on: string[]) => ({ id, agent_id: agent, agent_name: agent, status, depends_on }) as unknown as Task;
const goal = (...tasks: Task[]) => ({ id: "g", manager_id: "boss", manager_name: "Boss", team: [{ id: "api", name: "api", role: "Server" }], tasks }) as unknown as Goal;
const online: State = { ...initialState, connection: "open" };

it("puts agents below those they wait for, each once", () => {
  const one = goal(task("T1", "api", "done"), task("T2", "ui", "running"), task("T3", "qa", "ready", "T1", "T2"), task("T4", "api", "ready", "T3"));
  const rows = teamRows(one);
  expect(rows.map((row) => row.map(({ id }) => id))).toEqual([["api", "ui"], ["qa"]]);
  expect(rows[0]![0]).toMatchObject({ role: "Server", tasks: [{ id: "T1" }, { id: "T4" }] });
  expect(teamLinks(one, rows)).toEqual([
    { from: "boss", to: "api", done: true },
    { from: "boss", to: "ui", done: true },
    { from: "api", to: "qa", done: true },
    { from: "ui", to: "qa", done: false },
  ]);
});

it("leaves out a row whose tasks all belong to agents further up", () => {
  const one = goal(task("T1", "api", "ready"), task("T2", "api", "ready", "T1"), task("T3", "ui", "ready", "T2"));
  expect(teamRows(one).map((row) => row.map(({ id }) => id))).toEqual([["api"], ["ui"]]);
});

it("says what matters most about an agent, and nothing it can't know", () => {
  const one = goal(task("T1", "api", "done"), task("T2", "api", "stopped"), task("T3", "ui", "done"));
  const [api, ui] = teamRows(one)[0]!;
  expect(memberState(online, one, api!)).toBe("blocked");
  expect(memberState(online, one, ui!)).toBe("done");
  expect(memberState(online, one, managerOf(one))).toBe("idle");
  expect(memberState({ ...online, connection: "lost" }, one, ui!)).toBe("unknown");
});
