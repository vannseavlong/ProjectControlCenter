import { apiOk, withApiErrorHandling } from "@/lib/api-response";
import { createWidgetToken, getWidgetTokenStatus, revokeWidgetToken } from "@/lib/widget/token";

/** Session-cookie-only (default proxy gate). Never returns the stored hash, and the raw token only from POST. */
export async function GET() {
  return withApiErrorHandling(async () => apiOk(await getWidgetTokenStatus()));
}

/** Creates a token, or rotates it — the previous token stops working immediately. */
export async function POST() {
  return withApiErrorHandling(async () => {
    const { token, createdAt } = await createWidgetToken();
    const response = apiOk({ token, createdAt }, 201);
    response.headers.set("Cache-Control", "no-store");
    return response;
  });
}

export async function DELETE() {
  return withApiErrorHandling(async () => {
    await revokeWidgetToken();
    return apiOk({ configured: false, createdAt: null });
  });
}
