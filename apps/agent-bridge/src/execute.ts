import { agentsTable, dropPendingReads } from "@pcc/db";
import type { Agent, Command, CommandStatus } from "@pcc/types";
import { runClaudeCommand } from "./claude-cli";
import { config } from "./config";
import { logger } from "./logger";
import { settle } from "./outbox";
import type { Presence } from "./presence";
import { getSession, saveSession } from "./sessions";
import { sheetCall } from "./sheet-call";

/** The brief is repeated every time: a stored session can turn out to be gone, and then it is all the agent has. */
function buildPrompt(agent: Agent, instruction: string): string {
  const parts: string[] = [];
  if (agent.brief?.trim()) {
    parts.push(
      `You are "${agent.agent_name}", a Claude Code agent assigned to this project. Your standing brief:\n${agent.brief.trim()}`,
    );
  }
  parts.push(`Instruction:\n${instruction}`);
  return parts.join("\n\n");
}

function truncateResult(text: string): string {
  if (text.length <= config.maxResultLength) return text;
  return `${text.slice(0, config.maxResultLength)}\n\n[agent-bridge truncated ${text.length - config.maxResultLength} characters — Sheets cells have a ~50,000 character limit]`;
}

const MAX_BLOCKED_SHOWN = 10;

/** After truncation, so a long answer can't push the part that needs the owner out of sight. */
function blockedNote(blocked: string[]): string {
  if (blocked.length === 0) return "";
  const shown = blocked.slice(0, MAX_BLOCKED_SHOWN).map((action) => `- ${action}`);
  if (blocked.length > MAX_BLOCKED_SHOWN) shown.push(`- and ${blocked.length - MAX_BLOCKED_SHOWN} more`);
  return `\n\n**Needs you.** Not done, because this agent may not do it on its own:\n${shown.join("\n")}`;
}

/**
 * Runs one claimed command. Never throws: whatever happens, the command gets an outcome, or it would
 * stay "in progress". Never writes the `agents` row: the portal edits it, and lsdb writes whole
 * rows, so one of two simultaneous changes would be lost.
 */
export async function executeCommand(command: Command, deviceId: string, presence: Presence): Promise<void> {
  const commandId = command._id;
  const logFields = { agent_id: command.agent_id, command_id: commandId };

  let agent: Agent | null;
  try {
    // The claim just read this tab. Read it again, so a pause or withdrawn access counts right away.
    dropPendingReads("agents");
    agent = await sheetCall(["agents"], () => agentsTable().findOne({ where: { _id: command.agent_id } }));
  } catch (err) {
    logger.warn("could not read the agent, releasing command back to pending", { ...logFields, error: message(err) });
    await settle(commandId, { status: "pending" });
    return;
  }
  if (!agent) {
    logger.error("agent no longer exists, marking command failed", logFields);
    await settle(commandId, { status: "failed", result: `Agent ${command.agent_id} no longer exists.` });
    return;
  }
  if (agent.status !== "active" || agent.device_id !== deviceId) {
    logger.warn("agent was paused or moved, releasing command back to pending", {
      ...logFields,
      agent_status: agent.status,
    });
    await settle(commandId, { status: "pending" });
    return;
  }

  const agentId = agent._id;
  const fullAccess = agent.full_access === true;
  logger.info("executing command", { ...logFields, local_project_path: agent.local_project_path, full_access: fullAccess });
  // Not awaited: showing the status must not delay the work.
  void presence.setAgent(agentId, "running");

  try {
    const result = await runClaudeCommand({
      cwd: agent.local_project_path,
      prompt: buildPrompt(agent, command.instruction),
      resumeSessionId: getSession(agentId) ?? agent.claude_session_id ?? undefined,
      fullAccess,
      onSession: (sessionId) => saveSession(agentId, sessionId),
    });
    const status: CommandStatus = result.success ? "done" : "failed";
    await settle(commandId, { status, result: truncateResult(result.text) + blockedNote(result.blocked) });
    void presence.setAgent(agentId, result.success && result.blocked.length === 0 ? "idle" : "needs_you");
    logger.info("command finished", {
      ...logFields,
      status,
      timed_out: result.timedOut,
      blocked_actions: result.blocked.length,
      exit_code: result.exitCode,
      session_cost_usd: result.totalCostUsd,
    });
  } catch (err) {
    logger.error("command could not be run", { ...logFields, error: message(err) });
    await settle(commandId, { status: "failed", result: `Could not run this: ${message(err)}` });
    void presence.setAgent(agentId, "needs_you");
  }
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));
