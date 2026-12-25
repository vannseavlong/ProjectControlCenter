import { beforeEach, describe, expect, it } from "vitest";
import { GET, PUT as SAVE } from "@/app/api/portfolio/route";
import { POST as SAVE_SETTING } from "@/app/api/settings/route";
import { DELETE, GET as KEY_STATUS, POST } from "@/app/api/portfolio-key/route";
import { proxy } from "@/proxy";
import { widgetToken } from "@/lib/widget/token";
import { createFakeSheet } from "@/test/fake-sheet";
import { NextRequest } from "next/server";
import { PUT } from "./route";

const { tabs, calls, install } = createFakeSheet();
let key: string;

const send = async (body: unknown, authorization: string | null = `Bearer ${key}`) => {
  const response = await PUT(
    new Request("http://localhost/api/portfolio-sync", {
      method: "PUT",
      headers: authorization === null ? {} : { Authorization: authorization },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
  return { status: response.status, body: await response.json() };
};
const createKey = async () => (await (await POST()).json()).token as string;
const save = (body: unknown) =>
  SAVE(new Request("http://localhost/api/portfolio", { method: "PUT", body: JSON.stringify(body) }));
const pageItem = async (slug = "tea-cart") =>
  (await (await GET()).json()).items.find((item: { slug: string }) => item.slug === slug);
const portfolioWrites = () => calls.filter((call) => /^(write|append|delete) portfolio/.test(call));

beforeEach(async () => {
  install();
  tabs.clear();
  tabs.set("settings", [["_id", "key", "value", "secret", "_created_at", "_updated_at"]]);
  key = await createKey();
  await save([
    { slug: "tea-cart", name: "Tea Cart", priority: 2, status: "READY", decision: "improve", blocker: "No tea" },
    { slug: "kite-shop", name: "Kite Shop", blocker: "No wind" },
  ]);
  calls.length = 0;
});

describe("PUT /api/portfolio-sync", () => {
  it("changes only the fields sent, and is not a review by the owner", async () => {
    const before = await pageItem();
    const result = await send({ items: [{ slug: "tea-cart", status: "BLOCKED", health: "red" }] });
    expect(result).toEqual({ status: 200, body: { updated: ["tea-cart"], unknown: [] } });
    expect(await pageItem()).toEqual({
      ...before,
      status: "BLOCKED",
      health: "red",
      auto_updated_at: expect.stringMatching(/^20\d\d-.*Z$/),
    });
    expect((await pageItem("kite-shop")).auto_updated_at).toBeNull();
  });

  it("records a check without touching a value the owner edited", async () => {
    await send({ slug: "tea-cart", blocker: "Still no tea" });
    await save({ slug: "tea-cart", blocker: null });
    await send({ slug: "tea-cart" });
    expect(await pageItem()).toMatchObject({ blocker: null, auto_updated_at: expect.any(String) });
  });

  it.each(["priority", "decision", "decision_due", "name", "owner", "source_url", "source_label"])(
    "refuses to change %s, and writes nothing",
    async (field) => {
      const value = { priority: 1, decision: "stop", decision_due: "2027-01-05", source_url: "https://example.com" };
      const body = [{ slug: "kite-shop", health: "red" }, { slug: "tea-cart", [field]: Reflect.get(value, field) ?? "New" }];
      const result = await send(body);
      expect(result.status).toBe(400);
      expect(result.body.error).toBe(`tea-cart: ${field} can only be changed on the Portfolio page`);
      expect(portfolioWrites()).toEqual([]);
    },
  );

  it.each([
    ["not JSON", "{oops"],
    ["a wrong status", { slug: "tea-cart", status: "Doing" }],
    ["an unknown field", { slug: "tea-cart", money: 5 }],
  ])("refuses %s, and writes nothing", async (_name, body) => {
    expect((await send(body)).status).toBe(400);
    expect(portfolioWrites()).toEqual([]);
  });

  it("names projects that are not on the page, and never adds them", async () => {
    const result = await send([{ slug: "tea-cart", health: "green" }, { slug: "boat-yard", health: "green" }]);
    expect(result.body).toEqual({ updated: ["tea-cart"], unknown: ["boat-yard"] });
    expect(tabs.get("portfolio")).toHaveLength(3);
  });

  it("says when the tab is missing", async () => {
    tabs.delete("portfolio");
    expect((await send({ slug: "tea-cart" })).status).toBe(409);
  });
});

describe("the portfolio update key", () => {
  it("refuses every other credential, and writes nothing", async () => {
    const { token: widget } = await widgetToken.create();
    for (const header of [null, "", "Bearer ", `Bearer ${key}x`, `Bearer ${key.slice(0, -1)}`, `Bearer ${widget}`, `Basic ${key}`]) {
      expect((await send({ slug: "tea-cart", health: "red" }, header)).status, String(header)).toBe(401);
    }
    expect(portfolioWrites()).toEqual([]);
  });

  it("accepts the key pasted without the word Bearer", async () => {
    expect((await send({ slug: "tea-cart" }, key)).status).toBe(200);
  });

  it("does not open the widget API", async () => {
    const request = new Request("http://localhost/api/widget/summary", { headers: { Authorization: `Bearer ${key}` } });
    expect(await widgetToken.verify(request)).toBe(false);
  });

  it("stops working when it is replaced or revoked", async () => {
    const next = await createKey();
    expect((await send({ slug: "tea-cart" })).status).toBe(401);
    expect((await send({ slug: "tea-cart" }, `Bearer ${next}`)).status).toBe(200);
    await DELETE();
    expect((await send({ slug: "tea-cart" }, `Bearer ${next}`)).status).toBe(401);
    expect(await (await KEY_STATUS()).json()).toEqual({ configured: false, createdAt: null });
  });

  it("is never stored or returned again", async () => {
    expect(JSON.stringify(tabs.get("settings"))).not.toContain(key);
    expect(JSON.stringify(await (await KEY_STATUS()).json())).not.toContain(key);
  });

  it("cannot be set through the general settings route", async () => {
    const response = await SAVE_SETTING(
      new Request("http://localhost/api/settings", {
        method: "POST",
        body: JSON.stringify({ key: "portfolio_key_hash", value: "00" }),
      }),
    );
    expect(response.status).toBe(400);
  });

  it("adds the update time column to a tab made before it existed, and keeps the rows", async () => {
    const old = tabs.get("portfolio")!;
    const column = old[0]!.indexOf("auto_updated_at");
    tabs.set("portfolio", old.map((cells) => cells.filter((_, index) => index !== column)));
    key = await createKey();
    await send({ slug: "tea-cart" });
    expect(await pageItem()).toMatchObject({ name: "Tea Cart", blocker: "No tea", auto_updated_at: expect.any(String) });
    expect(tabs.get("portfolio")).toHaveLength(3);
  });
});

describe("proxy", () => {
  const isPublic = async (path: string) =>
    (await proxy(new NextRequest(`http://localhost${path}`))).headers.get("x-middleware-next") === "1";

  it("lets the update through to its own key check, and nothing next to it", async () => {
    expect(await isPublic("/api/portfolio-sync")).toBe(true);
    for (const path of ["/api/portfolio", "/api/portfolio/setup", "/api/portfolio-key", "/api/portfolio-syncs", "/portfolio"]) {
      expect(await isPublic(path), path).toBe(false);
    }
  });
});
