import type { WithTimestamps } from "./common";

export type PingStatus = "success" | "timeout" | "error";

export interface PingLog extends WithTimestamps {
  project_id: string;
  status: PingStatus;
  response_time_ms?: number;
}

/** A ping as the screens get it, without the bookkeeping fields the sheet adds. */
export type PingEntry = Omit<PingLog, "_updated_at">;
