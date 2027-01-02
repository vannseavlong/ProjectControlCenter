import { Button } from "@pcc/ui";
import { useEffect, useRef, useState } from "react";
import { errorText } from "../lib/format";
import { shell } from "../lib/shell";
import { isWorking } from "../lib/state";
import type { Runtime } from "../lib/useRuntime";

/** How long the old runtime may take to end before the app restarts anyway. */
const STOP_WAIT_MS = 15_000;

type Phase = "found" | "installing" | "installed" | "restarting";

/** Says that a new version is there, and installs it. The runtime comes with the app, so it is replaced too, never while agents work. */
export function UpdateBar({ runtime }: { runtime: Runtime }) {
  const [version, setVersion] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("found");
  const [percent, setPercent] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [hidden, setHidden] = useState<string | null>(null);

  const online = runtime.state.connection === "open";
  const working = online && isWorking(runtime.state);
  /** For the steps after the download, which see only what was true at its start otherwise. */
  const latest = useRef({ online, working });
  useEffect(() => {
    latest.current = { online, working };
  }, [online, working]);

  useEffect(() => {
    const ends = [shell.update.onFound(setVersion), shell.update.onProgress(setPercent)];
    void shell.update.found().then((found) => found && setVersion(found), () => {});
    return () => ends.forEach((end) => void end.then((stop) => stop(), () => {}));
  }, []);

  async function restart() {
    setPhase("restarting");
    if (latest.current.online) {
      await runtime.shutdown().catch(() => {}); // Otherwise the old one goes on.
      const until = Date.now() + STOP_WAIT_MS;
      while (latest.current.online && Date.now() < until) await new Promise((done) => setTimeout(done, 200));
    }
    try {
      await shell.update.restart();
    } catch (err) {
      setError(errorText(err));
      setPhase("installed");
    }
  }

  async function install() {
    setError(null);
    setPercent(0);
    setPhase("installing");
    try {
      await shell.update.install();
    } catch (err) {
      setError(`The update was not installed. ${errorText(err)}`);
      setPhase("found");
      return;
    }
    if (latest.current.working) setPhase("installed");
    else await restart();
  }

  if (!version || (hidden === version && phase === "found")) return null;
  return (
    <div role="status" className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 border-b border-border bg-sidebar px-4 py-2 text-sm">
      {phase === "installing" ? (
        <span>{percent < 100 ? `Downloading version ${version}, ${percent}%` : `Installing version ${version}…`}</span>
      ) : phase === "restarting" ? (
        <span>Restarting…</span>
      ) : (
        <>
          <span>
            Version {version} is {phase === "installed" ? "installed" : "available"}.
            {working ? ` You can ${phase === "installed" ? "restart" : "update"} when your agents are done.` : ""}
          </span>
          <Button className="h-7" disabled={working} onClick={() => void (phase === "installed" ? restart() : install())}>
            {phase === "installed" ? "Restart" : "Update and restart"}
          </Button>
          {phase === "found" ? (
            <Button variant="ghost" className="h-7" onClick={() => setHidden(version)}>
              Later
            </Button>
          ) : null}
        </>
      )}
      {error ? (
        <span role="alert" className="text-destructive [overflow-wrap:anywhere]">
          {error}
        </span>
      ) : null}
    </div>
  );
}
