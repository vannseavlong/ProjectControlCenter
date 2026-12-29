import { addMissingAgentColumns, agentsTable } from "@pcc/db";
import { isKnownDevice } from "@/lib/device-store";
import { apiError, apiOk, withApiErrorHandling } from "@/lib/api-response";

export async function GET() {
  return withApiErrorHandling(async () => {
    const agents = await agentsTable().findMany({ orderBy: "agent_name", order: "asc" });
    return apiOk({ agents });
  });
}

export async function POST(request: Request) {
  return withApiErrorHandling(async () => {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) {
      return apiError(400, "Request body must be JSON");
    }

    const { agent_name, assigned_project_id, local_project_path, brief, voice_uri, voice_name, device_id, full_access } = body;

    if (typeof agent_name !== "string" || agent_name.trim().length === 0) {
      return apiError(400, "agent_name is required");
    }
    if (typeof assigned_project_id !== "string" || assigned_project_id.trim().length === 0) {
      return apiError(400, "assigned_project_id is required");
    }
    if (typeof local_project_path !== "string" || local_project_path.trim().length === 0) {
      return apiError(400, "local_project_path is required");
    }

    if (device_id !== undefined && (typeof device_id !== "string" || !(await isKnownDevice(device_id)))) {
      return apiError(400, "device_id must be a connected computer");
    }
    if (full_access !== undefined && typeof full_access !== "boolean") {
      return apiError(400, "full_access must be true or false");
    }
    if (device_id !== undefined || full_access !== undefined) await addMissingAgentColumns();

    const agent = await agentsTable().create({
      agent_name,
      assigned_project_id,
      local_project_path,
      brief: typeof brief === "string" ? brief : undefined,
      voice_uri: typeof voice_uri === "string" ? voice_uri : undefined,
      voice_name: typeof voice_name === "string" ? voice_name : undefined,
      device_id,
      full_access,
      status: "active",
    });

    return apiOk({ agent }, 201);
  });
}
