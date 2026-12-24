import { beforeEach, describe, expect, it, vi } from "vitest";

const table = vi.hoisted(() => ({ findMany: vi.fn(), createMany: vi.fn(), update: vi.fn() }));
const createPortfolioTab = vi.hoisted(() => vi.fn());

vi.mock("@pcc/db", async (importOriginal) => ({
  // The real missing-tab check stays in place: these tests feed it the errors Google sends.
  ...(await importOriginal<typeof import("@pcc/db")>()),
  portfolioTable: () => table,
  createPortfolioTab,
}));

import { GET, PUT } from "./route";
import { POST } from "./setup/route";

const googleError = (message: string, status: number) => Object.assign(new Error(message), { code: status, status });
const missingTab = () => googleError("Unable to parse range: portfolio!A:ZZ", 400);

const put = (body: unknown) =>
  PUT(
    new Request("http://localhost/api/portfolio", {
      method: "PUT",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

const row = { slug: "kite-shop", name: "Kite Shop", priority: 2, blocker: "No wind" };

beforeEach(() => {
  vi.resetAllMocks();
  table.findMany.mockResolvedValue([row]);
  table.createMany.mockResolvedValue([]);
  table.update.mockResolvedValue(1);
});

function expectNoWrites() {
  expect(table.createMany).not.toHaveBeenCalled();
  expect(table.update).not.toHaveBeenCalled();
}

describe("GET /api/portfolio", () => {
  it("returns the items", async () => {
    const response = await GET();
    expect(await response.json()).toMatchObject({ ready: true, items: [{ slug: "kite-shop", owner: null }] });
  });

  it("says not ready only when the tab is missing", async () => {
    table.findMany.mockRejectedValue(missingTab());
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ready: false, items: [] });
  });

  it.each([
    ["an expired login", googleError("invalid_grant", 400)],
    ["a quota error", googleError("Quota exceeded for quota metric 'Read requests'", 429)],
    ["another bad range", googleError("Unable to parse range: projects!A:ZZ", 400)],
    ["the wording without the status", new Error("Unable to parse range: portfolio!A:ZZ")],
  ])("keeps %s as an error", async (_name, error) => {
    table.findMany.mockRejectedValue(error);
    const response = await GET();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: error.message });
  });
});

describe("PUT /api/portfolio", () => {
  it("changes only the fields that were sent, and sets the review time itself", async () => {
    const response = await put({ slug: "kite-shop", blocker: "", priority: 1, reviewed_at: "1999-01-01" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ready: true, created: 0, updated: 1 });
    expect(table.update).toHaveBeenCalledExactlyOnceWith({
      where: { slug: "kite-shop" },
      data: { blocker: null, priority: "1", reviewed_at: expect.stringMatching(/^20[2-9]\d-.*Z$/) },
    });
    expect(table.createMany).not.toHaveBeenCalled();
  });

  it("creates new projects in one call and updates known ones", async () => {
    const response = await put({ items: [{ slug: "tea-cart", name: "Tea Cart" }, { slug: "kite-shop" }] });
    expect(await response.json()).toMatchObject({ created: 1, updated: 1 });
    expect(table.createMany).toHaveBeenCalledExactlyOnceWith([
      { slug: "tea-cart", name: "Tea Cart", reviewed_at: expect.any(String) },
    ]);
  });

  it.each([
    ["not JSON", "{oops"],
    ["an unsafe link", { slug: "kite-shop", source_url: "javascript:alert(1)" }],
    ["one bad item among good ones", [{ slug: "kite-shop", priority: 1 }, { slug: "tea-cart", name: "T", priority: 9 }]],
    ["a new project without a name", [{ slug: "kite-shop", priority: 1 }, { slug: "tea-cart" }]],
  ])("rejects %s before writing anything", async (_name, body) => {
    const response = await put(body);
    expect(response.status).toBe(400);
    expectNoWrites();
  });

  it("asks for setup when the tab is missing", async () => {
    table.findMany.mockRejectedValue(missingTab());
    expect((await put({ slug: "kite-shop" })).status).toBe(409);
    expectNoWrites();
  });

  it("names the projects that were not saved", async () => {
    table.findMany.mockResolvedValue([row, { slug: "tea-cart", name: "Tea Cart" }]);
    table.update.mockImplementation(({ where }) =>
      where.slug === "tea-cart" ? Promise.reject(googleError("Quota exceeded", 429)) : Promise.resolve(1),
    );
    const response = await put([{ slug: "kite-shop" }, { slug: "tea-cart" }]);
    expect(response.status).toBe(502);
    expect((await response.json()).error).toContain("Saved 1 of 2. Not saved: tea-cart");
  });
});

describe("POST /api/portfolio/setup", () => {
  it("creates the tab and returns what it holds", async () => {
    table.findMany.mockResolvedValue([]);
    const response = await POST();
    expect(createPortfolioTab).toHaveBeenCalledOnce();
    expect(await response.json()).toEqual({ ready: true, items: [] });
  });

  it("reports a failure", async () => {
    createPortfolioTab.mockRejectedValue(googleError("The caller does not have permission", 403));
    expect((await POST()).status).toBe(500);
  });
});
