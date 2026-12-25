import { expect, it, vi } from "vitest";

const findMany = vi.fn();
vi.mock("@pcc/db", () => ({ pingLogsTable: () => ({ findMany }), ValidationError: class extends Error {} }));

import { unpackPings } from "@/lib/ping-wire";
import { GET } from "./route";

it("asks for the newest 2,000 pings and returns those of the last 14 days, newest first", async () => {
  const at = (days: number) => ({ _id: String(days), project_id: `p${days}`, status: "success", _created_at: new Date(Date.now() - days * 86_400_000).toISOString() });
  findMany.mockResolvedValue([at(0), at(13), at(15)]);

  const body = await (await GET()).json();

  expect(findMany).toHaveBeenCalledWith({ orderBy: "_created_at", order: "desc", limit: 2000 });
  expect(unpackPings(body).map((ping) => ping.project_id)).toEqual(["p0", "p13"]);
});
