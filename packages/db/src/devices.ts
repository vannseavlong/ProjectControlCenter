import agentsSchema from "../schemas/admin/agents";
import devicesSchema from "../schemas/admin/devices";
import { getAdminContext } from "./adapter";

/** Adds the columns the `agents` tab does not have yet. Additive: rows and existing columns stay. */
export async function addMissingAgentColumns(): Promise<void> {
  await getAdminContext().syncSchema(agentsSchema);
}

/** Adds the `devices` tab, and the agent columns that point to it. Additive, safe to repeat. */
export async function prepareDeviceTables(): Promise<void> {
  await getAdminContext().syncSchema(devicesSchema);
  await addMissingAgentColumns();
}
