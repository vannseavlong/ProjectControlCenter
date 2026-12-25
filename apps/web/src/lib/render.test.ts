import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pingHealth, wakeService } from "./render";

const fetchMock = vi.fn();
const reply = (status: number) => new Response(null, { status });

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("stops at a 429 instead of sending more requests", async () => {
  fetchMock.mockResolvedValue(reply(429));
  const result = await pingHealth("https://api.example.com");
  expect(result).toMatchObject({ ok: false, statusCode: 429, timedOut: false, healthEndpointDetected: null });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("still tries the other paths after a 500", async () => {
  fetchMock.mockResolvedValue(reply(500));
  const result = await pingHealth("https://api.example.com");
  expect(result).toMatchObject({ ok: false, statusCode: 500, healthEndpointDetected: null });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it("waits longer between wake-ups after a 429", async () => {
  fetchMock.mockResolvedValueOnce(reply(429)).mockResolvedValue(reply(200));
  const wake = wakeService("https://api.example.com");
  await vi.advanceTimersByTimeAsync(14_000);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(await wake).toMatchObject({ ok: true, attempts: 2 });
});
