import type { PingLog } from "@pcc/types";
import { expect, it } from "vitest";
import { packPings, unpackPings } from "./ping-wire";

const log = (id: string, minute: number, project_id: string, extra: Partial<PingLog> = {}): PingLog => {
  const at = new Date(Date.UTC(2027, 0, 1, 0, minute)).toISOString();
  return { _id: id, _created_at: at, _updated_at: at, project_id, status: "success", response_time_ms: 120, ...extra };
};

it("keeps every value the screens use, newest first across projects", () => {
  const logs = [log("3", 3, "a", { status: "timeout" }), log("2", 2, "b", { status: "error", response_time_ms: undefined }), log("1", 1, "a")];
  const result = unpackPings(JSON.parse(JSON.stringify(packPings(logs))));
  const used = ({ project_id, status, response_time_ms, _created_at }: Omit<PingLog, "_id" | "_updated_at">) => ({
    project_id,
    status,
    response_time_ms,
    _created_at,
  });
  expect(result.map(used)).toEqual(logs.map(used));
});

it("gives pings of the same moment different ids", () => {
  const ids = unpackPings(packPings([log("1", 1, "a"), log("2", 1, "a")])).map((ping) => ping._id);
  expect(new Set(ids).size).toBe(2);
});

it("is at least five times smaller than the rows themselves", () => {
  const id = (n: number) => `V1StGXR8_Z5jdHi6B-${String(n).padStart(3, "0")}`;
  const logs = Array.from({ length: 1000 }, (_, i) => log(id(i), i, id(i % 7)));
  expect(JSON.stringify(packPings(logs)).length * 5).toBeLessThan(JSON.stringify({ pingLogs: logs }).length);
});
