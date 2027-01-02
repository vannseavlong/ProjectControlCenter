import type { AgentMode, GoalMode } from "@pcc/protocol";

export const AGENT_MODES: readonly AgentMode[] = ["manual", "accept_edits", "plan", "auto"];
/** A goal is planned before anything starts, so it needs no mode for that. */
export const GOAL_MODES: readonly GoalMode[] = ["manual", "accept_edits", "auto"];
