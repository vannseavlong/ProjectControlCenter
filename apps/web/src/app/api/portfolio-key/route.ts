import { createPortfolioTab } from "@pcc/db";
import { apiOk, withApiErrorHandling } from "@/lib/api-response";
import { portfolioKey } from "@/lib/portfolio-key";

/** Session-cookie-only (default proxy gate). Never returns the stored hash, and the raw key only from POST. */
export async function GET() {
  return withApiErrorHandling(async () => apiOk(await portfolioKey.status()));
}

/** Creates or replaces the key: the previous one stops working immediately. */
export async function POST() {
  return withApiErrorHandling(async () => {
    // Additive. A tab made before `auto_updated_at` existed gets that column here: lsdb drops
    // values for a column that has no header, so the update time would be lost without an error.
    await createPortfolioTab();
    const { token, createdAt } = await portfolioKey.create();
    const response = apiOk({ token, createdAt }, 201);
    response.headers.set("Cache-Control", "no-store");
    return response;
  });
}

export async function DELETE() {
  return withApiErrorHandling(async () => {
    await portfolioKey.revoke();
    return apiOk({ configured: false, createdAt: null });
  });
}
