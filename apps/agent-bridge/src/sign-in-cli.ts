import { spawn } from "node:child_process";
import process from "node:process";
import { signIn } from "./sign-in";

/**
 * Started by the desktop app with the path of bridge.env. Exit code 0: signed in. Otherwise stdout says why not.
 * Ends when stdin closes, which is how the app cancels it, and what happens when the app quits.
 */
const WAIT_MS = 10 * 60_000;

const cancel = new AbortController();
process.stdin.on("end", () => cancel.abort(new Error("The sign-in was cancelled."))).resume();
const timer = setTimeout(() => cancel.abort(new Error("The sign-in took too long. Please try again.")), WAIT_MS);

const open = (url: string) =>
  new Promise<void>((resolve, reject) => {
    spawn("/usr/bin/open", [url], { stdio: "ignore" })
      .on("error", reject)
      .on("exit", (code) => (code === 0 ? resolve() : reject(new Error("open failed"))));
  });

signIn({ envFile: process.argv[2] ?? "", open, signal: cancel.signal }).then(
  () => process.exit(0),
  (err: unknown) => {
    clearTimeout(timer);
    process.stdout.write(err instanceof Error ? err.message : String(err), () => process.exit(1));
  },
);
