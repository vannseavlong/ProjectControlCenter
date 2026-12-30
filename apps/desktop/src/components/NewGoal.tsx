import type { AgentInfo } from "@pcc/protocol";
import { Button, Label, Textarea } from "@pcc/ui";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorText } from "../lib/format";
import type { Runtime } from "../lib/useRuntime";

interface NewGoalProps {
  agents: AgentInfo[];
  text: string;
  onText: (text: string) => void;
  call: Runtime["call"];
  onCreated: (goalId: string) => void;
}

export function NewGoal({ agents, text, onText, call, onCreated }: NewGoalProps) {
  const managers = agents.filter(({ status }) => status === "active");
  const [chosen, setChosen] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const manager = managers.find(({ id }) => id === chosen) ?? managers[0];

  /** Whoever left the form in the meantime is not pulled back. */
  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => void (onScreen.current = false);
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!manager || !text.trim()) return;
    setSending(true);
    setError(null);
    try {
      const goal = await call("goals.create", { manager_id: manager.id, text: text.trim() });
      onText("");
      if (onScreen.current) onCreated(goal.id);
    } catch (err) {
      setError(errorText(err));
      setSending(false);
    }
  }

  return (
    <form className="h-full max-w-2xl space-y-5 overflow-y-auto p-5" onSubmit={(event) => void submit(event)}>
      <div className="space-y-1">
        <h1 className="text-lg font-semibold">New goal</h1>
        <p className="text-sm text-muted-foreground">
          A manager agent splits it into tasks and proposes a plan. Nothing starts before you agree, and only you merge the result.
        </p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="goal-text">What do you want done?</Label>
        <Textarea id="goal-text" rows={7} value={text} onChange={(event) => onText(event.target.value)} className="text-sm" />
      </div>
      <div className="space-y-2">
        <Label htmlFor="goal-manager">Manager</Label>
        <select
          id="goal-manager"
          value={manager?.id ?? ""}
          onChange={(event) => setChosen(event.target.value)}
          className="block h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          {managers.map(({ id, name, project_name }) => (
            <option key={id} value={id}>
              {name}, {project_name ?? "unknown project"}
            </option>
          ))}
        </select>
        <p className="text-xs text-muted-foreground">
          Every active agent with the same project on this computer is in its team. The work starts from the last commit in{" "}
          <span className="break-all font-mono">{manager?.folder || "its project folder"}</span>, without changes that are not committed.
        </p>
      </div>
      {error ? (
        <p role="alert" className="break-words text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <Button type="submit" disabled={sending || !manager || !text.trim()}>
        {sending ? "Preparing…" : "Make a plan"}
      </Button>
    </form>
  );
}
