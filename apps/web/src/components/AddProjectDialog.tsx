"use client";

import { useState, type FormEvent } from "react";
import { Pencil, Plus } from "lucide-react";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
} from "@pcc/ui";
import type { Project, ProjectPlatform } from "@pcc/types";
import { useCreateProject, useUpdateProject } from "@/hooks/useProjects";

interface AddProjectDialogProps {
  type: "backend" | "frontend";
  /** When present, the dialog edits this project (PATCH) instead of creating a new one (POST) — trigger renders as an edit icon button. */
  editingProject?: Project;
  /**
   * Controlled mode: when `open` is given the dialog renders no trigger of its own and is opened by
   * the caller. Lets it live outside a DropdownMenu — React bubbles events from a portaled dialog
   * up through its *React* ancestors, so a dialog nested inside a menu item has every click forward
   * to that item's handler (which used to toggle the dialog shut on any click inside it).
   */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

const CONFIG = {
  backend: {
    platform: "render" as const,
    triggerLabel: "Add service",
    addTitle: "Add a backend service",
    editTitle: "Edit backend service",
    idLabel: "Render service ID",
    idField: "render_service_id" as const,
    idPlaceholder: "srv-xxxxxxxxxxxxxxxxxxxx",
  },
  frontend: {
    platform: "vercel" as const,
    triggerLabel: "Add site",
    addTitle: "Add a frontend site",
    editTitle: "Edit frontend site",
    idLabel: "Vercel project ID",
    idField: "vercel_project_id" as const,
    idPlaceholder: "prj_xxxxxxxxxxxxxxxxxxxx",
  },
};

/**
 * Owns the form fields and submit handler. Rendered as `DialogContent`'s child, which Radix only
 * mounts while the dialog is open (`Presence` unmounts it on close) — so every time the dialog
 * opens, this remounts fresh and its `useState` initializers re-read `editingProject`, instead of
 * needing an effect to resync stale field values from a prior open.
 */
function ProjectForm({
  type,
  editingProject,
  onDone,
}: {
  type: "backend" | "frontend";
  editingProject?: Project;
  onDone: () => void;
}) {
  const config = CONFIG[type];
  const isEditing = Boolean(editingProject);
  const [projectName, setProjectName] = useState(editingProject?.project_name ?? "");
  const [url, setUrl] = useState(editingProject?.url ?? "");
  // Frontend sites can be hosted somewhere other than Vercel (Firebase Hosting, Netlify, GitHub
  // Pages, a custom server) — "other" has no readyState API, so its live/down signal falls back
  // to a bare-URL reachability ping instead (Tasks/app-backend.md §3). Backend services stay
  // pinned to Render — there's no non-Render backend hosting concept in this app, so no dropdown
  // for them.
  const [platform, setPlatform] = useState<ProjectPlatform>(editingProject?.platform ?? config.platform);
  const [platformId, setPlatformId] = useState(
    (config.idField ? editingProject?.[config.idField] : undefined) ?? "",
  );
  const [repoUrl, setRepoUrl] = useState(editingProject?.repo_url ?? "");
  const [notes, setNotes] = useState(editingProject?.notes ?? "");
  const [hasHealthEndpoint, setHasHealthEndpoint] = useState(editingProject?.has_health_endpoint ?? true);
  const createProject = useCreateProject();
  const updateProject = useUpdateProject();
  const isPending = createProject.isPending || updateProject.isPending;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (isEditing && editingProject) {
      await updateProject.mutateAsync({
        id: editingProject._id,
        input: {
          project_name: projectName,
          // Backend services stay pinned to "render" (no dropdown rendered for them), so this
          // only ever changes for frontend sites.
          ...(type === "frontend" ? { platform } : {}),
          url: url || undefined,
          repo_url: repoUrl || undefined,
          notes: notes || undefined,
          ...(config.idField ? { [config.idField]: platformId || undefined } : {}),
          has_health_endpoint: hasHealthEndpoint,
        },
      });
    } else {
      await createProject.mutateAsync({
        project_name: projectName,
        type,
        platform: type === "frontend" ? platform : config.platform,
        url: url || undefined,
        repo_url: repoUrl || undefined,
        notes: notes || undefined,
        ...(config.idField ? { [config.idField]: platformId || undefined } : {}),
        has_health_endpoint: hasHealthEndpoint,
      });
    }
    onDone();
  }

  return (
    <form onSubmit={handleSubmit}>
      <DialogHeader>
        <DialogTitle>{isEditing ? config.editTitle : config.addTitle}</DialogTitle>
        {!isEditing ? <DialogDescription>Fill in the details for this project.</DialogDescription> : null}
      </DialogHeader>

      <div className="space-y-4 py-4">
        <div className="space-y-1.5">
          <Label htmlFor="project_name">Name</Label>
          <Input id="project_name" required value={projectName} onChange={(e) => setProjectName(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="url">URL</Label>
          <Input id="url" type="url" placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} />
        </div>
        {type === "frontend" ? (
          <div className="space-y-1.5">
            <Label htmlFor="platform">Platform</Label>
            <Select value={platform} onValueChange={(value) => setPlatform(value as ProjectPlatform)}>
              <SelectTrigger id="platform" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="vercel">Vercel</SelectItem>
                <SelectItem value="other">Other (Firebase, Netlify, GitHub Pages, custom…)</SelectItem>
              </SelectContent>
            </Select>
          </div>
        ) : null}
        {config.idField ? (
          <div className="space-y-1.5">
            <Label htmlFor="platform_id">{config.idLabel}</Label>
            <Input id="platform_id" placeholder={config.idPlaceholder} value={platformId} onChange={(e) => setPlatformId(e.target.value)} />
          </div>
        ) : null}
        <div className="space-y-1.5">
          <Label htmlFor="repo_url">Repo URL</Label>
          <Input id="repo_url" type="url" placeholder="https://github.com/…" value={repoUrl} onChange={(e) => setRepoUrl(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="notes">Notes</Label>
          <Textarea id="notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
        <Label htmlFor="has_health_endpoint" className="font-normal">
          <Checkbox
            id="has_health_endpoint"
            checked={hasHealthEndpoint}
            onChange={(e) => setHasHealthEndpoint(e.target.checked)}
          />
          Has <code className="font-mono text-xs">/health</code> endpoint
        </Label>
      </div>

      <DialogFooter>
        <Button type="submit" disabled={isPending || !projectName}>
          {isPending ? (isEditing ? "Saving…" : "Adding…") : isEditing ? "Save changes" : "Add"}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function AddProjectDialog({ type, editingProject, open: controlledOpen, onOpenChange }: AddProjectDialogProps) {
  const isEditing = Boolean(editingProject);
  const [internalOpen, setInternalOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : internalOpen;
  const setOpen = isControlled ? (onOpenChange ?? (() => {})) : setInternalOpen;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {isControlled ? null : (
        <DialogTrigger asChild>
          {isEditing ? (
            <Button variant="ghost" className="h-8 px-2 text-xs" aria-label={`Edit ${editingProject?.project_name}`}>
              <Pencil className="size-3.5" />
            </Button>
          ) : (
            <Button>
              <Plus className="size-4" />
              {CONFIG[type].triggerLabel}
            </Button>
          )}
        </DialogTrigger>
      )}
      <DialogContent>
        <ProjectForm type={type} editingProject={editingProject} onDone={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}
