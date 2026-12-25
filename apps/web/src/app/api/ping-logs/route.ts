import { pingLogsTable } from "@pcc/db";
import { apiOk, withApiErrorHandling } from "@/lib/api-response";
import { PING_MAX_ROWS, pingsInWindow } from "@/lib/ping-stats";
import { packPings } from "@/lib/ping-wire";

/**
 * Backs the Dashboard's ping numbers and the /backend history: pings across all projects, newest
 * first, limited to `PING_WINDOW_DAYS` and `PING_MAX_ROWS`. lsdb's `where` only does equality, so
 * the date cut happens here. Sent packed, see `lib/ping-wire.ts`.
 */
export async function GET() {
  return withApiErrorHandling(async () => {
    const newest = await pingLogsTable().findMany({ orderBy: "_created_at", order: "desc", limit: PING_MAX_ROWS });
    return apiOk(packPings(pingsInWindow(newest, Date.now())));
  });
}
