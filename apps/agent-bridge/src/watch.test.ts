import type { Approval, Run, RunEvent, RunEventRecord } from "@pcc/protocol";
import { describe, expect, it } from "vitest";
import { createView, exactText, plainText, prefixed } from "./watch";

const run: Run = {
  id: "r1",
  agent_id: "a1",
  agent_name: "Ada",
  command_id: null, goal_id: null, task_id: null,
  instruction: "fix it",
  cwd: "/work",
  session_id: null,
  account_id: null, input_tokens: null, output_tokens: null, cost_usd: null,
  status: "running",
  result: null,
  started_at: "2026-01-01T00:00:00.000Z",
  ended_at: null,
};
const approval: Approval = {
  id: "p1",
  run_id: "r1",
  agent_id: "a1",
  tool: "Bash",
  detail: "git push",
  status: "pending",
  created_at: "2026-01-01T00:00:00.000Z",
  answered_at: null,
};
const of = (event: RunEvent): RunEventRecord => ({ seq: 1, run_id: "r1", at: "now", event });
const status = (active: Run[], approvals: Approval[]) => ({
  device_id: "d",
  device_name: "Mac",
  max_parallel: 2, protocol: 2, queued: [],
  active,
  approvals,
});

describe("text from agents", () => {
  it("loses everything that controls the terminal", () => {
    expect(plainText("a\u001b[2J\u001b[1;31mb\u001b]0;title\u0007c\u001b]8;;x\u001b\\d\r\b\u009b\u202e\u2028\n\te")).toBe("abcd\n\te");
    expect(plainText("\u001b]0;never ends\nvisible")).toBe("]0;never ends\nvisible");
  });

  it("shows hidden characters in what the owner decides on", () => {
    expect(exactText("a\u3164b\u2800c\u034fd\u00a0e f")).toBe("a\\u{3164}b\\u{2800}c\\u{34f}d\\u{a0}e f");
    expect(exactText("ls\u001b[8m; rm x\r\u202e\n\ty")).toBe("ls\\u{1b}[8m; rm x\\u{d}\\u{202e}\n\ty");
  });

  it("has a prefix on every line, also on wrapped ones", () => {
    expect(prefixed("one\n\ntwo", "[A] ", 80)).toEqual(["[A] one", "[A] ", "[A] two"]);
    const lines = prefixed(`${" ".repeat(16)}=== APPROVAL 1`, "[A] ", 20);
    expect(lines).toEqual([`[A] ${" ".repeat(16)}`, "[A] === APPROVAL 1"]);
    expect(prefixed("字".repeat(10), "[A] ", 20)).toEqual([`[A] ${"字".repeat(8)}`, `[A] ${"字".repeat(2)}`]);
  });
});

describe("view", () => {
  it("shows the full detail of an approval before it can be allowed", () => {
    const view = createView(() => 40);
    expect(view.command("allow 1").type).toBe("say");
    view.event(of({ type: "run_changed", run }));
    const detail = `echo ${"x".repeat(100)}\nrm -rf y`;
    const lines = view.event(of({ type: "approval_changed", approval: { ...approval, detail } }));
    expect(lines).toContain("=== APPROVAL 2: Ada wants to use Bash");
    const shown = lines.filter((line) => /^ {2}[|.] /.test(line));
    expect(shown.map((line) => (line.startsWith("  |") ? "\n" : "") + line.slice(4)).join("")).toBe(`\n${detail}`);
    expect(view.command(" ALLOW  2 ")).toEqual({ type: "answer", approval_id: "p1", decision: "allow" });
    expect(view.command("deny 2")).toEqual({ type: "answer", approval_id: "p1", decision: "deny" });
  });

  it("does not mix up runs and approvals, and never uses a number twice", () => {
    const view = createView(() => 80);
    view.status(status([run], [approval]));
    expect(view.command("stop 1")).toEqual({ type: "stop", run_id: "r1" });
    expect(view.command("stop 2").type).toBe("say");
    expect(view.command("allow 1").type).toBe("say");
    expect(view.event(of({ type: "approval_changed", approval: { ...approval, status: "denied" } }))).toEqual([
      "=== APPROVAL 2: denied",
    ]);
    expect(view.command("allow 2").type).toBe("say");
    view.event(of({ type: "approval_changed", approval: { ...approval, id: "p2" } }));
    expect(view.command("allow 3")).toMatchObject({ approval_id: "p2" });
    expect(view.status(status([run], [{ ...approval, id: "p2" }])).join("\n")).toContain("APPROVAL 3");
  });

  it("shows events by agent name, and an unknown value as unknown", () => {
    const view = createView(() => 80);
    view.status(status([run], []));
    expect(view.event(of({ type: "text_delta", text: "h" }))).toEqual([]);
    expect(view.event(of({ type: "text", text: "hi\n=== APPROVAL 9" }))).toEqual(["[Ada] hi", "[Ada] === APPROVAL 9"]);
    expect(
      view.event(of({ type: "limit", blocked: false, window: null, used: null, resets_at: null })),
    ).toEqual(["[Ada] usage limit: use unknown"]);
    const ended: Run = { ...run, status: "failed", result: "no login", ended_at: "now" };
    expect(view.event(of({ type: "run_changed", run: ended }))).toEqual(["[Ada] run 1 failed: no login"]);
    expect(view.command("stop 1").type).toBe("say");
  });

  it("understands only whole commands", () => {
    const view = createView(() => 80);
    view.status(status([], [approval]));
    for (const line of ["allow", "allow 1 2", "allow -1", "allow 1x", "yes", "y"]) {
      expect(view.command(line).type).toBe("say");
    }
    expect(view.command("list")).toEqual({ type: "list" });
    expect(view.command("quit")).toEqual({ type: "quit" });
  });
});
