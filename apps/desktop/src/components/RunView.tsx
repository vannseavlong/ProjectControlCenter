import type { Run, RunEventRecord } from "@pcc/protocol";
import { Button, revealHidden } from "@pcc/ui";
import { ChevronRight, Square } from "lucide-react";
import { memo, useMemo, useState } from "react";
import { errorText, RUN_LABEL, timeAgo, toolLabel } from "../lib/format";
import { CUT, isOver } from "../lib/state";
import { Markdown } from "./Markdown";

/** Windows line ends are normal in command output, everything else hidden is shown. */
const plain = (text: string) => revealHidden(text.replaceAll("\r\n", "\n")).map((part) => part.text).join("");

type Step = { kind: "text"; key: number; text: string } | { kind: "tools"; key: number; tools: Tool[] };
interface Tool {
  id: string;
  tool: string;
  detail: string;
  /** Null while it runs. */
  result: { is_error: boolean; preview: string } | null;
}

/** Joins each tool call with its result, and neighbouring calls into one step. */
function toSteps(events: RunEventRecord[]): Step[] {
  const steps: Step[] = [];
  const tools = new Map<string, Tool>();
  for (const { event, seq } of events) {
    if (event.type === "text") steps.push({ kind: "text", key: seq ?? 0, text: event.text });
    else if (event.type === "tool_use") {
      const tool: Tool = { id: event.tool_use_id, tool: event.tool, detail: event.detail, result: null };
      tools.set(tool.id, tool);
      const last = steps.at(-1);
      if (last?.kind === "tools") last.tools.push(tool);
      else steps.push({ kind: "tools", key: seq ?? 0, tools: [tool] });
    } else if (event.type === "tool_result") {
      const tool = tools.get(event.tool_use_id);
      if (tool) tool.result = { is_error: event.is_error, preview: event.preview };
    }
  }
  return steps;
}

interface RunViewProps {
  run: Run;
  events: RunEventRecord[];
  draft: string | undefined;
  onStop: (runId: string) => Promise<boolean>;
  online: boolean;
  now: number;
}

/** One message to an agent and everything that came of it. Drawn again only when it changed: histories are long. */
export const RunView = memo(function RunView({ run, events, draft, onStop, online, now }: RunViewProps) {
  const steps = useMemo(() => toSteps(events), [events]);
  const lastText = steps.findLast((step) => step.kind === "text")?.text;
  const showResult = run.result !== null && run.result.trim() !== lastText?.trim();
  return (
    <article className="space-y-3">
      <div className="ml-auto w-fit max-w-[85%] rounded-lg bg-secondary px-3 py-2">
        <p className="whitespace-pre-wrap break-words text-sm">{run.instruction}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {timeAgo(run.started_at, now)}
          {run.command_id ? ", sent from the portal" : ""}
          {run.goal_id ? `, for a goal${run.task_id ? `, task ${run.task_id}` : ""}` : ""}
        </p>
      </div>
      {steps.map((step) =>
        step.kind === "text" ? <Markdown key={step.key} text={step.text} /> : <Tools key={step.key} tools={step.tools} over={isOver(run)} />,
      )}
      {draft && draft !== CUT ? <Markdown text={draft} /> : null}
      {showResult ? <Markdown text={run.result ?? ""} /> : null}
      <Footer run={run} onStop={onStop} online={online} />
    </article>
  );
});

function Tools({ tools, over }: { tools: Tool[]; over: boolean }) {
  const failed = tools.filter(({ result }) => result?.is_error).length;
  const last = tools.at(-1)!;
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={({ currentTarget }) => setOpen(currentTarget.open)} className="group rounded-md border border-border text-xs">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-muted-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3.5 shrink-0 transition-transform group-open:rotate-90" aria-hidden />
        <span className="shrink-0">
          {tools.length} action{tools.length === 1 ? "" : "s"}
          {failed > 0 ? `, ${failed} failed` : ""}
        </span>
        <span className="truncate font-mono">
          {plain(toolLabel(last.tool))} {plain(last.detail)}
        </span>
      </summary>
      <ul className="space-y-3 border-t border-border p-3">
        {(open ? tools : []).map(({ id, tool, detail, result }) => (
          <li key={id} className="space-y-1">
            <p className="font-mono text-foreground [overflow-wrap:anywhere]">
              {plain(toolLabel(tool))} <span className="whitespace-pre-wrap text-muted-foreground">{plain(detail)}</span>
            </p>
            {result ? (
              <pre className={`max-h-48 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere] ${result.is_error ? "text-destructive" : "text-muted-foreground"}`}>
                {plain(result.preview) || "No output"}
              </pre>
            ) : (
              <p className="text-muted-foreground">{over ? "No result was recorded." : "Running…"}</p>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

function Footer({ run, onStop, online }: Pick<RunViewProps, "run" | "onStop" | "online">) {
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (run.status === "done") return null;

  async function stop() {
    setStopping(true);
    setError(null);
    try {
      await onStop(run.id); // False: it ended by itself in the meantime.
    } catch (err) {
      setError(errorText(err));
      setStopping(false);
    }
  }

  const over = isOver(run);
  return (
    <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
      <span className={run.status === "failed" || run.status === "interrupted" ? "text-destructive" : undefined}>
        {!over && !online ? `Last known: ${RUN_LABEL[run.status]}` : stopping && !over ? "Stopping…" : RUN_LABEL[run.status]}
      </span>
      {over ? null : (
        <Button variant="secondary" className="h-7 px-2 text-xs" disabled={!online || stopping} onClick={() => void stop()}>
          <Square className="mr-1.5 size-3" aria-hidden /> {run.status === "queued" ? "Take back" : "Stop"}
        </Button>
      )}
      {error ? <span role="alert">{error}</span> : null}
    </div>
  );
}
