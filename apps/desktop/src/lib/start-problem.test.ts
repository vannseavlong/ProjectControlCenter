import { expect, it } from "vitest";
import { startProblem } from "./start-problem";

const at = Date.parse("2027-01-02T09:00:00.000Z");
const failed = (error: string, timestamp = "2027-01-02T09:00:02.000Z") =>
  JSON.stringify({ timestamp, level: "error", message: "startup check failed, exiting", error });

it("asks for a new sign-in when Google refuses the saved one", () => {
  expect(startProblem(`noise from the shell\n${failed("invalid_grant")}\n`, at)?.fix).toBe("sign_in");
});

it("does not show a failure from an earlier start", () => {
  expect(startProblem(failed("invalid_grant", "2026-12-30T03:40:26.818Z"), at)).toBeNull();
});

it("knows a missing connection, and passes on what it does not know", () => {
  expect(startProblem(failed("getaddrinfo ENOTFOUND oauth2.googleapis.com"), at)?.title).toBe("Can’t reach Google");
  expect(startProblem(failed("claude is not installed"), at)).toMatchObject({ text: "claude is not installed", fix: "retry" });
});

it("is quiet while it starts", () => {
  expect(startProblem('null\n{"timestamp":"2027-01-02T09:00:01.000Z","level":"info","message":"agent-bridge starting"}', at)).toBeNull();
});
