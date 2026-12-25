"use client";

import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { Card, StatusDot } from "@pcc/ui";
import type { Project } from "@pcc/types";
import { WakeAllButton, WakeOrResumeButton } from "@/components/BackendActions";
import { backendPath, isPaused } from "@/lib/backends";
import { currentStatus, statusLabel } from "@/lib/freshness";

/** Dashboard list of every backend: open its row, open its address, or wake it. Paused ones come last. */
export function BackendQuickActions({ backends, now }: { backends: Project[]; now: number }) {
  if (backends.length === 0) return null;
  const sorted = [...backends].sort((a, b) => Number(isPaused(a)) - Number(isPaused(b)));

  return (
    <Card>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-foreground">Backends</h2>
        <div className="flex items-center gap-3">
          <Link href="/backend" className="text-sm text-muted-foreground hover:text-foreground">
            Manage →
          </Link>
          <WakeAllButton backends={backends} />
        </div>
      </div>
      <ul className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
        {sorted.map((project) => {
          const paused = isPaused(project);
          return (
            <li key={project._id} className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Link href={backendPath(project)} className="min-w-0 truncate text-sm font-medium hover:text-primary">
                    {project.project_name}
                  </Link>
                  {project.url ? (
                    <a
                      href={project.url}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Open ${project.project_name} in a new tab`}
                      className="shrink-0 text-muted-foreground hover:text-primary"
                    >
                      <ExternalLink className="size-3.5" aria-hidden />
                    </a>
                  ) : null}
                </div>
                <StatusDot
                  tone={paused ? "unknown" : currentStatus(project.status, project.last_checked, now)}
                  label={paused ? "paused" : statusLabel(project.status, project.last_checked, now)}
                />
              </div>
              <WakeOrResumeButton project={project} />
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
