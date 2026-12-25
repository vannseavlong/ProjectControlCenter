import type { Project } from "@pcc/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ findMany: vi.fn(), update: vi.fn(), createMany: vi.fn(), dropPendingReads: vi.fn(), deleteOld: vi.fn() }));
vi.mock("@pcc/db", () => ({
  ValidationError: class extends Error {},
  dropPendingReads: db.dropPendingReads,
  deletePingLogsBefore: db.deleteOld,
  projectsTable: () => ({ findMany: db.findMany, update: db.update }),
  pingLogsTable: () => ({ createMany: db.createMany }),
}));

import { BUDGET_MS } from "@/lib/health-check";
import { GET, maxDuration } from "./route";

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const never = () => new Promise<never>(() => {});
const after = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

/** Like a real fetch to a sleeping service: no answer until the caller aborts. */
const hangingFetch = (_url: string, init?: RequestInit) =>
  new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });

const make = (type: Project["type"], count: number, extra: Partial<Project> = {}) =>
  Array.from({ length: count }, (_, i) => {
    const id = `${type}-${i}`;
    return { _id: id, project_name: id, type, platform: "other", url: `https://${id}.test`, ...extra } as Project;
  });

async function run() {
  const start = Date.now();
  let elapsed = 0;
  const pending = GET(
    new Request("http://localhost/api/cron/health-check", { headers: { authorization: "Bearer s3cret" } }),
  ).then((res) => {
    elapsed = Date.now() - start;
    return res;
  });
  await vi.advanceTimersByTimeAsync(120_000);
  const res = await pending;
  return { res, body: await res.json(), elapsed };
}

const updatedIds = () => db.update.mock.calls.map(([options]) => options.where._id as string);

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("CRON_SECRET", "s3cret");
  fetchMock.mockImplementation(async () => new Response("ok"));
  db.findMany.mockResolvedValue([...make("backend", 2), ...make("frontend", 2)]);
  db.update.mockResolvedValue(1);
  db.createMany.mockResolvedValue([]);
  db.deleteOld.mockResolvedValue(3);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("GET /api/cron/health-check", () => {
  it("keeps its budget clear of the platform limit", () => {
    expect(BUDGET_MS).toBeLessThanOrEqual(maxDuration * 1000 - 10_000);
  });

  it("touches nothing without the secret", async () => {
    const res = await GET(new Request("http://localhost/api/cron/health-check"));
    expect(res.status).toBe(401);
    expect(db.findMany).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("records backends in one log batch, then statuses, then frontends", async () => {
    const { res, body } = await run();
    expect(res.status).toBe(200);
    expect(body).toEqual({
      checked: 2,
      results: [
        { project_id: "backend-0", status: "up" },
        { project_id: "backend-1", status: "up" },
      ],
      skipped: [],
      errors: [],
      oldPingsDeleted: 3,
      deploys: { frontends: 2, recorded: 2, viaReachability: 2, unchanged: 0, skipped: [], errors: [] },
    });
    expect(db.createMany).toHaveBeenCalledOnce();
    expect(db.createMany.mock.calls[0]![0]).toHaveLength(2);
    expect(updatedIds()).toEqual(["backend-0", "backend-1", "frontend-0", "frontend-1"]);
  });

  it("clears pings older than 30 days last, and a failure there does not fail the check", async () => {
    db.deleteOld.mockRejectedValue(new Error("quota"));
    const start = Date.now();
    const { res, body } = await run();
    expect(res.status).toBe(200);
    expect(body.checked).toBe(2);
    expect(body.errors).toEqual(["old pings: quota"]);
    expect(start - db.deleteOld.mock.calls[0]![0]).toBe(30 * 24 * 60 * 60 * 1000);
    expect(db.deleteOld.mock.invocationCallOrder[0]).toBeGreaterThan(Math.max(...db.update.mock.invocationCallOrder));
  });

  it("finishes in budget with 7 hanging backends, 19 hanging frontends and 1 s writes", async () => {
    db.findMany.mockResolvedValue([...make("frontend", 19), ...make("backend", 7)]);
    fetchMock.mockImplementation(hangingFetch);
    db.update.mockImplementation(() => after(1_000, 1));
    db.createMany.mockImplementation(() => after(1_000, []));

    const { res, body, elapsed } = await run();
    expect(res.status).toBe(200);
    expect(body.checked).toBe(7);
    expect(body.results.every((r: { status: string }) => r.status === "sleeping")).toBe(true);
    expect(body.deploys.recorded).toBe(19);
    // 10 s of pings + 1 s of logs + 26 updates.
    expect(elapsed).toBe(37_000);
  });

  it("still records every backend when read, pings and writes are all slow", async () => {
    const projects = [...make("backend", 7), ...make("frontend", 19)];
    db.findMany.mockImplementation(() => after(9_900, projects));
    // Each URL answers 404 just before its own timeout, so one ping would take 29.7 s uncapped.
    fetchMock.mockImplementation(() => after(9_900, new Response("", { status: 404 })));
    db.update.mockImplementation(() => after(2_000, 1));
    db.createMany.mockImplementation(() => after(2_000, []));

    const { res, body, elapsed } = await run();
    expect(res.status).toBe(200);
    expect(body.checked).toBe(7);
    expect(body.deploys.recorded + body.deploys.skipped.length).toBe(19);
    expect(body.deploys.skipped.length).toBeGreaterThan(0);
    expect(elapsed).toBeLessThanOrEqual(BUDGET_MS);
  });

  it("names the backends it had no time to write and does not count them", async () => {
    db.findMany.mockResolvedValue([...make("backend", 7), ...make("frontend", 1)]);
    // 7 s of logs + 6 updates of 7 s leaves 1 s: too little to start another write.
    db.createMany.mockImplementation(() => after(7_000, []));
    db.update.mockImplementation(() => after(7_000, 1));

    const { res, body, elapsed } = await run();
    expect(res.status).toBe(200);
    expect(body.checked).toBe(6);
    expect(body.skipped).toEqual(["backend-6"]);
    expect(body.deploys.skipped).toEqual(["frontend-0"]);
    expect(updatedIds()).toHaveLength(6);
    expect(elapsed).toBeLessThanOrEqual(BUDGET_MS);
  });

  it("writes the longest unchecked projects first", async () => {
    const [a, b, c] = make("backend", 3) as [Project, Project, Project];
    a.last_checked = "2026-01-02T00:00:00.000Z";
    b.last_checked = "2026-01-01T00:00:00.000Z";
    db.findMany.mockResolvedValue([a, b, c]);
    await run();
    expect(updatedIds()).toEqual(["backend-2", "backend-1", "backend-0"]);
  });

  it("carries on after a failed, a hanging and a no-op write", async () => {
    db.findMany.mockResolvedValue(make("backend", 4));
    db.update
      .mockRejectedValueOnce(new Error("quota"))
      .mockImplementationOnce(never)
      .mockResolvedValueOnce(0);

    const { res, body } = await run();
    expect(res.status).toBe(200);
    expect(body.results).toEqual([{ project_id: "backend-3", status: "up" }]);
    expect(body.errors).toEqual([
      "backend-0: quota",
      "backend-1: Sheet write timed out after 8000 ms",
      "backend-2: no matching row in the sheet",
    ]);
  });

  it("still updates statuses when the log batch hangs, and says so", async () => {
    db.createMany.mockImplementation(never);
    const { res, body } = await run();
    expect(res.status).toBe(200);
    expect(body.checked).toBe(2);
    expect(body.errors).toEqual(["ping logs: Sheet write timed out after 8000 ms"]);
    expect(db.dropPendingReads).toHaveBeenCalledWith("ping_logs");
  });

  it("returns an error in time when every backend write hangs", async () => {
    db.findMany.mockResolvedValue([...make("backend", 7), ...make("frontend", 19)]);
    db.update.mockImplementation(never);
    db.createMany.mockImplementation(never);
    const { res, body, elapsed } = await run();
    expect(res.status).toBe(500);
    expect(body.error).toBeTruthy();
    expect(body.checked).toBe(0);
    expect(body.skipped.length + body.errors.length).toBe(8);
    expect(elapsed).toBeLessThanOrEqual(BUDGET_MS);
  });

  it("returns an error when only frontends could be written", async () => {
    db.update.mockImplementation(async ({ where }) => {
      if (where._id.startsWith("backend")) throw new Error("quota");
      return 1;
    });
    const { res, body } = await run();
    expect(res.status).toBe(500);
    expect(body.deploys.recorded).toBe(2);
  });

  it("returns an error when the project list cannot be read in time", async () => {
    db.findMany.mockImplementation(never);
    const { res, elapsed } = await run();
    expect(res.status).toBe(500);
    expect(elapsed).toBe(10_000);
    expect(db.dropPendingReads).toHaveBeenCalledWith("projects");
  });

  it("does not let one bad URL or a hanging Vercel API stop the rest", async () => {
    vi.stubEnv("VERCEL_API_TOKEN", "token");
    db.findMany.mockResolvedValue([
      ...make("backend", 2),
      { ...make("backend", 1)[0]!, _id: "bad", url: "not a url" },
      ...make("frontend", 1, { platform: "vercel", vercel_project_id: "prj" }),
      { ...make("frontend", 1)[0]!, _id: "plain", url: "https://plain.test" },
    ]);
    fetchMock.mockImplementation((url) => (url.includes("api.vercel.com") ? never() : after(5, new Response("ok"))));
    const { res, body } = await run();
    expect(res.status).toBe(200);
    expect(body.checked).toBe(2);
    expect(body.errors).toHaveLength(1);
    expect(body.deploys).toMatchObject({ recorded: 1, errors: ["frontend-0: Vercel API timed out after 20000 ms"] });
  });

  it("skips the write for a frontend that is unchanged and recently checked", async () => {
    const deploy_checked = new Date(Date.now() - 60_000).toISOString();
    db.findMany.mockResolvedValue([
      ...make("backend", 1),
      ...make("frontend", 1, { deploy_state: "ready", deploy_checked }),
    ]);
    const { body } = await run();
    expect(body.deploys).toMatchObject({ unchanged: 1, recorded: 0 });
    expect(updatedIds()).toEqual(["backend-0"]);
  });
});
