import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { signIn } from "./sign-in";

const SCOPE = "https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.file";
let dir: string;
let envFile: string;
let port: number;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pcc-sign-in-"));
  envFile = join(dir, "bridge.env");
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done));
  port = (probe.address() as AddressInfo).port;
  await new Promise((done) => probe.close(done));
  writeFileSync(
    envFile,
    `# mine\nGOOGLE_CLIENT_ID=id\nGOOGLE_CLIENT_SECRET=secret\nGOOGLE_REDIRECT_URI=http://127.0.0.1:${port}/auth/callback\nADMIN_OAUTH_REFRESH_TOKEN=old\nADMIN_SHEET_ID=sheet\n`,
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const google = (tokens: object, sheetStatus = 200) =>
  vi.fn(async (url: string | URL | Request) =>
    String(url).includes("/token") ? Response.json(tokens) : new Response("{}", { status: sheetStatus }),
  ) as unknown as typeof fetch;
const good = { access_token: "access", refresh_token: "1//new-token", scope: SCOPE };

/** What the browser does after the owner said yes. */
const comeBack = (change: (query: URLSearchParams) => void = () => {}) => (page: string) => {
  const asked = new URL(page).searchParams;
  const back = new URL(asked.get("redirect_uri")!);
  back.searchParams.set("state", asked.get("state")!);
  back.searchParams.set("code", "code");
  change(back.searchParams);
  void fetch(back).catch(() => {});
};
const run = (options: Partial<Parameters<typeof signIn>[0]> = {}) =>
  signIn({ envFile, open: comeBack(), signal: new AbortController().signal, fetch: google(good), ...options });

it("saves the new sign-in and keeps the other lines", async () => {
  const before = readFileSync(envFile, "utf8");
  await run();
  expect(readFileSync(envFile, "utf8")).toBe(before.replace("=old", "=1//new-token"));
  expect(statSync(envFile).mode & 0o777).toBe(0o600);
});

it.each([
  ["an account that can't open the sheet", google(good, 404), /can't open your sheet/],
  ["access to Sheets not ticked", google({ ...good, scope: "openid" }), /was not allowed/],
  ["no lasting sign-in", google({ ...good, refresh_token: undefined }), /no lasting sign-in/],
  ["no internet", vi.fn().mockRejectedValue(new TypeError("fetch failed")), /internet/],
])("saves nothing with %s", async (_name, fetch, message) => {
  await expect(run({ fetch })).rejects.toThrow(message);
  expect(readFileSync(envFile, "utf8")).toContain("=old");
});

it("says when the owner said no", async () => {
  const open = comeBack((query) => {
    query.delete("code");
    query.set("error", "access_denied");
  });
  await expect(run({ open })).rejects.toThrow(/cancelled in the browser/);
});

it("ignores an answer that is not for this sign-in", async () => {
  const cancel = new AbortController();
  const fetchGoogle = google(good);
  const open = async (page: string) => {
    const back = new URL(new URL(page).searchParams.get("redirect_uri")!);
    back.search = "?state=guess&code=code";
    expect((await fetch(back)).status).toBe(404);
    cancel.abort(new Error("cancelled"));
  };
  await expect(run({ open, signal: cancel.signal, fetch: fetchGoogle })).rejects.toThrow("cancelled");
  expect(fetchGoogle).not.toHaveBeenCalled();
});

it("says when the port is taken", async () => {
  const other = createServer();
  await new Promise<void>((done) => other.listen(port, "127.0.0.1", done));
  await expect(run()).rejects.toThrow(/Another program is using port/);
  await new Promise((done) => other.close(done));
});
