import type { Project } from "@pcc/types";

type Pausable = Pick<Project, "paused">;

export const isPaused = (project: Pausable): boolean => project.paused === true;

/** What "Wake all" calls: Render backends with a url that the owner has not paused. */
export function isWakeable<T extends Pick<Project, "type" | "platform" | "url" | "paused">>(
  project: T,
): project is T & { url: string } {
  return project.type === "backend" && project.platform === "render" && Boolean(project.url) && !isPaused(project);
}

/** Backends page showing only this service. */
export const backendPath = (project: Pick<Project, "project_name">): string =>
  `/backend?search=${encodeURIComponent(project.project_name)}`;
