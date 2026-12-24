import { defineTable, string, date, number } from "longcelot-sheet-db";

export default defineTable({
  name: "portfolio",
  actor: "admin",
  timestamps: true,
  columns: {
    slug: string().required().unique(),
    name: string().required(),
    priority: number().min(1).max(7),
    status: string().enum(["BACKLOG", "READY", "IN_PROGRESS", "BLOCKED", "IN_REVIEW", "DONE", "PAUSED", "CANCELLED"]),
    health: string().enum(["green", "amber", "red", "unknown"]).default("unknown"),
    decision: string().enum(["continue", "improve", "pause", "stop", "undecided"]).default("undecided"),
    next_milestone: string(),
    // Calendar dates are string(), not date(): lsdb's date() turns "2027-01-05" into a UTC
    // timestamp on read, which is another day in some time zones.
    milestone_due: string().pattern(/^\d{4}-\d{2}-\d{2}$/),
    blocker: string(),
    decision_due: string().pattern(/^\d{4}-\d{2}-\d{2}$/),
    owner: string(),
    source_url: string(),
    source_label: string(),
    reviewed_at: date(),
  },
});
