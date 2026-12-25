import { getAdapter, getAdminSheetId } from "./adapter";

const TAB = "ping_logs";

/** The part of the Google client used here. lsdb keeps it private and can only delete one row per call. */
interface SheetsApi {
  spreadsheets: {
    get(params: { spreadsheetId: string; fields: string }): Promise<{
      data: { sheets?: { properties?: { sheetId?: number | null; title?: string | null } }[] };
    }>;
    batchUpdate(params: { spreadsheetId: string; requestBody: { requests: object[] } }): Promise<unknown>;
  };
}

/**
 * Deletes pings recorded before `cutoff` (ms) and returns how many. New pings are appended, so the
 * old ones are one block at the top: this removes that block in one request, and stops at the first
 * row that is newer or whose time can't be read. The header row always stays.
 *
 * It counts rows and then deletes by position, so two overlapping runs could delete newer rows. The
 * workflow runs one check at a time, and past `deadline` nothing is deleted on an old count.
 */
export async function deletePingLogsBefore(cutoff: number, deadline: number): Promise<number> {
  const client = getAdapter().getClient();
  const spreadsheetId = getAdminSheetId();
  const [header = [], ...rows] = await client.getAllRows(spreadsheetId, TAB);
  const timeColumn = header.indexOf("_created_at");
  if (timeColumn === -1) return 0;

  const firstKept = rows.findIndex((row) => !(Date.parse(row[timeColumn] ?? "") < cutoff));
  const count = firstKept === -1 ? rows.length : firstKept;
  if (count === 0) {
    // Otherwise one bad row at the top would stop every clean-up without anyone noticing.
    if (firstKept === 0 && Number.isNaN(Date.parse(rows[0]![timeColumn] ?? ""))) {
      throw new Error(`row 2 of ${TAB} has no readable time`);
    }
    return 0;
  }

  const api = (client as unknown as { sheets: SheetsApi }).sheets;
  const { data } = await api.spreadsheets.get({ spreadsheetId, fields: "sheets.properties(sheetId,title)" });
  // Never fall back to a default id: 0 is the first tab, which could be any table.
  const sheetId = data.sheets?.find((sheet) => sheet.properties?.title === TAB)?.properties?.sheetId;
  if (typeof sheetId !== "number") throw new Error(`Tab ${TAB} not found`);

  if (Date.now() >= deadline) throw new Error("ran out of time before deleting");
  await api.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      // Row 0 is the header.
      requests: [{ deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex: 1, endIndex: 1 + count } } }],
    },
  });
  client.invalidateCache(spreadsheetId, TAB);
  return count;
}
