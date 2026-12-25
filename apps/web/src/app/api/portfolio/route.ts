import { portfolioTable } from "@pcc/db";
import { apiError, apiOk, withApiErrorHandling } from "@/lib/api-response";
import { parsePortfolioItems, planSave, rowsToItems } from "@/lib/portfolio";
import { mapStoredSlugs, readRows, toRow, updateRows } from "@/lib/portfolio-store";

/** A full 50-item import makes about 55 sheet calls. */
export const maxDuration = 60;

export async function GET() {
  return withApiErrorHandling(async () => {
    const rows = await readRows();
    return apiOk(rows ? { ready: true, items: rowsToItems(rows) } : { ready: false, items: [] });
  });
}

/**
 * Creates or updates by slug. Body: one item, an array, or `{ items: [...] }`. A field left out is
 * kept, `null` or `""` clears it. Everything is validated before the first write. New rows go in one
 * append.
 */
export async function PUT(request: Request) {
  return withApiErrorHandling(async () => {
    const body: unknown = await request.json().catch(() => undefined);
    if (body === undefined) return apiError(400, "Request body must be JSON");

    const parsed = parsePortfolioItems(body);
    if (!parsed.ok) return apiError(400, parsed.errors.join("; "));

    const table = portfolioTable();
    const rows = await readRows();
    if (!rows) return apiError(409, "The portfolio tab does not exist yet. Create it first.");

    const storedSlugs = mapStoredSlugs(rows);
    const plan = planSave(parsed.items, storedSlugs.keys());
    if (plan.errors.length > 0) return apiError(400, plan.errors.join("; "));

    const reviewed_at = new Date().toISOString();
    if (plan.creates.length > 0) {
      await table.createMany(plan.creates.map((item) => ({ ...toRow(item), reviewed_at })));
    }

    const failed = await updateRows(storedSlugs, plan.updates, { reviewed_at });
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
