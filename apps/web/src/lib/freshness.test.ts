import { describe, expect, it } from "vitest";
import { currentStatus, isFresh, STALE_AFTER_MS, statusLabel } from "./freshness";

const NOW = Date.parse("2026-12-24T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const HOUR = 60 * 60 * 1000;

describe("isFresh", () => {
  it("accepts a check up to the limit and refuses one just past it", () => {
    expect(isFresh(ago(0), NOW)).toBe(true);
    expect(isFresh(ago(STALE_AFTER_MS), NOW)).toBe(true);
    expect(isFresh(ago(STALE_AFTER_MS + 1), NOW)).toBe(false);
  });

  it("refuses missing and unreadable times", () => {
    for (const value of [null, undefined, "", 0, "not a date"]) expect(isFresh(value, NOW)).toBe(false);
  });

  it("tolerates a slow browser clock but not a time far in the future", () => {
    expect(isFresh(ago(-HOUR), NOW)).toBe(true);
    expect(isFresh(ago(-48 * HOUR), NOW)).toBe(false);
  });
});

describe("currentStatus", () => {
  it("keeps a fresh status and turns stale, unchecked or empty ones into unknown", () => {
    expect(currentStatus("up", ago(HOUR), NOW)).toBe("up");
    expect(currentStatus("down", ago(HOUR), NOW)).toBe("down");
    expect(currentStatus("up", ago(48 * HOUR), NOW)).toBe("unknown");
    expect(currentStatus("up", null, NOW)).toBe("unknown");
    expect(currentStatus("up", "not a date", NOW)).toBe("unknown");
    expect(currentStatus(null, ago(HOUR), NOW)).toBe("unknown");
  });
});

describe("statusLabel", () => {
  it("says the age once the status is stale", () => {
    expect(statusLabel("up", ago(HOUR), NOW)).toBe("up");
    expect(statusLabel("up", ago(48 * HOUR), NOW)).toBe("last seen up 2d ago");
    expect(statusLabel("down", ago(13 * HOUR), NOW)).toBe("last seen down 13h ago");
    expect(statusLabel("unknown", ago(48 * HOUR), NOW)).toBe("last checked 2d ago");
  });

  it("does not invent an age", () => {
    expect(statusLabel("up", null, NOW)).toBe("never checked");
    expect(statusLabel("up", "not a date", NOW)).toBe("check time unreadable");
  });
});
