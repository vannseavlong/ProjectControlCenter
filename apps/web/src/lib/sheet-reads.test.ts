import { expect, it, vi } from "vitest";
import { dropPendingReads, getAdapter, projectsTable } from "@pcc/db";

it("a read that never answers blocks later reads only until it is dropped", async () => {
  for (const name of [
    "ADMIN_SHEET_ID",
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "GOOGLE_REDIRECT_URI",
    "ADMIN_OAUTH_REFRESH_TOKEN",
  ]) {
    vi.stubEnv(name, "test");
  }
  const get = vi
    .fn()
    .mockReturnValueOnce(new Promise(() => {}))
    .mockResolvedValue({ data: { values: [["_id", "project_name"], ["1", "Alive"]] } });
  Reflect.set(getAdapter().getClient(), "sheets", { spreadsheets: { values: { get } } });

  void projectsTable().findMany();
  await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(1));
  dropPendingReads("projects");
  expect(await projectsTable().findMany()).toMatchObject([{ project_name: "Alive" }]);
});
