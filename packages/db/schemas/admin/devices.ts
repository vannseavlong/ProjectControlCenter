import { defineTable, string, date, json } from "longcelot-sheet-db";

// One row per computer running agent-bridge. lsdb rewrites whole rows, so a row must have a single
// writer: only the bridge with this `device_id` writes it, never the portal.
export default defineTable({
  name: "devices",
  actor: "admin",
  timestamps: true,
  columns: {
    device_id: string().required().unique(),
    name: string().required(),
    platform: string().required(),
    last_seen: date(),
    agent_activity: json(),
  },
});
