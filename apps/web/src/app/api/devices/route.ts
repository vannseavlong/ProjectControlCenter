import { commandQueueTable, devicesTable, isTabMissing, prefetchTabs } from "@pcc/db";
import { apiOk, withApiErrorHandling } from "@/lib/api-response";

/**
 * The computers, and how many messages wait per agent id. Read-only: each computer's bridge writes
 * its own row. No tab yet means no computer has connected.
 */
export async function GET() {
  return withApiErrorHandling(async () => {
    await prefetchTabs(["command_queue", "devices"]);
    const waiting: Record<string, number> = {};
    for (const { agent_id } of await commandQueueTable().findMany({ where: { status: "pending" } })) {
      waiting[agent_id] = (waiting[agent_id] ?? 0) + 1;
    }
    try {
      return apiOk({ devices: await devicesTable().findMany({ orderBy: "name", order: "asc" }), waiting });
    } catch (err) {
      if (isTabMissing(err, "devices")) return apiOk({ devices: [], waiting });
      throw err;
    }
  });
}
