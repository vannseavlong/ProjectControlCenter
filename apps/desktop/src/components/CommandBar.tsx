import { Button, cn } from "@pcc/ui";
import { Mic, Volume2, VolumeX, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { EXAMPLES, forSpeech, readReply, understand, type Action, type Command, type Context, type Place } from "../lib/commands";
import { errorText } from "../lib/format";
import { isOver, knownAgents } from "../lib/state";
import { useSpeech } from "../lib/useSpeech";
import type { Runtime } from "../lib/useRuntime";

interface CommandBarProps {
  runtime: Runtime;
  context: Context;
  now: number;
  onOpen: (place: Place) => void;
}

/** What is shown below the bar. `spoken`: it was said, so answers are read aloud too. */
type Shown = { command: Command; spoken: boolean } | { problem: string } | { note: string };

export function CommandBar({ runtime, context, now, onOpen }: CommandBarProps) {
  const { state, call } = runtime;
  const [text, setText] = useState("");
  const [shown, setShown] = useState<Shown | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  /** Runs begun by voice, whose end is read aloud. True once a question of theirs was announced. */
  const [followed] = useState(() => new Map<string, boolean>());
  const [followedCount, setFollowedCount] = useState(0);
  const online = state.connection === "open";

  const speech = useSpeech({
    onText: setText,
    onEnd: (heard, error) => {
      if (error) setShown({ problem: error });
      if (heard) {
        setText(heard);
        handle(heard, true);
      }
    },
  });
  const { say, listening } = speech;

  function show(command: Command, spoken: boolean) {
    setShown({ command, spoken });
    if (command.kind === "open") {
      onOpen(command.place);
      setText("");
      setShown(command.text ? { note: command.text } : null);
    }
    if (!spoken) return;
    if (command.kind === "answer") say(command.text);
    if (command.kind === "confirm") say(command.click ? `${command.title}? Click to confirm.` : command.action.type === "send" ? `${command.title}: ${forSpeech(command.detail)}` : `${command.title}?`);
    if (command.kind === "choose") say(command.question);
    if (command.kind === "unknown") say("I did not understand that.");
  }

  function handle(said: string, spoken: boolean) {
    if (busy) return;
    const open = shown && "command" in shown && shown.command.kind === "confirm" ? shown.command : null;
    const reply = readReply(said);
    if (reply === "no") return dismiss();
    if (reply === "yes") {
      setText("");
      if (!open) return setShown({ note: "There is nothing to confirm." });
      // Also when typed: dictation of the system types too.
      if (!open.click) return void act(open.action, open.title, spoken);
      return spoken ? say("This one needs a click.") : undefined;
    }
    show(understand(said, state, context, now), spoken);
  }

  async function act(action: Action, title: string, spoken: boolean) {
    setBusy(true);
    try {
      const note = await run(action, spoken);
      setText("");
      setShown({ note: note ?? `${title}: done.` });
      if (spoken) say(note ?? "Done.");
    } catch (err) {
      setShown({ problem: errorText(err) });
      if (spoken) say("That did not work.");
    } finally {
      setBusy(false);
    }
  }

  /** Returns what to say instead of "done". */
  async function run(action: Action, spoken: boolean): Promise<string | null> {
    switch (action.type) {
      case "send": {
        const { id, agent_name } = await call("runs.start", { agent_id: action.agentId, instruction: action.text });
        if (spoken) {
          followed.set(id, false);
          setFollowedCount((count) => count + 1); // It can be over already.
        }
        return `Sent to ${agent_name}.`;
      }
      case "stop": {
        const stopped = await Promise.all(action.runIds.map((run_id) => call("runs.stop", { run_id })));
        return stopped.some(Boolean) ? "Stopped." : "It was over already.";
      }
      case "stop_all":
        await call("stop_all", {});
        return "Everything was told to stop.";
      case "pause":
        await call("goals.pause", { goal_id: action.goalId });
        return "The goal is paused.";
      case "resume":
        await call("goals.resume", { goal_id: action.goalId });
        return "The goal goes on.";
    }
  }

  function dismiss() {
    setText("");
    setShown(null);
    window.speechSynthesis?.cancel();
  }

  const names = knownAgents(state).map(({ name }) => name);
  const talk = useCallback(() => {
    if (listening) return speech.finish();
    setText("");
    inputRef.current?.focus();
    // What is on screen stays: the answer can be a yes to it.
    speech.listen(names);
  }, [listening, speech, names]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.metaKey || event.ctrlKey || event.altKey || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      if (event.shiftKey) {
        if ((online || listening) && !event.repeat) talk();
      } else {
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [online, listening, talk]);

  useEffect(() => {
    if (listening) return; // Said afterwards.
    for (const [id, announced] of followed) {
      const run = state.runs[id];
      if (!run) continue;
      if (isOver(run)) {
        followed.delete(id);
        say(run.status === "done" ? `${run.agent_name} is done. ${forSpeech(run.result ?? "")}` : run.status === "stopped" ? "" : `${run.agent_name} did not finish.`);
      } else if (run.status === "waiting" && !announced) {
        followed.set(id, true);
        say(`${run.agent_name} waits for your answer.`);
      }
    }
  }, [state.runs, listening, followed, followedCount, say]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (listening) return speech.finish();
    if (text.trim()) handle(text, false);
  }

  return (
    <div
      className="relative z-20 border-b border-border bg-sidebar/60 px-4 py-2"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        if (listening) speech.cancel();
        dismiss();
      }}
    >
      <form className="flex items-center gap-2" onSubmit={submit}>
        <Button
          type="button"
          variant={listening ? "destructive" : "secondary"}
          className="size-8 shrink-0 px-0"
          disabled={!listening && (!online || busy)}
          aria-label={listening ? "Stop listening" : "Speak a command"}
          title="Speak a command (⇧⌘K)"
          aria-pressed={listening}
          onClick={talk}
        >
          <Mic className={cn("size-4", listening && "animate-pulse")} aria-hidden />
        </Button>
        <input
          ref={inputRef}
          value={text}
          readOnly={listening}
          disabled={!online && !listening}
          onChange={(event) => setText(event.target.value)}
          aria-label="Command"
          placeholder={listening ? "Listening… pause to finish, Esc to cancel" : "Ask or tell: “What needs me?”, “Tell Ada to fix the tests” (⌘K)"}
          className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        />
        <Button
          type="button"
          variant="ghost"
          className="size-8 shrink-0 px-0"
          aria-pressed={!speech.muted}
          aria-label="Read answers to spoken commands aloud"
          title={speech.muted ? "Answers are not read aloud" : "Answers to spoken commands are read aloud"}
          onClick={() => speech.setMuted(!speech.muted)}
        >
          {speech.muted ? <VolumeX className="size-4" aria-hidden /> : <Volume2 className="size-4" aria-hidden />}
        </Button>
      </form>
      {shown ? (
        <div role="status" className="absolute inset-x-4 top-full mt-1 flex items-start gap-3 rounded-md border border-border bg-popover p-3 text-sm text-popover-foreground shadow-lg">
          <div className="max-h-[50vh] min-w-0 flex-1 space-y-2 overflow-y-auto">
            {"problem" in shown ? <p className="break-words text-destructive">{shown.problem}</p> : null}
            {"note" in shown ? <p className="break-words">{shown.note}</p> : null}
            {"command" in shown ? (
              <Details
                command={shown.command}
                busy={busy}
                onYes={({ action, title }) => void act(action, title, shown.spoken)}
                onChoose={(command) => show(command, shown.spoken)}
                onNo={dismiss}
              />
            ) : null}
          </div>
          <Button variant="ghost" className="size-6 shrink-0 px-0" aria-label="Close" onClick={dismiss}>
            <X className="size-3.5" aria-hidden />
          </Button>
        </div>
      ) : null}
    </div>
  );
}

interface DetailsProps {
  command: Command;
  busy: boolean;
  onYes: (command: Extract<Command, { kind: "confirm" }>) => void;
  onChoose: (command: Command) => void;
  onNo: () => void;
}

function Details({ command, busy, onYes, onChoose, onNo }: DetailsProps) {
  switch (command.kind) {
    case "answer":
      return <p className="break-words">{command.text}</p>;
    case "open":
      return null;
    case "unknown":
      return (
        <>
          <p>I did not understand that. For example:</p>
          <p className="text-xs text-muted-foreground">{EXAMPLES.join(" · ")}</p>
        </>
      );
    case "choose":
      return (
        <>
          <p>{command.question}</p>
          <div className="flex flex-wrap gap-2">
            {command.options.map(({ label, command: option }, index) => (
              <Button key={index} variant="secondary" className="h-auto min-h-7 px-2 py-1 text-left text-xs" onClick={() => onChoose(option)}>
                {label}
              </Button>
            ))}
          </div>
        </>
      );
    case "confirm":
      return (
        <>
          <p className="font-medium">{command.title}?</p>
          <p className="whitespace-pre-wrap break-words text-muted-foreground">{command.detail}</p>
          <div className="flex items-center gap-2">
            <Button variant={command.click ? "destructive" : "primary"} className="h-7 px-3 text-xs" disabled={busy} onClick={() => onYes(command)}>
              {command.action.type === "send" ? "Send" : command.title}
            </Button>
            <Button variant="ghost" className="h-7 px-2 text-xs" disabled={busy} onClick={onNo}>
              Cancel
            </Button>
            <span className="text-xs text-muted-foreground">{command.click ? "Needs a click." : "Or say “yes”."}</span>
          </div>
        </>
      );
  }
}
