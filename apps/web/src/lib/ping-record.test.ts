import type { Project } from "@pcc/types";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn() }));
vi.mock("@pcc/db", () => ({
  pingLogsTable: () => ({ create: db.create }),
  projectsTable: () => ({ update: db.update }),
}));

import { recordPingResult } from "./ping-record";

const NOW = "2026-01-01T00:00:00.000Z";
const project = { _id: "p1", project_name: "API", status: "unknown", has_health_endpoint: true } as Project;

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ now: new Date(NOW) });
});
afterEach(() => vi.useRealTimers());

it.each([
  { ok: true, timedOut: false, detected: true, log: "success", status: "up" },
  { ok: true, timedOut: false, detected: false, log: "success", status: "up" },
  { ok: false, timedOut: true, detected: null, log: "timeout", status: "sleeping" },
  { ok: false, timedOut: false, code: 429, detected: null, log: "timeout", status: "sleeping" },
  { ok: false, timedOut: false, code: 503, detected: null, log: "error", status: "down" },
  { ok: false, timedOut: false, detected: null, log: "error", status: "down" },
])("stores ok=$ok timedOut=$timedOut code=$code detected=$detected as $status", async ({ ok, timedOut, code, detected, log, status }) => {
  const saved = await recordPingResult(project, {
    ok,
    timedOut,
    statusCode: code ?? null,
    responseTimeMs: 42,
    healthEndpointDetected: detected,
  });

  const data = { status, last_checked: NOW, ...(detected === null ? {} : { has_health_endpoint: detected }) };
  expect(db.create).toHaveBeenCalledExactlyOnceWith({ project_id: "p1", status: log, response_time_ms: 42 });
  expect(db.update).toHaveBeenCalledExactlyOnceWith({ where: { _id: "p1" }, data });
  expect(saved).toEqual({ project: { ...project, ...data }, status });
});
