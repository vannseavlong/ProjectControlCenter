import type { PingEntry, PingLog, PingStatus } from "@pcc/types";

/**
 * How `GET /api/ping-logs` sends pings: grouped by project, each ping as three values. Repeating
 * ids, field names and dates in every row made the answer several times larger.
 */
export interface PackedPings {
  /** Project id to its pings, newest first: time in ms, status code, response time in ms. */
  pings: Record<string, [at: number, status: number, ms: number | null][]>;
}

const STATUS_CODES: PingStatus[] = ["success", "timeout", "error"];

export function packPings(logs: PingLog[]): PackedPings {
  const pings: PackedPings["pings"] = {};
  for (const log of logs) {
    const at = Date.parse(log._created_at);
    const status = STATUS_CODES.indexOf(log.status);
    if (Number.isNaN(at) || status === -1) continue;
    (pings[log.project_id] ??= []).push([at, status, log.response_time_ms ?? null]);
  }
  return { pings };
}

/** Back to one list, newest first. The sheet's own row id is not sent, so the id is made here. */
export function unpackPings({ pings }: PackedPings): PingEntry[] {
  return Object.entries(pings)
    .flatMap(([projectId, rows]) =>
      rows.map(([at, status, ms], index) => ({
        at,
        entry: {
          _id: `${projectId}-${at}-${index}`,
          _created_at: new Date(at).toISOString(),
          project_id: projectId,
          status: STATUS_CODES[status] ?? "error",
          response_time_ms: ms ?? undefined,
        },
      })),
    )
    .sort((a, b) => b.at - a.at)
    .map(({ entry }) => entry);
}
