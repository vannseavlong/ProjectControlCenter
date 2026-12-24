import portfolioSchema from "../schemas/admin/portfolio";
import { getAdminContext } from "./adapter";

/**
 * Adds the `portfolio` tab and its header row to the admin sheet. Limited to this one table on
 * purpose, and additive: an existing `portfolio` tab keeps its rows, and no other tab is touched.
 */
export async function createPortfolioTab(): Promise<void> {
  await getAdminContext().syncSchema(portfolioSchema);
}

/**
 * True only for the error Google returns when the `portfolio` tab does not exist. lsdb passes it
 * through unchanged: HTTP 400, "Unable to parse range: portfolio!A:ZZ". The status alone is not
 * enough, because an expired login ("invalid_grant") is a 400 too.
 */
export function isPortfolioTabMissing(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const { code, status } = error as Error & { code?: unknown; status?: unknown };
  const isBadRequest = Number(code) === 400 || Number(status) === 400;
  return isBadRequest && /^Unable to parse range: '?portfolio'?!/i.test(error.message);
}
