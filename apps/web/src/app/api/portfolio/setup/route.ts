import { createPortfolioTab, portfolioTable } from "@pcc/db";
import { apiOk, withApiErrorHandling } from "@/lib/api-response";
import { rowsToItems } from "@/lib/portfolio";

/** Adds the `portfolio` tab to the admin sheet. Safe to repeat: an existing tab keeps its rows. */
export async function POST() {
  return withApiErrorHandling(async () => {
    await createPortfolioTab();
    return apiOk({ ready: true, items: rowsToItems(await portfolioTable().findMany()) });
  });
}
