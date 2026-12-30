import { Button, Card } from "@pcc/ui";
import { useEffect, useState } from "react";
import { errorText } from "../lib/format";
import { shell, type RuntimeInfo } from "../lib/shell";

/** How long a start may take before the log is worth a look: the first sign-in to Google is slow. */
const SLOW_START_MS = 15_000;

/** Shown while there is no connection: how to set the runtime up, start it, and see why it did not start. */
export function StartRuntime() {
  const [info, setInfo] = useState<RuntimeInfo | null>(null);
  const [started, setStarted] = useState(false);
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const read = () => shell.runtimeInfo().then(setInfo, (err: unknown) => setError(errorText(err)));
    void read();
    const timer = setInterval(read, 2_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!started) return;
    const timer = setTimeout(() => setSlow(true), SLOW_START_MS);
    return () => clearTimeout(timer);
  }, [started]);

  async function start() {
    setError(null);
    setSlow(false);
    setStarted(true);
    try {
      await shell.startRuntime();
    } catch (err) {
      setError(errorText(err));
      setStarted(false);
    }
  }

  return (
    <div className="flex h-full items-center justify-center overflow-y-auto p-6">
      <Card className="w-full max-w-xl space-y-4 p-6">
        <h1 className="text-lg font-semibold">The agent runtime is not running</h1>
        <p className="text-sm text-muted-foreground">
          It runs your agents on this computer, and goes on when you close this window. This app connects as soon as it is up.
        </p>
        {info && !info.has_env_file ? (
          <div className="space-y-2 text-sm">
            <p>First, give it access to your Google Sheet. In the project folder, run this once in a terminal:</p>
            <pre className="select-text whitespace-pre-wrap rounded-md bg-muted p-3 font-mono text-xs [overflow-wrap:anywhere]">
              mkdir -p &quot;{info.env_file.replace(/\/[^/]*$/, "")}&quot; && cp apps/agent-bridge/.env &quot;{info.env_file}&quot; && chmod 600 &quot;
              {info.env_file}&quot;
            </pre>
            <p className="text-muted-foreground">
              No project folder on this Mac? Copy {info.env_file} from a Mac where the app already works to the same place here, for example with
              AirDrop. It holds the keys to your Google Sheet, so don&apos;t send it by chat or email.
            </p>
          </div>
        ) : null}
        <Button disabled={!info?.has_env_file || (started && !slow)} onClick={() => void start()}>
          {started ? (slow ? "Start again" : "Starting…") : "Start the runtime"}
        </Button>
        {error ? (
          <p role="alert" className="break-words text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {slow ? <p className="text-sm text-status-sleeping">This takes longer than usual. The log may say why.</p> : null}
        {info?.log_tail ? (
          <details className="text-xs text-muted-foreground" open={slow}>
            <summary className="cursor-pointer">Log ({info.log_file})</summary>
            <pre className="mt-2 max-h-52 select-text overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 font-mono [overflow-wrap:anywhere]">
              {info.log_tail}
            </pre>
          </details>
        ) : null}
      </Card>
    </div>
  );
}
