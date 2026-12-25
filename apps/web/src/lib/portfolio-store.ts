import { isPortfolioTabMissing, portfolioTable } from "@pcc/db";
import type { PortfolioItemInput, PortfolioRow } from "@pcc/types";

/** Reading and writing portfolio rows, shared by the page's own save and the daily update. */

/** Rows written at the same time. See `updateRows`. */
const UPDATE_BATCH_SIZE = 10;

/** The sheet keeps `priority` as text, see the schema. */
export function toRow<T extends { priority?: number | null }>(item: T) {
  return typeof item.priority === "number" ? { ...item, priority: String(item.priority) } : item;
}

/** Every row, or null when the tab does not exist yet. */
export async function readRows(): Promise<PortfolioRow[] | null> {
  return portfolioTable()
    .findMany()
    .catch((error: unknown) => {
      if (isPortfolioTabMissing(error)) return null;
      throw error;
    });
}

/**
 * Slug to the text its cell holds: a slug typed by hand can carry spaces. The first row wins, the
 * same row the page shows.
 */
export function mapStoredSlugs(rows: PortfolioRow[]): Map<string, string> {
  const storedSlugs = new Map<string, string>();
  for (const row of rows) {
    const stored = typeof row.slug === "string" ? row.slug : "";
    if (stored.trim() && !storedSlugs.has(stored.trim())) storedSlugs.set(stored.trim(), stored);
  }
  return storedSlugs;
}

/**
 * Writes `updates` with `stamp` added to each, and returns the slugs that were not saved.
 *
 * lsdb's `update()` reads the table and then writes one row. Updates started together share that
 * read, so a batch costs one read plus one write per row instead of two calls per row.
 */
export async function updateRows(
  storedSlugs: Map<string, string>,
  updates: PortfolioItemInput[],
  stamp: { reviewed_at: string } | { auto_updated_at: string },
): Promise<string[]> {
  const table = portfolioTable();
  const failed: string[] = [];
  for (let start = 0; start < updates.length; start += UPDATE_BATCH_SIZE) {
    const batch = updates.slice(start, start + UPDATE_BATCH_SIZE);
    const results = await Promise.allSettled(
      batch.map(({ slug, ...fields }) =>
        table.update({ where: { slug: storedSlugs.get(slug) }, data: { ...toRow(fields), ...stamp } }),
      ),
    );
    results.forEach((result, index) => {
      if (result.status === "rejected" || result.value === 0) failed.push(batch[index]!.slug);
    });
  }
  return failed;
}
