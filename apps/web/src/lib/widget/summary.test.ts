import { beforeEach, describe, expect, it, vi } from "vitest";

const findProjects = vi.fn();
const findPings = vi.fn();
vi.mock("@pcc/db", () => ({
  projectsTable: () => ({ findMany: findProjects }),
  pingLogsTable: () => ({ findMany: findPings }),
}));

const ago = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
const backend = (id: string, status: string, last_checked: string | null) => ({
  _id: id, project_name: id, type: "backend", status, last_checked,
});
const frontend = (id: string, deploy_state: string, deploy_checked: string | null) => ({
  _id: id, project_name: id, type: "frontend", status: "unknown", deploy_state, deploy_checked,
});

async function summarize(projects: unknown[], pings: unknown[] = []) {
  findProjects.mockResolvedValue(projects);
  findPings.mockResolvedValue(pings);
  vi.resetModules(); // the module keeps a 30s cache
  const { buildWidgetSummary } = await import("./summary");
  return buildWidgetSummary("https://pcc.test", 12);
}

describe("buildWidgetSummary", () => {
  beforeEach(() => vi.clearAllMocks());

  it("counts a stale up as unknown and keeps when it was last checked", async () => {
    const checked = ago(48);
    const summary = await summarize([backend("api", "up", checked)], [{ project_id: "api", response_time_ms: 120 }]);
    expect(summary.totals).toEqual({ projects: 1, up: 0, down: 0, sleeping: 0, unknown: 1 });
    expect(summary.overall).toBe("degraded");
    expect(summary.projects[0]).toEqual({
      id: "api", name: "api", type: "backend", backend: "unknown", responseMs: null, deploy: null, updatedAt: checked,
    });
  });

  it("treats a stale or never recorded deploy state as unknown", async () => {
    const summary = await summarize([frontend("old", "ready", ago(48)), frontend("never", "ready", null)]);
    expect(summary.projects.map((p) => p.deploy)).toEqual(["unknown", "unknown"]);
  });

  it("passes fresh states through", async () => {
    const summary = await summarize(
      [backend("api", "up", ago(1)), frontend("site", "ready", ago(1))],
      [{ project_id: "api", response_time_ms: 120 }],
    );
    expect(summary.overall).toBe("ok");
    expect(summary.totals.up).toBe(2);
    expect(summary.projects.find((p) => p.id === "api")?.responseMs).toBe(120);
  });

  it("does not show up when a newer ping failed but the status write was lost", async () => {
    const summary = await summarize(
      [backend("api", "up", ago(3))],
      [{ project_id: "api", status: "error", _created_at: ago(1), response_time_ms: 90 }],
    );
    expect(summary.overall).toBe("down");
  });

  it("leaves a paused backend out of the list and the totals", async () => {
    const summary = await summarize([
      { ...backend("old", "down", ago(1)), paused: true },
      { ...backend("api", "up", ago(1)), paused: null },
    ]);
    expect(summary.projects.map((p) => p.id)).toEqual(["api"]);
    expect(summary.overall).toBe("ok");
    expect(summary.totals.projects).toBe(1);
  });
});
