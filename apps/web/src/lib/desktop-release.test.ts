import { afterEach, expect, it, vi } from "vitest";
import { latestRelease, readRelease } from "./desktop-release";

const url = "https://github.com/vannseavlong/ProjectControlCenter/releases/download/desktop-v0.2.0/Project-Control-Center-mac.dmg";
const asset = { name: "Project-Control-Center-mac.dmg", size: 70_000_000, browser_download_url: url };
const release = { tag_name: "desktop-v0.2.0", published_at: "2026-12-30T10:00:00Z", assets: [{ name: "other.zip" }, asset] };
const answer = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));
afterEach(() => vi.unstubAllGlobals());

it("reads version, date and file", () => {
  expect(readRelease(release)).toEqual({ version: "0.2.0", publishedAt: "2026-12-30T10:00:00Z", url, bytes: 70_000_000 });
});

it("takes nothing that is not a release of the app", () => {
  for (const wrong of [
    null,
    {},
    { ...release, tag_name: "v1.0.0" },
    { ...release, assets: [] },
    { ...release, assets: [{ ...asset, browser_download_url: "https://example.com/x.dmg" }] },
    { ...release, assets: [{ ...asset, size: undefined }] },
  ]) expect(readRelease(wrong)).toBeNull();
});

it("tells no release apart from no answer", async () => {
  answer(200, release);
  expect(await latestRelease()).toMatchObject({ version: "0.2.0" });
  answer(404, {});
  expect(await latestRelease()).toBe("none");
  answer(403, {});
  expect(await latestRelease()).toBe("unknown");
  vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("offline"))));
  expect(await latestRelease()).toBe("unknown");
});
