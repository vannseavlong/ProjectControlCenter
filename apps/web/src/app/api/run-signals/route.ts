import { agentsTable, isTabMissing, prepareDeviceTables, runSignalsTable } from "@pcc/db";
import type { AgentActivity, RunSignal, RunSignalKind } from "@pcc/types";
import { apiError, apiOk, withApiErrorHandling } from "@/lib/api-response";
import { findDevice } from "@/lib/device-store";
import { isOnline, isWorking } from "@/lib/devices";

const KINDS: RunSignalKind[] = ["allow", "deny", "stop"];

const isText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

/** Why this can't be sent now, or null. */
function findProblem(activity: AgentActivity | undefined, kind: RunSignalKind, targetId: string): string | null {
  if (kind === "stop") {
    return isWorking(activity) && activity.command_id === targetId ? null : "The agent is no longer working on this message.";
  }
  const approval = activity?.state === "waiting" ? activity.approvals?.find(({ id }) => id === targetId) : undefined;
  if (!approval) return "The agent is no longer waiting for this answer.";
  if (kind === "allow" && approval.cut) {
    return "This is too long to show here in full, so it can only be allowed on the computer itself.";
  }
  return null;
}

/** Signals already sent for this target. Creates the tab if no bridge has done so yet. */
async function findSent(deviceId: string, targetId: string): Promise<RunSignal[]> {
  try {
    return await runSignalsTable().findMany({ where: { device_id: deviceId, target_id: targetId } });
  } catch (err) {
    if (!isTabMissing(err, "run_signals")) throw err;
    await prepareDeviceTables();
    return [];
  }
}

/**
 * Sends the owner's answer to a running agent. Only adds a row: the agent's computer reads it on its
 * next poll, and its `devices` row shows when it took effect.
 */
export async function POST(request: Request) {
  return withApiErrorHandling(async () => {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return apiError(400, "Request body must be JSON");

    const { agent_id, target_id } = body;
    const kind = KINDS.find((known) => known === body.kind);
    if (!isText(agent_id)) return apiError(400, "agent_id is required");
    if (!kind) return apiError(400, `kind must be one of: ${KINDS.join(", ")}`);
    if (!isText(target_id)) return apiError(400, "target_id is required");

    const agent = await agentsTable().findOne({ where: { _id: agent_id } });
    if (!agent) return apiError(404, `No agent with id ${agent_id}`);
    const device = agent.device_id ? await findDevice(agent.device_id) : null;
    if (!device) return apiError(409, `${agent.agent_name} has no connected computer.`);
    if (!isOnline(device, Date.now())) return apiError(409, `${device.name} is offline, so it can't receive this.`);
    const problem = findProblem(device.agent_activity?.[agent._id], kind, target_id);
    if (problem) return apiError(409, problem);

    const sent = (await findSent(device.device_id, target_id)).filter((signal) => (signal.kind === "stop") === (kind === "stop"));
    const other = sent.find((signal) => signal.kind !== kind);
    if (other) return apiError(409, `You already answered this with "${other.kind}".`);
    if (sent[0]) return apiOk({ signal: sent[0] });

    const signal = await runSignalsTable().create({
      signal_id: crypto.randomUUID(),
      device_id: device.device_id,
      kind,
      target_id,
    });
    return apiOk({ signal }, 201);
  });
}
