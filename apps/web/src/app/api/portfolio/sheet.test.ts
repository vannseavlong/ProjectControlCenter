import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAdapter } from "@pcc/db";
import { GET, PUT } from "./route";
import { POST } from "./setup/route";

/**
 * Runs the routes through the real `@pcc/db` and lsdb code. Only the Google client is replaced, by
 * tabs held in memory, so these tests cover what lsdb writes, reads back and how many calls it makes.
 */
const tabs = new Map<string, string[][]>();
let calls: string[] = [];

const client = {
  getSheetNames: async () => [...tabs.keys()],
  addSheet: async (_id: string, name: string) => {
    calls.push(`add ${name}`);
    tabs.set(name, []);
  },
  formatSheet: async () => {},
  writeHeader: async (_id: string, name: string, headers: string[]) => {
    calls.push(`header ${name}`);
    tabs.get(name)![0] = headers;
  },
  getAllRows: (() => {
    let pending: Promise<string[][]> | undefined;
    // Like the real client: reads that overlap share one request.
    return (_id: string, name: string) =>
      (pending ??= (async () => {
        calls.push(`read ${name}`);
        await Promise.resolve();
        pending = undefined;
        const rows = tabs.get(name);
        if (!rows) {
          throw Object.assign(new Error(`Unable to parse range: ${name}!A:ZZ`), { code: 400, status: 400 });
        }
        return rows.map((cells) => [...cells]);
      })());
  })(),
  appendRows: async (_id: string, name: string, rows: string[][]) => {
    calls.push(`append ${name}`);
    tabs.get(name)!.push(...rows);
  },
  updateRow: async (_id: string, name: string, rowNumber: number, values: string[]) => {
    calls.push(`write ${name}`);
    tabs.get(name)![rowNumber - 1] = values;
  },
};

const put = async (body: unknown) => {
  const response = await PUT(
    new Request("http://localhost/api/portfolio", { method: "PUT", body: JSON.stringify(body) }),
  );
  return { status: response.status, body: await response.json() };
};
const cell = (rowIndex: number, column: string) => {
  const rows = tabs.get("portfolio")!;
  return rows[rowIndex]![rows[0]!.indexOf(column)];
};

beforeEach(async () => {
  for (const name of [
    "ADMIN_SHEET_ID",
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "GOOGLE_REDIRECT_URI",
    "ADMIN_OAUTH_REFRESH_TOKEN",
  ]) {
    vi.stubEnv(name, "test");
  }
  Reflect.set(getAdapter(), "client", client);
  tabs.clear();
  tabs.set("projects", [["_id", "project_name"], ["1", "Untouched"]]);
  expect(await (await GET()).json()).toEqual({ ready: false, items: [] });
  await POST();
  calls = [];
});

describe("portfolio on the real sheet library", () => {
  it("setup adds one tab and leaves the others alone", async () => {
    tabs.delete("portfolio");
    await POST();
    expect(calls.filter((call) => !call.startsWith("read"))).toEqual(["add portfolio", "header portfolio"]);
    expect(tabs.get("projects")).toEqual([["_id", "project_name"], ["1", "Untouched"]]);
    expect(await (await GET()).json()).toEqual({ ready: true, items: [] });
  });

  it("a second setup keeps the rows", async () => {
    await put({ slug: "tea-cart", name: "Tea Cart" });
    expect(await (await POST()).json()).toMatchObject({ items: [{ slug: "tea-cart" }] });
  });

  it("works when the tab exists but is empty", async () => {
    tabs.set("portfolio", []);
    expect(await (await GET()).json()).toEqual({ ready: true, items: [] });
    expect((await put({ slug: "tea-cart", name: "Tea Cart" })).body.items).toHaveLength(1);
  });

  it("keeps dates and formula-like text exactly, applies defaults, and clears to blank", async () => {
    const created = await put({
      slug: "tea-cart",
      name: "=1+1",
      priority: 3,
      milestone_due: "2027-01-05",
      blocker: "@home, +1, -2",
    });
    expect(created.body.items[0]).toMatchObject({
      name: "=1+1",
      priority: 3,
      milestone_due: "2027-01-05",
      blocker: "@home, +1, -2",
      health: "unknown",
      decision: "undecided",
    });
    expect(cell(1, "milestone_due")).toBe("2027-01-05");

    const updated = await put({ slug: "tea-cart", blocker: null, milestone_due: "", priority: null });
    expect(updated.body.items[0]).toMatchObject({ name: "=1+1", blocker: null, milestone_due: null, priority: null });
    expect(cell(1, "blocker")).toBe("");
    expect(tabs.get("portfolio")).toHaveLength(2);
  });

  it("saves 50 projects with few calls", async () => {
    const items = Array.from({ length: 50 }, (_, i) => ({ slug: `item-${i}`, name: `Item ${i}` }));
    expect((await put(items)).body).toMatchObject({ created: 50 });
    expect(calls.filter((call) => call === "append portfolio")).toHaveLength(1);

    calls = [];
    const renamed = await put(items.map((entry) => ({ ...entry, name: `New ${entry.slug}` })));
    expect(renamed.body).toMatchObject({ created: 0, updated: 50 });
    expect(new Set(renamed.body.items.map((entry: { name: string }) => entry.name)).size).toBe(50);
    expect(calls.filter((call) => call === "write portfolio")).toHaveLength(50);
    expect(calls.filter((call) => call === "read portfolio").length).toBeLessThanOrEqual(7);
  });

  it("updates the row the page shows when its slug has a stray space", async () => {
    await put({ slug: "tea-cart", name: "Tea Cart" });
    const rows = tabs.get("portfolio")!;
    rows[1]![rows[0]!.indexOf("slug")] = "tea-cart ";
    const saved = await put({ slug: "tea-cart", blocker: "No tea" });
    expect(saved.body).toMatchObject({ created: 0, updated: 1, items: [{ slug: "tea-cart", blocker: "No tea" }] });
    expect(tabs.get("portfolio")).toHaveLength(2);
  });

  it("keeps a hand-typed priority it can't read", async () => {
    await put({ slug: "tea-cart", name: "Tea Cart" });
    const rows = tabs.get("portfolio")!;
    rows[1]![rows[0]!.indexOf("priority")] = "P1";
    expect((await put({ slug: "tea-cart", blocker: "No tea" })).body.items[0].priority).toBeNull();
    expect(cell(1, "priority")).toBe("P1");
  });
});
