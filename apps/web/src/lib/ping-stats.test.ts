import type { PingLog, PingStatus } from "@pcc/types";
import { describe, expect, it } from "vitest";
import {
  buildResponseTimeTrend,
  failureStreak,
  lastKnown,
  PING_MAX_ROWS,
  pingPeriodLabel,
  pingsInWindow,
  pingStats,
} from "./ping-stats";

const NOW = Date.parse("2026-12-24T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;

function ping(hoursAgo: number, status: PingStatus, ms: number | null = 100, project_id = "a"): PingLog {
  const at = new Date(NOW - hoursAgo * HOUR).toISOString();
  // The sheet returns null for an empty cell although the type says undefined.
  return { _id: `${project_id}-${hoursAgo}`, project_id, status, response_time_ms: ms, _created_at: at, _updated_at: at } as PingLog;
}

describe("pingStats", () => {
  it("leaves timeouts and missing times out of the average but not out of the success rate", () => {
    const stats = pingStats([
      ping(1, "success", 100),
      ping(2, "error", 300),
      ping(3, "timeout", 10_000),
      ping(4, "success", null),
    ]);
    expect(stats).toEqual({ count: 4, successRate: 50, avgResponseMs: 200 });
  });

  it("has no rate or average without data", () => {
    expect(pingStats([])).toEqual({ count: 0, successRate: undefined, avgResponseMs: undefined });
    expect(pingStats([ping(1, "timeout", 10_000)]).avgResponseMs).toBeUndefined();
  });
});

describe("period", () => {
  it("keeps the last 14 days and drops unreadable timestamps", () => {
    const broken = { ...ping(1, "success"), _created_at: "not a date" };
    expect(pingsInWindow([ping(1, "success"), ping(13 * 24, "success"), ping(15 * 24, "success"), broken], NOW)).toHaveLength(2);
  });

  it("does not claim 14 days when the row cap cut the list", () => {
    expect(pingPeriodLabel(10)).toBe("last 14 days");
    expect(pingPeriodLabel(PING_MAX_ROWS)).toBe("newest 2,000 pings");
  });
});

describe("buildResponseTimeTrend", () => {
  it("averages per day, oldest first, skipping timeouts and days without a measurement", () => {
    const trend = buildResponseTimeTrend(
      [ping(1, "success", 100), ping(2, "success", 200), ping(25, "timeout", 10_000), ping(49, "success", 400), ping(50, "success", null)],
      NOW,
    );
    expect(trend.map((point) => point.value)).toEqual([400, 150]);
  });
});

describe("failureStreak", () => {
  it("counts failures from the newest check back to the first success, in any input order", () => {
    const logs = [ping(4, "error"), ping(1, "error"), ping(3, "success"), ping(2, "timeout")];
    expect(failureStreak(logs, "a", NOW)).toBe(2);
  });

  it("is zero after a success and ignores other projects", () => {
    expect(failureStreak([ping(1, "success"), ping(2, "error")], "a", NOW)).toBe(0);
    expect(failureStreak([ping(1, "error", 100, "b")], "a", NOW)).toBe(0);
    expect(failureStreak([], "a", NOW)).toBe(0);
  });

  it("claims nothing from failures older than 12 hours", () => {
    expect(failureStreak([ping(48, "error"), ping(49, "error")], "a", NOW)).toBe(0);
    expect(failureStreak([ping(1, "error"), ping(13, "error")], "a", NOW)).toBe(1);
  });
});

describe("lastKnown", () => {
  const at = (minute: number) => new Date(Date.UTC(2027, 0, 1, 0, minute)).toISOString();
  const project = { _id: "a", status: "up" as const, last_checked: at(0) };
  const ping = (minute: number, status: PingLog["status"], project_id = "a"): PingLog => ({
    _id: `${minute}`, _created_at: at(minute), _updated_at: at(minute), project_id, status,
  });

  it("lets a clearly newer ping override the stored status", () => {
    expect(lastKnown(project, [ping(30, "error"), ping(10, "timeout")])).toEqual({ status: "down", last_checked: at(30) });
  });
  it("keeps the stored status for older pings, the same check and other projects", () => {
    expect(lastKnown(project, [ping(0.5, "error"), ping(30, "error", "b")])).toEqual({ status: "up", last_checked: at(0) });
  });
  it("uses the ping when the project was never checked", () => {
    expect(lastKnown({ _id: "a", status: "unknown", last_checked: undefined }, [ping(5, "success")]).status).toBe("up");
  });
});
