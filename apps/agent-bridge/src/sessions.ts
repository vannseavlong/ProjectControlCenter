import { stateFile } from "./state-file";

/**
 * Claude session per agent, kept on this computer: a session only exists where it was created, and
 * writing it to the `agents` row could overwrite an edit made in the portal at the same moment.
 */
const sessions = stateFile<Record<string, string>>("sessions.json", {});

export const getSession = (agentId: string): string | undefined => sessions.read()[agentId];

export const saveSession = (agentId: string, sessionId: string): void =>
  sessions.write({ ...sessions.read(), [agentId]: sessionId });
