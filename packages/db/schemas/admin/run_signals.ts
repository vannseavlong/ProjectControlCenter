import { defineTable, string } from "longcelot-sheet-db";

// The owner's answers to running agents. lsdb rewrites whole rows, so the portal only adds rows here
// and the bridges only read them.
export default defineTable({
  name: "run_signals",
  actor: "admin",
  timestamps: true,
  columns: {
    signal_id: string().required().unique(),
    device_id: string().required(),
    kind: string().enum(["allow", "deny", "stop"]).required(),
    target_id: string().required(),
  },
});
