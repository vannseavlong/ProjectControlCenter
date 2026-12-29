import { getAdapter } from "./adapter";

interface DeleteRows {
  deleteDimension: { range: { sheetId: number; startIndex: number; endIndex: number } };
}

/**
 * Tabs held in memory in place of the Google client. The code under test then runs through the real
 * `@pcc/db` and lsdb code, so a test covers what lsdb writes, reads back and how many calls it makes.
 */
export function createFakeSheet() {
  const tabs = new Map<string, string[][]>();
  /** Every sheet call in order, such as `read portfolio`. */
  const calls: string[] = [];
  const pending = new Map<string, Promise<string[][]>>();

  async function read(name: string) {
    calls.push(`read ${name}`);
    await Promise.resolve();
    pending.delete(name);
    const rows = tabs.get(name);
    if (!rows) {
      throw Object.assign(new Error(`Unable to parse range: ${name}!A:ZZ`), { code: 400, status: 400 });
    }
    return rows.map((cells) => [...cells]);
  }

  const client = {
    invalidateCache: () => {},
    sheets: {
      spreadsheets: {
        get: async () => ({
          data: { sheets: [...tabs.keys()].map((title, sheetId) => ({ properties: { title, sheetId } })) },
        }),
        batchUpdate: async ({ requestBody }: { requestBody: { requests: DeleteRows[] } }) => {
          for (const { deleteDimension } of requestBody.requests) {
            const { sheetId, startIndex, endIndex } = deleteDimension.range;
            const name = [...tabs.keys()][sheetId]!;
            calls.push(`delete block ${name}`);
            tabs.get(name)!.splice(startIndex, endIndex - startIndex);
          }
        },
      },
    },
    getSheetNames: async () => [...tabs.keys()],
    addSheet: async (_id: string, name: string) => {
      calls.push(`add ${name}`);
      tabs.set(name, []);
    },
    formatSheet: async () => {},
    extendValidation: async () => {},
    writeHeader: async (_id: string, name: string, headers: string[]) => {
      calls.push(`header ${name}`);
      tabs.get(name)![0] = headers;
    },
    // Like the real client: reads of one tab that overlap share one request.
    getAllRows: (_id: string, name: string) => {
      const request = pending.get(name) ?? read(name);
      pending.set(name, request);
      return request;
    },
    appendRow: async (_id: string, name: string, row: string[]) => {
      calls.push(`append ${name}`);
      tabs.get(name)!.push(row);
    },
    appendRows: async (_id: string, name: string, rows: string[][]) => {
      calls.push(`append ${name}`);
      tabs.get(name)!.push(...rows);
    },
    updateRow: async (_id: string, name: string, rowNumber: number, values: string[]) => {
      calls.push(`write ${name}`);
      tabs.get(name)![rowNumber - 1] = values;
    },
    deleteRow: async (_id: string, name: string, rowNumber: number) => {
      calls.push(`delete ${name}`);
      tabs.get(name)!.splice(rowNumber - 1, 1);
    },
  };

  /** Puts the tabs behind the adapter. `setEnv` receives the variables the adapter needs. */
  function install(setEnv: (name: string, value: string) => void) {
    for (const name of [
      "ADMIN_SHEET_ID",
      "GOOGLE_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
      "GOOGLE_REDIRECT_URI",
      "ADMIN_OAUTH_REFRESH_TOKEN",
    ]) {
      setEnv(name, "test");
    }
    Reflect.set(getAdapter(), "client", client);
  }

  return { tabs, calls, install };
}
