import { expect, it, vi } from "vitest";

const findMany = vi.fn();
vi.mock("@pcc/db", () => ({ pingLogsTable: () => ({ findMany }), ValidationError: class extends Error {} }));

import { GET } from "./route";

it("asks for the newest 2,000 pings and returns those of the last 14 days, newest first", async () => {
  const at = (days: number) => ({ _id: String(days), _created_at: new Date(Date.now() - days * 86_400_000).toISOString() });
  findMany.mockResolvedValue([at(0), at(13), at(15)]);

  const body = await (await GET()).json();

  expect(findMany).toHaveBeenCalledWith({ orderBy: "_created_at", order: "desc", limit: 2000 });
  expect(body.pingLogs.map((log: { _id: string }) => log._id)).toEqual(["0", "13"]);
});
