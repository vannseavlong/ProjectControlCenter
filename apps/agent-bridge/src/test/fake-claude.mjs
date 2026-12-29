#!/usr/bin/env node
// Stands in for the Claude CLI. Behaves like version 2.1.358 where the bridge depends on it.
import console from "node:console";
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import process from "node:process";
import { setInterval } from "node:timers";

const args = process.argv.slice(2);
const after = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const prompt = after("-p") ?? "";
appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify(args)}\n`);

const print = (result, extra = {}) =>
  console.log(JSON.stringify({ result, is_error: false, total_cost_usd: 0.01, permission_denials: [], ...extra }));

if (after("--resume") === "gone") {
  console.error("No conversation found with session ID: gone");
  process.exit(1);
} else if (prompt.includes("HANG")) {
  process.on("SIGINT", () => {
    if (prompt.includes("IGNORE")) return;
    print("", { is_error: false });
    process.exit(0);
  });
  if (prompt.includes("IGNORE")) process.on("SIGTERM", () => {});
  setInterval(() => {}, 1000);
} else if (prompt.includes("QUOTE")) {
  print("The text is: No conversation found with session ID", { is_error: true });
  process.exit(1);
} else if (prompt.includes("SERVER")) {
  // Leaves a program behind that holds the output open for longer than the time limit.
  spawn("sleep", ["3"], { stdio: ["ignore", "inherit", "inherit"], detached: true }).unref();
  print("Started it.");
} else if (prompt.includes("BLOCKED")) {
  const denial = { tool_name: "Bash", tool_input: { command: "git push" } };
  print("Could not push.", { permission_denials: [denial, denial] });
} else {
  print("All good.");
}
