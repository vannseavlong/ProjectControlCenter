import { describe, expect, it } from "vitest";
import { formatRelativeTime, formatResponseTime } from "./format";

describe("formatResponseTime", () => {
  it("formats milliseconds and seconds", () => {
    expect(formatResponseTime(420)).toBe("420ms");
    expect(formatResponseTime(1500)).toBe("1.5s");
  });

  it("shows a dash for a missing time, including the null of an empty sheet cell", () => {
    expect(formatResponseTime(null)).toBe("—");
    expect(formatResponseTime(undefined)).toBe("—");
  });
});

describe("formatRelativeTime", () => {
  it("measures against the given moment and never invents an age", () => {
    const now = Date.parse("2026-12-24T12:00:00.000Z");
    expect(formatRelativeTime("2026-12-22T12:00:00.000Z", now)).toBe("2d ago");
    expect(formatRelativeTime(null, now)).toBe("never");
    expect(formatRelativeTime("not a date", now)).toBe("unknown");
  });
});
