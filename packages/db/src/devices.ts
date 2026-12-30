import agentsSchema from "../schemas/admin/agents";
import devicesSchema from "../schemas/admin/devices";
import runSignalsSchema from "../schemas/admin/run_signals";
import { getAdminContext } from "./adapter";

/** Adds the columns the `agents` tab does not have yet. Additive: rows and existing columns stay. */
export async function addMissingAgentColumns(): Promise<void> {
  await getAdminContext().syncSchema(agentsSchema);
}

/** Adds the `devices` and `run_signals` tabs, and the agent columns that point to a computer. Additive, safe to repeat. */
export async function prepareDeviceTables(): Promise<void> {
  await getAdminContext().syncSchema(devicesSchema);
  await getAdminContext().syncSchema(runSignalsSchema);
  await addMissingAgentColumns();
}
