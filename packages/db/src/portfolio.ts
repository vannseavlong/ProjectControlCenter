import portfolioSchema from "../schemas/admin/portfolio";
import { getAdminContext } from "./adapter";
import { isTabMissing } from "./tab-missing";

/**
 * Adds the `portfolio` tab and its header row to the admin sheet. Limited to this one table on
 * purpose, and additive: an existing `portfolio` tab keeps its rows, and no other tab is touched.
 */
export async function createPortfolioTab(): Promise<void> {
  await getAdminContext().syncSchema(portfolioSchema);
}

export const isPortfolioTabMissing = (error: unknown): boolean => isTabMissing(error, "portfolio");
