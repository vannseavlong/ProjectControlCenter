import { Button } from "@pcc/ui";
import { LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { errorText } from "../lib/format";
import { shell, type RuntimeInfo } from "../lib/shell";
import { startProblem } from "../lib/start-problem";

/** How long a start may take before the owner is told: the first answer from Google is slow. */
const SLOW_START_MS = 20_000;

/** Once per window: after "Stop runtime" the owner decides when it starts again. */
let startedByItself = false;

/** Shown while there is no connection. Starts the runtime, and says what to do when that does not work. */
export function StartRuntime({ auto }: { auto: boolean }) {
  const [info, setInfo] = useState<RuntimeInfo | null>(null);
  /** When the current attempt began. */
  const [since, setSince] = useState<number | null>(null);
  const [slow, setSlow] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (since === null) return;
    const timer = setTimeout(() => setSlow(true), SLOW_START_MS);
    return () => clearTimeout(timer);
  }, [since]);

  const start = useCallback(async () => {
    setError(null);
    setSlow(false);
    setSince(Date.now());
    try {
      await shell.startRuntime();
    } catch (err) {
      setError(errorText(err));
      setSince(null);
    }
  }, []);

  useEffect(() => {
    const read = async () => {
      try {
        const next = await shell.runtimeInfo();
        setInfo(next);
        if (!auto || !next.has_env_file || startedByItself) return;
        startedByItself = true;
        await start();
      } catch (err) {
        setError(errorText(err));
      }
    };
    void read();
    const timer = setInterval(() => void read(), 1_000);
    return () => clearInterval(timer);
  }, [auto, start]);

  async function signIn() {
    setError(null);
    setSigningIn(true);
    try {
      await shell.signIn();
      await start();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSigningIn(false);
    }
  }

  if (!info && !error) return null; // Takes a moment only.
  const ready = info?.has_env_file ?? false;
  const problem = info && since !== null ? startProblem(info.log_tail, since) : null;

  let title = "Your agents are not running";
  let text = "Start them to send messages and see what they do. They keep working when you close this window.";
  let action = <Button onClick={() => void start()}>Start</Button>;
  if (info && !ready) {
    title = "Connect your Google Sheet";
    text = "Your agents and projects are in a Google Sheet. This Mac needs its access file once.";
    action = <SetUp envFile={info.env_file} />;
  } else if (signingIn) {
    title = "Continue in your browser";
    text = "Sign in with the Google account that owns your sheet. This window goes on by itself after that.";
    action = (
      <Button variant="secondary" onClick={() => void shell.cancelSignIn()}>
        Cancel
      </Button>
    );
  } else if (problem) {
    ({ title, text } = problem);
    action =
      problem.fix === "sign_in" ? (
        <Button onClick={() => void signIn()}>Sign in with Google</Button>
      ) : (
        <Button onClick={() => void start()}>Try again</Button>
      );
  } else if (since !== null) {
    title = "Starting your agents…";
    text = slow ? "This takes longer than usual. You can wait, or try again." : "This takes a few seconds.";
    action = slow ? <Button onClick={() => void start()}>Try again</Button> : <LoaderCircle className="size-5 animate-spin text-muted-foreground" aria-hidden />;
  }

  return (
    <div className="flex h-full overflow-y-auto p-8">
      <div className="m-auto flex w-full max-w-md flex-col items-center gap-5 text-center">
        <div role="status" className="space-y-2">
          <h1 className="text-xl font-semibold">{title}</h1>
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{text}</p>
        </div>
        {action}
        {error ? (
          <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">
            {error}
          </p>
        ) : null}
        {info?.log_tail && (problem || slow) && !signingIn ? (
          <details className="w-full text-xs text-muted-foreground">
            <summary className="cursor-pointer">Details</summary>
            <p className="mt-2 select-text">{info.log_file}</p>
            <pre className="mt-2 max-h-52 select-text overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-left font-mono [overflow-wrap:anywhere]">
              {info.log_tail}
            </pre>
          </details>
        ) : null}
      </div>
    </div>
  );
}

function SetUp({ envFile }: { envFile: string }) {
  const folder = envFile.replace(/\/[^/]*$/, "");
  return (
    <div className="w-full space-y-3 text-left text-sm">
      <p>
        If the app works on another Mac, copy <span className="select-text font-mono text-xs">{envFile}</span> from there to the same place here, for
        example with AirDrop. It holds keys to your sheet, so don&apos;t send it by chat or email.
      </p>
      <p>Or, with the project on this Mac, run this in its folder:</p>
      <pre className="select-text whitespace-pre-wrap rounded-md bg-muted p-3 font-mono text-xs [overflow-wrap:anywhere]">
        {`mkdir -p "${folder}" && cp apps/agent-bridge/.env "${envFile}" && chmod 600 "${envFile}"`}
      </pre>
      <p className="text-muted-foreground">This window goes on by itself once the file is there.</p>
    </div>
  );
}
