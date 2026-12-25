import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET as HEALTH_CHECK } from "@/app/api/cron/health-check/route";
import { POST as WAKE_ALL } from "@/app/api/projects/wake-all/route";
import { createFakeSheet } from "@/test/fake-sheet";
import { PATCH } from "./route";

const { tabs, calls, install } = createFakeSheet();
const fetchMock = vi.fn(async () => new Response("ok"));

/** The production header before this change: no `paused`, plus a column the owner added by hand. */
const OLD_HEADER = ["_id", "project_name", "type", "platform", "url", "status", "last_checked", "_created_at", "_updated_at", "my notes"];
const row = (id: string, type = "backend") => [id, id, type, "render", `https://${id}.test`, "up", "", "", "", `about ${id}`];

const patch = async (id: string, body: unknown) => {
  const response = await PATCH(new Request("http://localhost", { method: "PATCH", body: JSON.stringify(body) }), {
    params: Promise.resolve({ id }),
  });
  return { status: response.status, body: await response.json() };
};
const calledHosts = () => (fetchMock.mock.calls as unknown as [string][]).map(([url]) => new URL(url).hostname);

beforeEach(() => {
  install();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("CRON_SECRET", "s3cret");
  tabs.clear();
  tabs.set("projects", [[...OLD_HEADER], row("api"), row("shop"), row("site", "frontend")]);
  tabs.set("ping_logs", [["_id", "project_id", "status", "response_time_ms", "_created_at"]]);
  calls.length = 0;
  fetchMock.mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("adds the missing column on the first pause and keeps every other cell", async () => {
  const { status, body } = await patch("api", { paused: true });
  expect(status).toBe(200);
  expect(body.project.paused).toBe(true);
  const [header, api, shop] = tabs.get("projects")!;
  expect(header!.slice(0, OLD_HEADER.length)).toEqual(OLD_HEADER);
  expect(api![header!.indexOf("paused")]).toBe("TRUE");
  expect(api![header!.indexOf("my notes")]).toBe("about api");
  expect(shop).toEqual(row("shop"));
});

it("does not touch the header when the column exists, or when pausing is not involved", async () => {
  await patch("shop", { notes: "x" });
  expect(calls).not.toContain("header projects");
  await patch("api", { paused: true });
  calls.length = 0;
  await patch("shop", { paused: true });
  expect(calls).not.toContain("header projects");
});

it("wake all and the health check skip a paused backend, and call it again after resume", async () => {
  await patch("api", { paused: true });

  const woken = await (await WAKE_ALL()).json();
  expect(woken.results.map((r: { project_id: string }) => r.project_id)).toEqual(["shop"]);
  const check = () =>
    HEALTH_CHECK(new Request("http://localhost", { headers: { authorization: "Bearer s3cret" } })).then((r) => r.json());
  expect((await check()).results.map((r: { project_id: string }) => r.project_id)).toEqual(["shop"]);
  expect(calledHosts()).not.toContain("api.test");
  expect(calledHosts()).toContain("shop.test");

  const resumed = await patch("api", { paused: false });
  expect(resumed.body.project.paused).toBe(false);
  expect((await check()).checked).toBe(2);
});

it("a health check with every backend paused is not a failure", async () => {
  await patch("api", { paused: true });
  await patch("shop", { paused: true });
  const response = await HEALTH_CHECK(new Request("http://localhost", { headers: { authorization: "Bearer s3cret" } }));
  expect(response.status).toBe(200);
});

it("refuses a value that is not a boolean, and a frontend", async () => {
  expect((await patch("api", { paused: "yes" })).status).toBe(400);
  expect((await patch("site", { paused: true })).status).toBe(400);
  expect(calls.filter((call) => /^(write|header)/.test(call))).toEqual([]);
});

it("editing a paused backend does not call it", async () => {
  await patch("api", { paused: true });
  await patch("api", { notes: "later", url: "https://api.test" });
  expect(fetchMock).not.toHaveBeenCalled();
});
