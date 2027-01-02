import type { Goal, GoalMode, ProjectFolder } from "@pcc/protocol";
import { Button, revealHidden, StatusDot } from "@pcc/ui";
import { FolderPlus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { errorText, GOAL_LABEL, GOAL_TONE, timeAgo } from "../lib/format";
import type { Runtime } from "../lib/useRuntime";
import { GOAL_MODES } from "../lib/modes";
import { Composer } from "./Composer";
import { ModePicker, ModeText } from "./ModePicker";

const plain = (text: string) => revealHidden(text.split("\n")[0]!).map((part) => part.text).join("");

/** Before there is a project: one thing to do. */
export function Welcome({ onAdd, error }: { onAdd: () => void; error: string | null }) {
  return (
    <div className="canvas flex h-full items-center justify-center p-8">
      <div className="max-w-md space-y-5 text-center">
        <h1 className="text-2xl font-semibold">What are you working on?</h1>
        <p className="text-sm text-muted-foreground">
          Choose a project folder. Then say what you want done, and a project manager builds a team of agents for it.
        </p>
        <Button className="h-10 px-5" onClick={onAdd}>
          <FolderPlus className="mr-2 size-4" aria-hidden /> Choose a project folder
        </Button>
        {error ? <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{error}</p> : null}
      </div>
    </div>
  );
}

interface ProjectHomeProps {
  project: ProjectFolder;
  goals: Goal[];
  runtime: Runtime;
  text: string;
  onText: (text: string) => void;
  onGoal: (goalId: string) => void;
  onRemoved: () => void;
  now: number;
}

/** One project: say what you want, and what was asked before. */
export function ProjectHome({ project, goals, runtime, text, onText, onGoal, onRemoved, now }: ProjectHomeProps) {
  const online = runtime.state.connection === "open";
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<GoalMode>("auto");
  /** Whoever looked at something else in the meantime is not pulled back. */
  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => void (onScreen.current = false);
  }, []);

  return (
    <div className="canvas h-full overflow-y-auto">
      <div className="mx-auto flex min-h-full max-w-3xl flex-col justify-center gap-8 p-8">
        <div className="space-y-4">
          <div className="space-y-1 text-center">
            <h1 className="text-2xl font-semibold">What should your team do in {project.name}?</h1>
            <p className="text-sm text-muted-foreground">You see the plan and the agents before anything starts.</p>
          </div>
          <div className="rounded-xl border border-border bg-card p-3">
            <Composer
              agentName="your project manager"
              placeholder="Describe the goal. For example: add a dark mode with a switch in the settings, and test it."
              text={text}
              onText={onText}
              rows={4}
              blocked={online ? null : "Not connected"}
              onSend={async (message) => {
                const goal = await runtime.call("goals.create", { project_id: project.id, text: message, mode });
                if (onScreen.current) onGoal(goal.id);
              }}
            />
            <div className="mt-3 flex items-start gap-4">
              <ModePicker modes={GOAL_MODES} value={mode} onChange={(next) => setMode(next ?? "auto")} disabled={!online} />
              <p className="min-w-0 flex-1 pt-1 text-xs text-muted-foreground">
                <ModeText mode={mode} />
              </p>
            </div>
          </div>
          <p className="text-center text-xs text-muted-foreground">
            The team works in copies of <span className="break-all font-mono">{project.folder}</span>, from your last commit. Changes you have not committed are not in them.
          </p>
        </div>
        {goals.length > 0 ? (
          <section aria-label="Goals" className="space-y-2">
            <h2 className="text-sm font-medium text-muted-foreground">Goals</h2>
            <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
              {goals.map((goal) => (
                <li key={goal.id}>
                  <button type="button" className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none" onClick={() => onGoal(goal.id)}>
                    <span className="min-w-0 flex-1 truncate">{plain(goal.text)}</span>
                    <StatusDot tone={online ? GOAL_TONE[goal.status] : "unknown"} label={GOAL_LABEL[goal.status]} />
                    <span className="w-24 shrink-0 text-right text-xs text-muted-foreground">{timeAgo(goal.created_at, now)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <div className="text-center">
          <Button
            variant="ghost"
            className="h-8 text-xs text-muted-foreground"
            disabled={!online}
            onClick={() => void runtime.removeProject(project.id).then(onRemoved, (err: unknown) => setError(errorText(err)))}
          >
            Remove from this list
          </Button>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        </div>
      </div>
    </div>
  );
}
