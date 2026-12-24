import { isPortfolioTabMissing, portfolioTable } from "@pcc/db";
import { apiError, apiOk, withApiErrorHandling } from "@/lib/api-response";
import { parsePortfolioItems, planSave, rowsToItems } from "@/lib/portfolio";

/** A full 50-item import makes about 55 sheet calls. */
export const maxDuration = 60;

/** Rows written at the same time. See `PUT`. */
const UPDATE_BATCH_SIZE = 10;

/** The sheet keeps `priority` as text, see the schema. */
function toRow<T extends { priority?: number | null }>(item: T) {
  return typeof item.priority === "number" ? { ...item, priority: String(item.priority) } : item;
}

export async function GET() {
  return withApiErrorHandling(async () => {
    try {
      return apiOk({ ready: true, items: rowsToItems(await portfolioTable().findMany()) });
    } catch (error) {
      if (isPortfolioTabMissing(error)) return apiOk({ ready: false, items: [] });
      throw error;
    }
  });
}

/**
 * Creates or updates by slug. Body: one item, an array, or `{ items: [...] }`. A field left out is
 * kept, `null` or `""` clears it. Everything is validated before the first write.
 *
 * Sheet calls: new rows go in one append. lsdb's `update()` reads the table and then writes one
 * row; updates started together share that read, so a batch costs one read plus one write per row
 * instead of two calls per row.
 */
export async function PUT(request: Request) {
  return withApiErrorHandling(async () => {
    const body: unknown = await request.json().catch(() => undefined);
    if (body === undefined) return apiError(400, "Request body must be JSON");

    const parsed = parsePortfolioItems(body);
    if (!parsed.ok) return apiError(400, parsed.errors.join("; "));

    const table = portfolioTable();
    const rows = await table.findMany().catch((error: unknown) => {
      if (isPortfolioTabMissing(error)) return null;
      throw error;
    });
    if (!rows) return apiError(409, "The portfolio tab does not exist yet. Create it first.");

    // A slug typed by hand can carry spaces. The first row wins, the same row the page shows.
    const storedSlugs = new Map<string, string>();
    for (const row of rows) {
      const stored = typeof row.slug === "string" ? row.slug : "";
      if (stored.trim() && !storedSlugs.has(stored.trim())) storedSlugs.set(stored.trim(), stored);
    }
    const plan = planSave(parsed.items, storedSlugs.keys());
    if (plan.errors.length > 0) return apiError(400, plan.errors.join("; "));

    const reviewed_at = new Date().toISOString();
    if (plan.creates.length > 0) {
      await table.createMany(plan.creates.map((item) => ({ ...toRow(item), reviewed_at })));
    }

    const failed: string[] = [];
    for (let start = 0; start < plan.updates.length; start += UPDATE_BATCH_SIZE) {
      const batch = plan.updates.slice(start, start + UPDATE_BATCH_SIZE);
      const results = await Promise.allSettled(
        batch.map(({ slug, ...fields }) =>
          table.update({ where: { slug: storedSlugs.get(slug) }, data: { ...toRow(fields), reviewed_at } }),
        ),
      );
      results.forEach((result, index) => {
        if (result.status === "rejected" || result.value === 0) failed.push(batch[index]!.slug);
      });
    }
    if (failed.length > 0) {
      const saved = parsed.items.length - failed.length;
      return apiError(
        502,
        `Saved ${saved} of ${parsed.items.length}. Not saved: ${failed.join(", ")}. It is safe to try again.`,
      );
    }

    // Read back instead of echoing the input: the page then shows what the sheet really holds.
    const items = rowsToItems(await table.findMany());
    return apiOk({ ready: true, items, created: plan.creates.length, updated: plan.updates.length });
  });
}
