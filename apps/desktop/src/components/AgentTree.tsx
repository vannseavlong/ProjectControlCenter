import type { Goal } from "@pcc/protocol";
import { cn, revealHidden, StatusDot } from "@pcc/ui";
import { Bot, GitBranch, Network } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { toolLabel } from "../lib/format";
import type { State } from "../lib/state";
import { activityOf, managerOf, MEMBER_LABEL, MEMBER_TONE, memberRun, memberState, teamLinks, teamRows, type Member, type MemberState } from "../lib/team";

const WIDTH = 216;
const HEIGHT = 136;
const MANAGER_WIDTH = 340;
const GAP_X = 16;
const GAP_Y = 44;
const MIN_SCALE = 0.85; // Smaller text is hard to read.
const COLORS = ["--chart-1", "--chart-2", "--chart-3", "--chart-4", "--chart-5"];
const plain = (text: string) => revealHidden(text).map((part) => part.text).join("");

interface AgentTreeProps {
  goal: Goal;
  state: State;
  selected: string | null;
  onSelect: (memberId: string) => void;
}

/** The manager, its sub-agents below it, and below those whoever waits for their work. */
export function AgentTree({ goal, state, selected, onSelect }: AgentTreeProps) {
  const manager = managerOf(goal);
  const rows = [[manager], ...teamRows(goal)];
  const links = teamLinks(goal, rows.slice(1));

  const widthOf = (row: Member[]) => (row[0]?.isManager ? MANAGER_WIDTH : row.length * (WIDTH + GAP_X) - GAP_X);
  const width = Math.max(...rows.map(widthOf));
  const height = rows.length * (HEIGHT + GAP_Y) - GAP_Y;
  const places = new Map<string, { x: number; y: number; width: number }>();
  for (const [index, row] of rows.entries()) {
    const start = (width - widthOf(row)) / 2;
    const size = index === 0 ? MANAGER_WIDTH : WIDTH;
    for (const [column, { id }] of row.entries()) places.set(id, { x: start + column * (size + GAP_X), y: index * (HEIGHT + GAP_Y), width: size });
  }

  // A wide team is drawn smaller before it has to be scrolled.
  const boxRef = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setRoom(entry!.contentRect.width));
    observer.observe(boxRef.current!);
    return () => observer.disconnect();
  }, []);
  const scale = room === 0 ? 1 : Math.min(1, Math.max(MIN_SCALE, room / width));

  const states = new Map(rows.flat().map((member) => [member.id, memberState(state, goal, member)]));
  const members = rows.flat();
  const colorOf = (id: string) => COLORS[members.findIndex((member) => member.id === id) % COLORS.length]!;
  return (
    <div ref={boxRef} className="-mx-6 -my-5 overflow-x-auto px-6 py-5">
      <div className="mx-auto" style={{ width: width * scale, height: height * scale }}>
        <div className="relative origin-top-left" style={{ width, height, transform: `scale(${scale})` }}>
          <svg width={width} height={height} className="absolute inset-0" aria-hidden>
            {links.map(({ from, to, done }) => {
              const [a, b] = [places.get(from)!, places.get(to)!];
              const [x1, y1, x2, y2] = [a.x + a.width / 2, a.y + HEIGHT, b.x + b.width / 2, b.y];
              const middle = y2 - GAP_Y / 2;
              const isMoving = states.get(to) === "working";
              return (
                <path
                  key={`${from} ${to}`}
                  d={`M${x1},${y1} C${x1},${middle} ${x2},${middle} ${x2},${y2}`}
                  fill="none"
                  strokeWidth={2}
                  className={cn(isMoving && "flowing")}
                  style={{ stroke: done || isMoving ? `oklch(var(${colorOf(to)}))` : "oklch(var(--border))" }}
                />
              );
            })}
          </svg>
          <ul aria-label="Team">
            {members.map((member) => {
              const place = places.get(member.id)!;
              return (
                <li key={member.id} className="absolute" style={{ left: place.x, top: place.y, width: place.width, height: HEIGHT }}>
                  <MemberCard
                    goal={goal}
                    member={member}
                    status={states.get(member.id)!}
                    activity={activity(state, goal, member)}
                    color={colorOf(member.id)}
                    isSelected={selected === member.id}
                    onSelect={() => onSelect(member.id)}
                  />
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
}

function activity(state: State, goal: Goal, member: Member): string | null {
  const run = memberRun(state, goal, member);
  return run ? activityOf(state, run.id, toolLabel) : null;
}

interface MemberCardProps {
  goal: Goal;
  member: Member;
  status: MemberState;
  activity: string | null;
  color: string;
  isSelected: boolean;
  onSelect: () => void;
}

function MemberCard({ goal, member, status, activity, color, isSelected, onSelect }: MemberCardProps) {
  const { isManager, name, role, tasks } = member;
  const Icon = isManager ? Network : Bot;
  const own = isManager ? goal.tasks : tasks;
  const done = own.filter((task) => task.status === "done").length;
  const now = tasks.find((task) => ["running", "stopped", "review"].includes(task.status)) ?? tasks.find((task) => task.status !== "done") ?? tasks.at(-1);
  const branch = isManager ? goal.worktree?.branch : now?.worktree?.branch;
  const isLive = status === "working" || status === "waiting";
  return (
    <button
      type="button"
      aria-pressed={isSelected}
      onClick={onSelect}
      style={{ "--tint": `var(${color})` } as CSSProperties}
      className={cn(
        "flex h-full w-full flex-col gap-2 rounded-xl border p-3 text-left transition-shadow focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/60",
        "border-[oklch(var(--tint)/0.45)] bg-[linear-gradient(160deg,oklch(var(--tint)/0.14),oklch(var(--card))_55%)] hover:border-[oklch(var(--tint)/0.9)]",
        isLive && "shadow-[0_0_22px_oklch(var(--tint)/0.28)]",
        isSelected && "border-[oklch(var(--tint))] ring-2 ring-[oklch(var(--tint)/0.6)]",
        status === "proposed" && "border-dashed",
      )}
    >
      <span className="flex w-full items-center gap-2.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-[oklch(var(--tint)/0.9)] text-background">
          <Icon className="size-5" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">{plain(name)}</span>
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <StatusDot tone={MEMBER_TONE[status]} /> {MEMBER_LABEL[status]}
          </span>
        </span>
      </span>
      <span className="line-clamp-2 min-h-8 break-words text-xs leading-4 text-foreground/85">{plain(activity ?? now?.title ?? role)}</span>
      <span className="mt-auto flex w-full items-center gap-3 text-xs text-muted-foreground">
        {own.length > 0 ? (
          <span className="shrink-0 tabular-nums">
            {done}/{own.length} done
          </span>
        ) : null}
        {branch ? (
          <span className="flex min-w-0 items-center gap-1">
            <GitBranch className="size-3 shrink-0" aria-hidden />
            <span className="truncate font-mono">{branch}</span>
          </span>
        ) : null}
      </span>
      {own.length > 0 ? (
        <span className="h-1 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
          <span className="block h-full rounded-full bg-[oklch(var(--tint))]" style={{ width: `${(done / own.length) * 100}%` }} />
        </span>
      ) : null}
    </button>
  );
}
