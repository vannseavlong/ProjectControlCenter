import type { Task } from "@pcc/protocol";
import { cn, revealHidden, StatusDot } from "@pcc/ui";
import { TASK_TONE } from "../lib/format";
import { taskColumns } from "../lib/state";

const WIDTH = 208;
const HEIGHT = 72;
const GAP_X = 56;
const GAP_Y = 16;

interface TaskGraphProps {
  tasks: Task[];
  /** What a task does right now, in words. */
  label: (task: Task) => string;
  selected: string | null;
  onSelect: (taskId: string) => void;
}

/** Tasks from left to right. Lines lead to what has to wait. */
export function TaskGraph({ tasks, label, selected, onSelect }: TaskGraphProps) {
  const columns = taskColumns(tasks);
  const places = new Map(
    columns.flatMap((column, x) => column.map(({ id }, y) => [id, { x: x * (WIDTH + GAP_X), y: y * (HEIGHT + GAP_Y) }] as const)),
  );
  const width = columns.length * (WIDTH + GAP_X) - GAP_X;
  const height = Math.max(...columns.map(({ length }) => length)) * (HEIGHT + GAP_Y) - GAP_Y;
  return (
    <div className="overflow-x-auto p-1">
      <div className="relative" style={{ width, height }}>
        <svg width={width} height={height} className="absolute inset-0" aria-hidden>
          {tasks.flatMap((task) =>
            task.depends_on.flatMap((id) => {
              const [from, to] = [places.get(id), places.get(task.id)];
              if (!from || !to) return [];
              const [x1, y1, x2, y2] = [from.x + WIDTH, from.y + HEIGHT / 2, to.x, to.y + HEIGHT / 2];
              const isDone = tasks.some((other) => other.id === id && other.status === "done");
              return (
                <path
                  key={`${id}-${task.id}`}
                  d={`M${x1},${y1} C${x1 + GAP_X / 2},${y1} ${x2 - GAP_X / 2},${y2} ${x2},${y2}`}
                  fill="none"
                  strokeWidth={1.5}
                  className={isDone ? "stroke-status-up" : "stroke-muted-foreground/50"}
                />
              );
            }),
          )}
        </svg>
        <ul>
          {tasks.map((task) => {
            const { x, y } = places.get(task.id)!;
            const needs = task.depends_on.length > 0 ? `, after ${task.depends_on.join(" and ")}` : "";
            return (
              <li key={task.id} className="absolute" style={{ left: x, top: y, width: WIDTH, height: HEIGHT }}>
                <button
                  type="button"
                  aria-pressed={selected === task.id}
                  className={cn(
                    "flex h-full w-full flex-col justify-between rounded-md border border-border bg-card p-2.5 text-left text-xs hover:border-primary/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                    selected === task.id && "border-primary",
                    task.status === "cancelled" && "opacity-60",
                  )}
                  onClick={() => onSelect(task.id)}
                >
                  <span className="w-full truncate font-medium">
                    {task.id} {plain(task.title)}
                  </span>
                  <span className="sr-only">{needs}</span>
                  <span className="flex w-full items-center gap-1.5 text-muted-foreground">
                    <StatusDot tone={TASK_TONE[task.status]} />
                    <span className="truncate">
                      {task.agent_name}, {label(task)}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

const plain = (text: string) => revealHidden(text).map((part) => part.text).join("");
