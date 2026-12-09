import { apiError, apiOk, withApiErrorHandling } from "@/lib/api-response";
import { wakeAllBackends } from "@/lib/wake-all";
import { verifyWidgetRequest } from "@/lib/widget/token";

export const maxDuration = 60;

/** Minimum gap between wakes, so a stuck/mashed widget button can't hammer Render. Best-effort: per server instance. */
const COOLDOWN_MS = 30_000;
let lastWakeAt = 0;

/**
 * The widget token's one write action: wake all Render backends (same as the dashboard's "Wake
 * all"). Idempotent and side-effect-light — it only pings your own services — which is why the
 * token can do it without becoming a full-access credential. Returns counts only.
 */
export async function POST(request: Request) {
  return withApiErrorHandling(async () => {
    if (!(await verifyWidgetRequest(request))) {
      return apiError(401, "Unauthorized");
    }
    const now = Date.now();
    if (now - lastWakeAt < COOLDOWN_MS) {
      return apiError(429, "Wake already requested recently — try again in a few seconds");
    }
    lastWakeAt = now;

    const { total, woken } = await wakeAllBackends();
    return apiOk({ total, woken });
  });
}
