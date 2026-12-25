"use client";

import { Play, Zap } from "lucide-react";
import { Button } from "@pcc/ui";
import type { Project } from "@pcc/types";
import { usePauseProject, useWakeAllProjects, useWakeProject } from "@/hooks/useProjects";
import { isPaused, isWakeable } from "@/lib/backends";

/** A backend's main action: wake it, or resume it while paused. */
export function WakeOrResumeButton({ project }: { project: Project }) {
  const wakeProject = useWakeProject();
  const pauseProject = usePauseProject();

  if (isPaused(project)) {
    return (
      <Button
        variant="secondary"
        className="h-8 shrink-0 px-2 text-xs"
        disabled={pauseProject.isPending}
        aria-label={`Resume ${project.project_name}`}
        onClick={() => pauseProject.mutate({ id: project._id, paused: false })}
      >
        <Play className="size-3.5" aria-hidden />
        {pauseProject.isPending ? "Resuming…" : "Resume"}
      </Button>
    );
  }

  return (
    <Button
      variant="secondary"
      className="h-8 shrink-0 px-2 text-xs"
      disabled={wakeProject.isPending}
      aria-label={`Wake up ${project.project_name}`}
      onClick={() => wakeProject.mutate(project._id)}
    >
      <Zap className="size-3.5" aria-hidden />
      {wakeProject.isPending ? "Waking…" : "Wake up"}
    </Button>
  );
}

export function WakeAllButton({ backends }: { backends: Project[] }) {
  const wakeAllProjects = useWakeAllProjects();
  return (
    <Button
      variant="secondary"
      disabled={wakeAllProjects.isPending || !backends.some(isWakeable)}
      onClick={() => wakeAllProjects.mutate()}
    >
      <Zap className="size-4" aria-hidden />
      {wakeAllProjects.isPending ? "Waking all…" : "Wake all"}
    </Button>
  );
}
