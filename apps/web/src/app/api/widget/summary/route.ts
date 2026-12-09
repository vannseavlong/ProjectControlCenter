import { apiError, apiOk, withApiErrorHandling } from "@/lib/api-response";
import { buildWidgetSummary } from "@/lib/widget/summary";
import { verifyWidgetRequest } from "@/lib/widget/token";

const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 30;

/**
 * Public to the proxy (no session cookie — widgets can't hold one) but gated here by the
 * revocable widget bearer token. Read-only; exposes only project names and states.
 */
export async function GET(request: Request) {
  return withApiErrorHandling(async () => {
    if (!(await verifyWidgetRequest(request))) {
      return apiError(401, "Unauthorized");
    }

    const url = new URL(request.url);
    const requested = Number(url.searchParams.get("limit") ?? DEFAULT_LIMIT);
    const limit = Number.isInteger(requested) && requested > 0 ? Math.min(requested, MAX_LIMIT) : DEFAULT_LIMIT;
    const appUrl = process.env.NEXT_PUBLIC_SITE_URL ?? url.origin;

    const response = apiOk(await buildWidgetSummary(appUrl, limit));
    response.headers.set("Cache-Control", "private, max-age=60");
    return response;
  });
}
