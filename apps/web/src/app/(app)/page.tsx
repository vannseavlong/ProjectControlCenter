"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { Activity, Server, Globe, Users, Timer, CheckCircle2, TriangleAlert } from "lucide-react";
import { AreaTrendChart, Card, CoreGauge, DonutChart, EmptyState, Skeleton, StatusDot, type DonutChartSlice } from "@pcc/ui";
import { BackendQuickActions } from "@/components/BackendQuickActions";
import { useDeployStatuses, useProjects } from "@/hooks/useProjects";
import { useAgents } from "@/hooks/useAgents";
import { usePingLogs } from "@/hooks/usePingLogs";
import { isPaused } from "@/lib/backends";
import { currentStatus, isFresh, STALE_AFTER_HOURS } from "@/lib/freshness";
import { formatRelativeTime, formatResponseTime, projectLiveTone } from "@/lib/format";
import {
  buildResponseTimeTrend,
  failureStreak,
  lastKnown,
  PING_WINDOW_DAYS,
  pingPeriodLabel,
  pingsInWindow,
  pingStats,
  REPEATED_FAILURES,
} from "@/lib/ping-stats";
import { pingStatusToTone } from "@/lib/status";

/** Re-renders on a timer so a status ages into "unknown" on an open page even when no new data arrives. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function SummaryCard({
  icon: Icon,
  label,
  value,
  hint,
  loading,
}: {
  icon: typeof Server;
  label: string;
  value: string;
  /** What the number covers, or how much of it is unknown. */
  hint?: string;
  loading: boolean;
}) {
  return (
    <Card className="flex items-center gap-4">
      <div className="flex size-10 shrink-0 items-center justify-center rounded-md bg-accent text-accent-foreground">
        <Icon className="size-5" aria-hidden />
      </div>
      <div>
        <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
        {loading ? <Skeleton className="mt-1 h-6 w-16" /> : <p className="font-mono text-xl font-semibold">{value}</p>}
        {hint && !loading ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      </div>
    </Card>
  );
}

/** Attention line above the numbers, in the same card style as the rest of the page. */
function Notice({ tone, children }: { tone: "down" | "sleeping"; children: ReactNode }) {
  return (
    <Card
      role="status"
      className={`flex items-start gap-3 text-sm ${tone === "down" ? "border-status-down/40" : "border-status-sleeping/40"}`}
    >
      <TriangleAlert
        className={`mt-0.5 size-4 shrink-0 ${tone === "down" ? "text-status-down" : "text-status-sleeping"}`}
        aria-hidden
      />
      <div className="min-w-0 break-words">{children}</div>
    </Card>
  );
}

export default function DashboardPage() {
  const now = useNow();
  const { data: projects, isLoading: projectsLoading } = useProjects();
  const { data: agents, isLoading: agentsLoading } = useAgents();
  const { data: pingLogs, isLoading: pingLogsLoading } = usePingLogs();

  // Windowed again here because an offline copy can be days older than the response it came from.
  const windowedPings = pingsInWindow(pingLogs ?? [], now);

  const allBackends = (projects ?? [])
    .filter((p) => p.type === "backend")
    .map((p) => ({ ...p, ...lastKnown(p, windowedPings) }));
  // Paused backends are not checked, so they are in no count, warning or chart below.
  const backendProjects = allBackends.filter((p) => !isPaused(p));
  const backendPaused = allBackends.length - backendProjects.length;
  // Stored by the last check, which may be days old, so it only counts while fresh.
  const backendTones = backendProjects.map((p) => currentStatus(p.status, p.last_checked, now));
  const backendUp = backendTones.filter((tone) => tone === "up").length;
  const backendUnknown = backendTones.filter((tone) => tone === "unknown").length;

  // Frontend projects never get /health-pinged like backend services, so project.status is never
  // updated for them — Vercel's deployment readyState (or, for non-Vercel hosting, a bare-URL
  // reachability ping) is the only real live signal, see lib/format.ts's projectLiveTone.
  const frontendProjects = projects?.filter((p) => p.type === "frontend") ?? [];
  const frontendProjectsWithUrl = frontendProjects.filter((p) => p.vercel_project_id || p.url);
  const deployStatuses = useDeployStatuses(frontendProjectsWithUrl.map((p) => p._id));
  const deployStatusByProjectId = new Map(frontendProjectsWithUrl.map((p, i) => [p._id, deployStatuses[i]]));
  const frontendTones = frontendProjects.map((p) => {
    const q = deployStatusByProjectId.get(p._id);
    // Still loading or failed: unknown. React Query keeps the previous answer after a failed
    // refetch, and while offline, so neither `data` alone nor success alone proves it is current.
    if (!q?.isSuccess || !isFresh(q.dataUpdatedAt, now)) return "unknown" as const;
    return projectLiveTone(q.data.deployment, q.data.reachability);
  });
  const frontendLive = frontendTones.filter((tone) => tone === "up").length;
  const frontendUnknown = frontendTones.filter((tone) => tone === "unknown").length;

  const activeAgents = agents?.filter((a) => a.status === "active").length ?? 0;

  const projectById = new Map((projects ?? []).map((p) => [p._id, p]));

  const pausedIds = new Set(allBackends.filter(isPaused).map((p) => p._id));
  const activePings = windowedPings.filter((log) => !pausedIds.has(log.project_id));
  const stats = pingStats(activePings);
  const pingPeriod = pingPeriodLabel(pingLogs?.length ?? 0);
  const responseTimeTrend = buildResponseTimeTrend(activePings, now);

  // The projects and pings are fetched separately, so a service already back up may still have
  // failures as its newest known pings: only name the ones whose status agrees.
  const repeatedFailures = backendProjects.flatMap((p, i) => {
    const streak = failureStreak(windowedPings, p._id, now);
    return backendTones[i] !== "up" && streak >= REPEATED_FAILURES ? [{ project: p, streak }] : [];
  });
  const noRecentBackendCheck =
    backendProjects.length > 0 && !backendProjects.some((p) => isFresh(p.last_checked, now));
  const latestBackendCheck = backendProjects
    .map((p) => p.last_checked)
    .filter((checked): checked is string => Boolean(checked) && !Number.isNaN(Date.parse(checked ?? "")))
    .sort((x, y) => Date.parse(y) - Date.parse(x))[0];

  const liveTones = [...backendTones, ...frontendTones];
  const statusCounts = { up: 0, down: 0, sleeping: 0, unknown: 0 };
  for (const tone of liveTones) statusCounts[tone] += 1;
  const statusSlices: DonutChartSlice[] = [
    { key: "up", label: "Up", value: statusCounts.up, tone: "up" },
    { key: "sleeping", label: "Sleeping", value: statusCounts.sleeping, tone: "sleeping" },
    { key: "down", label: "Down", value: statusCounts.down, tone: "down" },
    { key: "unknown", label: "Unknown", value: statusCounts.unknown, tone: "unknown" },
  ];

  const totalProjects = liveTones.length;
  // Nothing loaded yet (or nothing to watch) is not "all healthy".
  const overallTone =
    statusCounts.down > 0 ? "down" : totalProjects === 0 || statusCounts.up < totalProjects ? "sleeping" : "up";

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Dashboard</h1>

      {noRecentBackendCheck ? (
        <Notice tone="sleeping">
          <p className="font-medium text-foreground">No backend was checked in the last {STALE_AFTER_HOURS} hours</p>
          <p className="text-muted-foreground">
            {latestBackendCheck
              ? `The latest check was ${formatRelativeTime(latestBackendCheck, now)}, so backend status is shown as unknown.`
              : "No check has been recorded, so backend status is shown as unknown."}
          </p>
        </Notice>
      ) : null}

      {repeatedFailures.length > 0 ? (
        <Notice tone="down">
          <p className="font-medium text-foreground">Failing repeatedly</p>
          <ul className="text-muted-foreground">
            {repeatedFailures.map(({ project, streak }) => (
              <li key={project._id}>
                {project.project_name}: {streak} failed checks in a row
              </li>
            ))}
          </ul>
        </Notice>
      ) : null}

      <div className="hud-panel hud-brackets hud-scan flex flex-wrap items-center gap-6 p-4">
        <CoreGauge value={statusCounts.up} total={totalProjects} tone={overallTone} />
        <dl className="grid flex-1 grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4">
          {(["up", "sleeping", "down", "unknown"] as const).map((key) => (
            <div key={key}>
              <dt className="hud-label">{key}</dt>
              <dd className="font-mono text-2xl font-semibold" style={{ color: `oklch(var(--status-${key}))` }}>
                {projects ? statusCounts[key] : "—"}
              </dd>
            </div>
          ))}
        </dl>
      </div>

      <BackendQuickActions backends={allBackends} now={now} />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <SummaryCard
          icon={Server}
          label="Backend up"
          value={projects ? `${backendUp} / ${backendProjects.length}` : "—"}
          hint={
            [backendUnknown > 0 && `${backendUnknown} unknown`, backendPaused > 0 && `${backendPaused} paused`]
              .filter(Boolean)
              .join(", ") || undefined
          }
          loading={projectsLoading}
        />
        <SummaryCard
          icon={Globe}
          label="Frontend live"
          value={projects ? `${frontendLive} / ${frontendProjects.length}` : "—"}
          hint={frontendUnknown > 0 ? `${frontendUnknown} unknown` : undefined}
          loading={projectsLoading}
        />
        <SummaryCard icon={Users} label="Active agents" value={String(activeAgents)} loading={agentsLoading} />
        <SummaryCard
          icon={Activity}
          label="Pings logged"
          value={pingLogs ? stats.count.toLocaleString("en-US") : "—"}
          hint={pingPeriod}
          loading={pingLogsLoading}
        />
        <SummaryCard
          icon={Timer}
          label="Avg response"
          value={formatResponseTime(stats.avgResponseMs)}
          hint={pingPeriod}
          loading={pingLogsLoading}
        />
        <SummaryCard
          icon={CheckCircle2}
          label="Success rate"
          value={stats.successRate === undefined ? "—" : `${stats.successRate}%`}
          hint={pingPeriod}
          loading={pingLogsLoading}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <h2 className="text-sm font-semibold text-foreground">Response time trend</h2>
          <p className="mb-4 text-xs text-muted-foreground">Daily average without timeouts · {pingPeriod}</p>
          {pingLogsLoading ? (
            <Skeleton className="h-40 w-full" />
          ) : (
            <AreaTrendChart
              points={responseTimeTrend}
              valueFormatter={(v) => formatResponseTime(v)}
              emptyMessage="Not enough ping history yet to chart a trend."
            />
          )}
        </Card>

        <Card>
          <h2 className="text-sm font-semibold text-foreground">Live status</h2>
          <p className="mb-4 text-xs text-muted-foreground">Backends as of the last {STALE_AFTER_HOURS} hours, sites right now</p>
          {projectsLoading ? (
            <Skeleton className="h-40 w-full" />
          ) : (
            <DonutChart slices={statusSlices} centerLabel="Projects" emptyMessage={projects ? "No projects yet." : "Project data is unavailable."} />
          )}
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <h2 className="mb-4 text-sm font-semibold text-foreground">Recent ping activity</h2>
          {pingLogsLoading ? (
            <div className="space-y-3">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-8 w-full" />
              ))}
            </div>
          ) : windowedPings.length === 0 ? (
            <EmptyState
              icon={Activity}
              title={pingLogs ? `No pings in the last ${PING_WINDOW_DAYS} days` : "Ping history is unavailable"}
              description="Health checks will show up here once a project is pinged or the cron job runs."
            />
          ) : (
            <ul className="space-y-1">
              {windowedPings.slice(0, 10).map((log) => {
                const project = projectById.get(log.project_id);
                return (
                  <li key={log._id} className="flex items-center justify-between gap-3 rounded-md px-2 py-1.5 text-sm hover:bg-accent/40">
                    <div className="flex items-center gap-2 truncate">
                      <StatusDot tone={pingStatusToTone(log.status)} />
                      <span className="truncate">{project?.project_name ?? log.project_id}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-3 font-mono text-xs text-muted-foreground">
                      <span>{formatResponseTime(log.response_time_ms)}</span>
                      <span>{formatRelativeTime(log._created_at, now)}</span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card className="space-y-3">
          <h2 className="text-sm font-semibold text-foreground">Quick links</h2>
          <nav className="flex flex-col gap-2 text-sm">
            <Link href="/backend" className="rounded-md px-2 py-1.5 text-muted-foreground hover:bg-accent/40 hover:text-foreground">
              Backend Services →
            </Link>
            <Link href="/frontend" className="rounded-md px-2 py-1.5 text-muted-foreground hover:bg-accent/40 hover:text-foreground">
              Frontend Sites →
            </Link>
            <Link href="/agents" className="rounded-md px-2 py-1.5 text-muted-foreground hover:bg-accent/40 hover:text-foreground">
              Agent Staff →
            </Link>
          </nav>
        </Card>
      </div>
    </div>
  );
}
