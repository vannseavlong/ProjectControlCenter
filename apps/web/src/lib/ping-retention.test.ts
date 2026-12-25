import { deletePingLogsBefore } from "@pcc/db";
import { beforeEach, expect, it } from "vitest";
import { createFakeSheet } from "@/test/fake-sheet";
import { PING_RETENTION_DAYS, PING_WINDOW_DAYS } from "./ping-stats";

const { tabs, calls, install } = createFakeSheet();
const HEADER = ["project_id", "_id", "_created_at"];
const day = (n: number) => ["p", `id${n}`, new Date(Date.UTC(2027, 0, n)).toISOString()];
const later = () => Date.now() + 60_000;
const cutoff = Date.UTC(2027, 0, 10);

beforeEach(() => {
  install();
  tabs.clear();
  calls.length = 0;
  tabs.set("projects", [["_id"], ["a"], ["b"], ["c"]]);
});

it("removes only the old block, in one request, and leaves other tabs alone", async () => {
  tabs.set("ping_logs", [HEADER, day(1), day(2), day(9), day(10), day(11)]);
  expect(await deletePingLogsBefore(cutoff, later())).toBe(3);
  expect(tabs.get("ping_logs")).toEqual([HEADER, day(10), day(11)]);
  expect(tabs.get("projects")).toHaveLength(4);
  expect(calls.filter((call) => call.startsWith("delete"))).toEqual(["delete block ping_logs"]);
});

it("stops at a row whose time can't be read", async () => {
  tabs.set("ping_logs", [HEADER, day(1), ["p", "x", ""], day(2)]);
  expect(await deletePingLogsBefore(cutoff, later())).toBe(1);
  expect(tabs.get("ping_logs")).toHaveLength(3);
});

it("deletes nothing when nothing is old, the tab is empty, or there is no time column", async () => {
  for (const rows of [[HEADER, day(12)], [HEADER], [], [["project_id"], ["p"]]]) {
    tabs.set("ping_logs", rows);
    expect(await deletePingLogsBefore(cutoff, later())).toBe(0);
  }
  expect(calls.some((call) => call.startsWith("delete"))).toBe(false);
});

it("deletes nothing once the time is up, and reports an unreadable first row", async () => {
  tabs.set("ping_logs", [HEADER, day(1)]);
  await expect(deletePingLogsBefore(cutoff, Date.now() - 1)).rejects.toThrow("ran out of time");
  tabs.set("ping_logs", [HEADER, [], day(1)]);
  await expect(deletePingLogsBefore(cutoff, later())).rejects.toThrow("row 2");
  expect(calls.some((call) => call.startsWith("delete"))).toBe(false);
});

it("never deletes what the screens show", () => {
  expect(PING_RETENTION_DAYS).toBeGreaterThan(PING_WINDOW_DAYS);
});
