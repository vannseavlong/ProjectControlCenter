import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@pcc/db", () => ({ ValidationError: class extends Error {} }));

import { rejectUnauthorizedCron } from "./cron-auth";

const request = (authorization?: string) =>
  new Request("http://localhost/api/cron/health-check", { headers: authorization ? { authorization } : {} });

describe("rejectUnauthorizedCron", () => {
  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    vi.stubEnv("NODE_ENV", "production");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("lets the right secret through", () => {
    expect(rejectUnauthorizedCron(request("Bearer s3cret"))).toBeNull();
  });

  it.each([undefined, "", "Bearer ", "s3cret", "Bearer s3creT", "Bearer s3cret-longer"])("refuses %j", (header) => {
    expect(rejectUnauthorizedCron(request(header))?.status).toBe(401);
  });

  it.each(["", undefined])("refuses every request in production when the secret is %j", async (secret) => {
    vi.stubEnv("CRON_SECRET", secret);
    const res = rejectUnauthorizedCron(request("Bearer undefined"));
    expect(res?.status).toBe(500);
    expect(await res?.text()).toContain("CRON_SECRET");
  });

  it("allows a missing secret in local development only", () => {
    vi.stubEnv("CRON_SECRET", "");
    vi.stubEnv("NODE_ENV", "development");
    expect(rejectUnauthorizedCron(request())).toBeNull();
  });

  it("still checks the secret in development when one is set", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(rejectUnauthorizedCron(request())?.status).toBe(401);
  });
});
