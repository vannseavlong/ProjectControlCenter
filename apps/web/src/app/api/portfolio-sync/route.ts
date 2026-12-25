import { apiError, apiOk, withApiErrorHandling } from "@/lib/api-response";
import { parseAutoUpdate } from "@/lib/portfolio";
import { portfolioKey } from "@/lib/portfolio-key";
import { mapStoredSlugs, readRows, updateRows } from "@/lib/portfolio-store";

export const maxDuration = 60;

/**
 * The daily update. Public to the proxy, gated here by the portfolio update key.
 *
 * It can change status, health, milestone and blocker of projects that are already on the page.
 * It cannot add or remove a project, change priority or decision, mark a review, or read anything
 * back. An item with only a slug changes no value and records that the project was checked. The
 * caller sends only what changed since its last update, so an edit made on the page is kept.
 */
export async function PUT(request: Request) {
  return withApiErrorHandling(async () => {
    if (!(await portfolioKey.verify(request))) return apiError(401, "Unauthorized");

    const body: unknown = await request.json().catch(() => undefined);
    if (body === undefined) return apiError(400, "Request body must be JSON");
    const parsed = parseAutoUpdate(body);
    if (!parsed.ok) return apiError(400, parsed.errors.join("; "));

    const rows = await readRows();
    if (!rows) return apiError(409, "The portfolio tab does not exist yet");

    const storedSlugs = mapStoredSlugs(rows);
    const known = parsed.items.filter((item) => storedSlugs.has(item.slug));
    const failed = await updateRows(storedSlugs, known, { auto_updated_at: new Date().toISOString() });
    if (failed.length > 0) {
      return apiError(502, `Not saved: ${failed.join(", ")}. It is safe to try again.`);
    }
    return apiOk({
      updated: known.map((item) => item.slug),
      unknown: parsed.items.filter((item) => !storedSlugs.has(item.slug)).map((item) => item.slug),
    });
  });
}
