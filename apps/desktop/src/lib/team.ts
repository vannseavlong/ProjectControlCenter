import type { Goal, Run, Task } from "@pcc/protocol";
import type { StatusDotTone } from "@pcc/ui";
import { currentRun, isOver, taskColumns, type State } from "./state";

/** Ids of agents that exist for one goal only. Must match `TEAM_PREFIX` in apps/agent-bridge/src/goals.ts. */
const TEAM_PREFIX = "goal:";
export const isTeamId = (agentId: string): boolean => agentId.startsWith(TEAM_PREFIX);

export interface Member {
  id: string;
  name: string;
  role: string;
  isManager: boolean;
  tasks: Task[];
}

export type MemberState = "waiting" | "working" | "blocked" | "review" | "queued" | "proposed" | "done" | "idle" | "unknown";

export const MEMBER_LABEL: Record<MemberState, string> = {
  waiting: "Needs your answer",
  working: "Working",
  blocked: "Stopped",
  review: "In review",
  queued: "Waiting its turn",
  proposed: "Proposed",
  done: "Done",
  idle: "Ready",
  unknown: "Unknown",
};

export const MEMBER_TONE: Record<MemberState, StatusDotTone> = {
  waiting: "sleeping",
  working: "up",
  blocked: "down",
  review: "sleeping",
  queued: "unknown",
  proposed: "unknown",
  done: "up",
  idle: "unknown",
  unknown: "unknown",
};

export function managerOf(goal: Goal): Member {
  return { id: goal.manager_id, name: goal.manager_name, role: "Splits the goal, gives out the work and reviews it.", isManager: true, tasks: [] };
}

/** Who works on the goal, by what has to be done first. One row can work at the same time. The manager is not in it. */
export function teamRows(goal: Goal): Member[][] {
  const rows: Member[][] = [];
  const placed = new Set<string>();
  for (const [depth, column] of taskColumns(goal.tasks).entries()) {
    for (const { agent_id, agent_name } of column) {
      if (placed.has(agent_id)) continue;
      placed.add(agent_id);
      (rows[depth] ??= []).push({
        id: agent_id,
        name: agent_name,
        role: goal.team?.find(({ id }) => id === agent_id)?.role ?? "",
        isManager: false,
        tasks: goal.tasks.filter((task) => task.agent_id === agent_id),
      });
    }
  }
  return rows.filter((row) => row !== undefined); // A row can be empty when all of its tasks belong to agents further up.
}

/** Lines between members: who gives work to whom, and whose result someone waits for. `done`: the result is there. */
export function teamLinks(goal: Goal, rows: Member[][]): { from: string; to: string; done: boolean }[] {
  const links = new Map<string, { from: string; to: string; done: boolean }>();
  const rowOf = new Map(rows.flatMap((row, index) => row.map(({ id }) => [id, index] as const)));
  for (const member of rows.flat()) {
    const needs = member.tasks.flatMap(({ depends_on }) => goal.tasks.filter(({ id }) => depends_on.includes(id)));
    // Only downwards: an agent further up can also wait for someone below with a later task.
    const from = needs.filter(({ agent_id }) => rowOf.get(agent_id)! < rowOf.get(member.id)!);
    for (const task of from) {
      const key = `${task.agent_id} ${member.id}`;
      links.set(key, { from: task.agent_id, to: member.id, done: task.status === "done" && (links.get(key)?.done ?? true) });
    }
    if (from.length === 0) links.set(member.id, { from: goal.manager_id, to: member.id, done: member.tasks.some(({ status }) => status !== "draft") });
  }
  return [...links.values()];
}

export function memberRun(state: State, goal: Goal, member: Member): Run | undefined {
  if (member.isManager) return currentRun(state, goal.id, null);
  return Object.values(state.runs).find((run) => run.goal_id === goal.id && run.agent_id === member.id && run.task_id !== null && !isOver(run));
}

export function memberState(state: State, goal: Goal, member: Member): MemberState {
  if (state.connection !== "open") return "unknown";
  const run = memberRun(state, goal, member);
  if (run) return run.status === "waiting" ? "waiting" : "working";
  const has = (status: Task["status"]) => member.tasks.some((task) => task.status === status);
  if (has("stopped")) return "blocked";
  if (has("running")) return "working";
  if (has("review")) return "review";
  if (has("ready")) return "queued";
  if (has("draft")) return "proposed";
  return member.tasks.length > 0 && has("done") ? "done" : "idle";
}

/** Markdown signs mean nothing on a card. */
const withoutMarks = (text: string): string => text.replace(/\*\*|`|^#+ /gm, "");

/** The newest thing a run did or said, from what this app received. */
export function activityOf(state: State, runId: string, label: (tool: string) => string): string | null {
  const draft = state.drafts[runId];
  if (draft && draft !== "…") return withoutMarks(draft).slice(-160);
  const event = state.events[runId]?.findLast(({ event }) => event.type === "text" || event.type === "tool_use")?.event;
  if (event?.type === "text") return withoutMarks(event.text).slice(0, 160);
  if (event?.type === "tool_use") return `${label(event.tool)} ${event.tool.startsWith("mcp__pcc__") ? "" : event.detail}`.slice(0, 160);
  return null;
}
