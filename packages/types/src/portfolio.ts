import type { WithTimestamps } from "./common";

/** The eight task-status labels of the agent execution protocol. */
export type PortfolioStatus =
  | "BACKLOG"
  | "READY"
  | "IN_PROGRESS"
  | "BLOCKED"
  | "IN_REVIEW"
  | "DONE"
  | "PAUSED"
  | "CANCELLED";
export type PortfolioHealth = "green" | "amber" | "red" | "unknown";
export type PortfolioDecision = "continue" | "improve" | "pause" | "stop" | "undecided";

/**
 * One business in the portfolio. Not a `Project`: that is a monitored service. `null` means the
 * owner has not set the value, and must be shown as missing.
 */
export interface PortfolioItem {
  /** Stable key: lower-case letters, digits and hyphens. */
  slug: string;
  name: string;
  /** 1 (highest) to 7. */
  priority: number | null;
  status: PortfolioStatus | null;
  health: PortfolioHealth;
  decision: PortfolioDecision;
  next_milestone: string | null;
  /** Calendar date, `YYYY-MM-DD`, no time zone. */
  milestone_due: string | null;
  blocker: string | null;
  /** Calendar date, `YYYY-MM-DD`, no time zone. */
  decision_due: string | null;
  owner: string | null;
  /** Always `https:`. */
  source_url: string | null;
  source_label: string | null;
  /** ISO timestamp, set by the server on every save. */
  reviewed_at: string | null;
  /** ISO timestamp of the last automatic update, set by the server. Not a review by the owner. */
  auto_updated_at: string | null;
}

/** The fields a caller may write. The two timestamps are server-set. */
type PortfolioEditable = Omit<PortfolioItem, "slug" | "name" | "reviewed_at" | "auto_updated_at">;

/** Partial write: a field left out is kept, `null` clears it. `name` is needed for a new slug only. */
export type PortfolioItemInput = { slug: string; name?: string } & {
  [K in keyof PortfolioEditable]?: PortfolioEditable[K] | null;
};

/** Row as stored in the sheet. The owner can edit cells by hand, so no value here is trusted. */
export type PortfolioRow = WithTimestamps & { [K in keyof PortfolioItem]?: unknown };

/** `ready: false` means the `portfolio` tab does not exist in the sheet yet. */
export interface PortfolioResponse {
  ready: boolean;
  items: PortfolioItem[];
}
