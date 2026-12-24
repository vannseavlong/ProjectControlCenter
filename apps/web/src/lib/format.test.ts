import { describe, expect, it } from "vitest";
import { formatResponseTime } from "./format";

describe("formatResponseTime", () => {
  it("formats milliseconds and seconds", () => {
    expect(formatResponseTime(420)).toBe("420ms");
    expect(formatResponseTime(1500)).toBe("1.5s");
  });
});
