"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { GitFork, MoreVertical, Pause, Pencil, Play, Search, Server, TriangleAlert, Trash2 } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  Input,
  Pagination,
  Skeleton,
  Sparkline,
  StatusDot,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  UptimeHistory,
} from "@pcc/ui";
import type { PingEntry, Project } from "@pcc/types";
import { useDeleteProject, usePauseProject, useProjects } from "@/hooks/useProjects";
import { usePageSize } from "@/hooks/usePageSize";
import { usePingLogs } from "@/hooks/usePingLogs";
import { isPaused } from "@/lib/backends";
import { currentStatus, statusLabel } from "@/lib/freshness";
import { formatRelativeTime, pingStatusToTone } from "@/lib/format";
import { failureStreak, lastKnown, measuredResponseMs, pingPeriodLabel, pingsInWindow, REPEATED_FAILURES } from "@/lib/ping-stats";
import { AddProjectDialog } from "@/components/AddProjectDialog";
import { WakeAllButton, WakeOrResumeButton } from "@/components/BackendActions";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { PageSizeSelect } from "@/components/PageSizeSelect";

/** The response covers two weeks; these keep a row of ticks and a 64px sparkline readable. */
const HISTORY_POINTS = 50;
const SPARKLINE_POINTS = 20;

/** Re-renders on a timer so a status ages into "unknown" on an open page even when no new data arrives. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** Ping logs for one project, chronological (oldest first) — feeds both the row sparkline and the history section below. */
function projectPingLogsAscending(pingLogs: PingEntry[] | undefined, projectId: string): PingEntry[] {
  return (pingLogs ?? [])
    .filter((log) => log.project_id === projectId)
    .slice()
    .sort((a, b) => new Date(a._created_at).getTime() - new Date(b._created_at).getTime());
}

/** Yes/No/— indicator for every row, not just a warning when it's missing — lets the user scan the whole roster at a glance. */
function HealthEndpointBadge({ hasHealthEndpoint }: { hasHealthEndpoint: boolean | undefined }) {
  if (hasHealthEndpoint === false) {
    return (
      <Badge variant="outline" className="border-status-sleeping/40 text-status-sleeping">
        <TriangleAlert className="size-3" aria-hidden />
        No
      </Badge>
    );
  }
  if (hasHealthEndpoint === true) {
    return (
      <Badge variant="outline" className="border-status-up/40 text-status-up">
        Yes
      </Badge>
    );
  }
  // Legacy row created before this field existed — genuinely unknown, don't guess either way.
  return <span className="text-xs text-muted-foreground">—</span>;
}

function ProjectActionsMenu({ project }: { project: Project }) {
  const deleteProject = useDeleteProject();
  const pauseProject = usePauseProject();
  const paused = isPaused(project);
  // Edit dialog is rendered as a sibling of the menu (controlled), not inside a menu item: React
  // bubbles events from a portaled dialog to its React ancestors, so nesting it in the item made
  // every click inside the dialog (e.g. the health-endpoint checkbox) hit the item's handler.
  const [editOpen, setEditOpen] = useState(false);

  return (
    <>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="size-8 px-0" aria-label={`Actions for ${project.project_name}`}>
          <MoreVertical className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => setEditOpen(true)}>
          <Pencil className="size-4" aria-hidden />
          Edit
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={pauseProject.isPending}
          onSelect={() => pauseProject.mutate({ id: project._id, paused: !paused })}
        >
          {paused ? <Play className="size-4" aria-hidden /> : <Pause className="size-4" aria-hidden />}
          {paused ? "Resume" : "Pause"}
        </DropdownMenuItem>
        <ConfirmDialog
          trigger={
            <DropdownMenuItem variant="destructive" onSelect={(e) => e.preventDefault()}>
              <Trash2 className="size-4" /> Delete
            </DropdownMenuItem>
          }
          title={`Delete ${project.project_name}?`}
          description="Permanently removes this project and its ping history. This can't be undone."
          confirmLabel="Delete"
          onConfirm={() => deleteProject.mutateAsync(project._id)}
        />
      </DropdownMenuContent>
    </DropdownMenu>
    <AddProjectDialog type="backend" editingProject={project} open={editOpen} onOpenChange={setEditOpen} />
    </>
  );
}

/** The search text can come from the address, so it is read inside a Suspense boundary as Next requires. */
export default function BackendServicesPage() {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <BackendServicesFromAddress />
    </Suspense>
  );
}

/** The key starts the page afresh when the address changes, so an old search does not stay behind. */
function BackendServicesFromAddress() {
  const search = useSearchParams().get("search") ?? "";
  return <BackendServices key={search} initialSearch={search} />;
}

function BackendServices({ initialSearch }: { initialSearch: string }) {
  const now = useNow();
  const { data: projects, isLoading, error, refetch } = useProjects();
  const { data: pingLogs } = usePingLogs();
  const windowedPings = pingLogs ? pingsInWindow(pingLogs, now) : undefined;
  const [search, setSearch] = useState(initialSearch);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePageSize("pcc:backend-page-size");

  const services = (projects ?? [])
    .filter((p) => p.type === "backend")
    .map((p) => ({ ...p, ...lastKnown(p, windowedPings ?? []) }));

  const query = search.trim().toLowerCase();
  const filteredServices = query
    ? services.filter(
        (p) => p.project_name.toLowerCase().includes(query) || (p.url ?? "").toLowerCase().includes(query),
      )
    : services;

  // Derived, not stored back into state (avoids a setState-in-effect resync — see
  // AddProjectDialog's ProjectForm for why that pattern is rejected here) — clamps a stale page
  // number (e.g. after a search narrows the result set) down to the last valid page on render.
  const totalPages = Math.max(1, Math.ceil(filteredServices.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pagedServices = filteredServices.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Backend Services</h1>
        <div className="flex items-center gap-2">
          {services.length > 0 ? <WakeAllButton backends={services} /> : null}
          <AddProjectDialog type="backend" />
        </div>
      </div>

      {services.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search by name or URL…"
              className="pl-8"
              aria-label="Search backend services"
            />
          </div>
          {filteredServices.length > 0 ? (
            <div className="flex items-center gap-3">
              <span className="text-xs text-muted-foreground">
                {filteredServices.length} service{filteredServices.length === 1 ? "" : "s"}
              </span>
              <PageSizeSelect
                value={pageSize}
                onChange={(size) => {
                  setPageSize(size);
                  setPage(1);
                }}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      <Card>
        {isLoading ? (
          <div className="space-y-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </div>
        ) : !projects ? (
          <EmptyState
            icon={TriangleAlert}
            title="Backend services could not be loaded"
            description={error?.message ?? "No answer from the server."}
            action={<Button onClick={() => void refetch()}>Try again</Button>}
          />
        ) : services.length === 0 ? (
          <EmptyState
            icon={Server}
            title="No backend services yet"
            description="Add a Render service to start monitoring its health."
            action={<AddProjectDialog type="backend" />}
          />
        ) : pagedServices.length === 0 ? (
          <div className="py-10 text-center text-sm text-muted-foreground">
            No services match &ldquo;{search}&rdquo;.
          </div>
        ) : (
          <div className="space-y-3">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Service</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Health API</TableHead>
                  <TableHead>Last checked</TableHead>
                  <TableHead>Response time</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pagedServices.map((project) => {
                  const responseTimes = projectPingLogsAscending(windowedPings, project._id)
                    .map(measuredResponseMs)
                    .filter((ms) => ms !== undefined)
                    .slice(-SPARKLINE_POINTS);
                  const paused = isPaused(project);
                  const status = currentStatus(project.status, project.last_checked, now);
                  const streak = failureStreak(windowedPings ?? [], project._id, now);

                  return (
                    <TableRow key={project._id}>
                      <TableCell className="font-medium">
                        <div className="flex flex-col gap-0.5">
                          <span>{project.project_name}</span>
                          {project.url ? (
                            <a href={project.url} target="_blank" rel="noreferrer" className="text-xs text-muted-foreground hover:text-primary">
                              {project.url}
                            </a>
                          ) : null}
                          {project.repo_url || project.render_service_id ? (
                            <div className="flex items-center gap-2">
                              {project.repo_url ? (
                                <a
                                  href={project.repo_url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary"
                                >
                                  <GitFork className="size-3" aria-hidden /> Repo
                                </a>
                              ) : null}
                              {project.render_service_id ? (
                                <span className="font-mono text-[10px] text-muted-foreground">{project.render_service_id}</span>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell>
                        <StatusDot
                          tone={paused ? "unknown" : status}
                          label={paused ? "paused" : statusLabel(project.status, project.last_checked, now)}
                        />
                        {!paused && status !== "up" && streak >= REPEATED_FAILURES ? (
                          <p className="text-xs text-status-down">{streak} failed checks in a row</p>
                        ) : null}
                      </TableCell>
                      <TableCell>
                        <HealthEndpointBadge hasHealthEndpoint={project.has_health_endpoint} />
                      </TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground">
                        {formatRelativeTime(project.last_checked, now)}
                      </TableCell>
                      <TableCell>
                        <Sparkline values={responseTimes} />
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          <WakeOrResumeButton project={project} />
                          <ProjectActionsMenu project={project} />
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            <Pagination page={currentPage} totalPages={totalPages} onPageChange={setPage} />
          </div>
        )}
      </Card>

      {services.length > 0 ? (
        <Card className="space-y-5">
          <h2 className="text-sm font-semibold text-foreground">Uptime history</h2>
          <div className="space-y-5">
            {services.map((project) => {
              const logs = projectPingLogsAscending(windowedPings, project._id);
              const history = logs.slice(-HISTORY_POINTS).map((log) => ({
                tone: pingStatusToTone(log.status),
                responseTimeMs: measuredResponseMs(log),
                timestamp: log._created_at,
              }));

              return (
                <div key={project._id} className="space-y-1.5">
                  <div className="flex items-center justify-between gap-3 text-xs">
                    <span className="font-medium text-foreground">{project.project_name}</span>
                    <span className="text-right text-muted-foreground">
                      {!windowedPings
                        ? "Ping history not loaded"
                        : `${
                            logs.length > history.length ? `latest ${history.length} of ` : ""
                          }${logs.length} ping${logs.length === 1 ? "" : "s"} · ${pingPeriodLabel(pingLogs?.length ?? 0)}`}
                    </span>
                  </div>
                  <UptimeHistory points={history} />
                </div>
              );
            })}
          </div>
        </Card>
      ) : null}
    </div>
  );
}
