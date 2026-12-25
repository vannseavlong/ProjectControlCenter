import projectsSchema from "../schemas/admin/projects";
import { getAdminContext } from "./adapter";

/**
 * Adds columns the `projects` tab does not have yet, after the existing ones. Limited to this one
 * table and additive: rows and existing columns stay as they are.
 */
export async function addMissingProjectColumns(): Promise<void> {
  await getAdminContext().syncSchema(projectsSchema);
}
