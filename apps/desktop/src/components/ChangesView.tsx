import type { ChangedFile, Changes, TextView } from "@pcc/protocol";
import { cn, revealHidden } from "@pcc/ui";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { errorText } from "../lib/format";
import { CodeText } from "./CodeText";

const REFRESH_MS = 5_000;
const plain = (text: string) => revealHidden(text).map((part) => part.text).join("");

const KIND: Record<ChangedFile["kind"], { letter: string; label: string; className: string }> = {
  added: { letter: "A", label: "Added", className: "text-status-up" },
  untracked: { letter: "N", label: "New, not committed", className: "text-status-up" },
  changed: { letter: "M", label: "Changed", className: "text-status-sleeping" },
  renamed: { letter: "R", label: "Renamed", className: "text-primary" },
  conflict: { letter: "!", label: "Conflict, not solved", className: "text-status-down" },
  deleted: { letter: "D", label: "Deleted", className: "text-status-down" },
};

interface ChangesViewProps {
  /** Both must stay the same function while they read the same thing. */
  list: () => Promise<Changes>;
  diff: (path: string) => Promise<TextView>;
  online: boolean;
  /** Files above the change, for a narrow place. */
  stacked?: boolean;
  /** Goes above the files. */
  children?: (changes: Changes | null, reload: () => Promise<void>) => ReactNode;
}

/** Changed files and what changed in the chosen one, kept up to date while on screen. */
export function ChangesView({ list, diff, online, stacked = false, children }: ChangesViewProps) {
  const [changes, setChanges] = useState<Changes | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [shown, setDiff] = useState<{ path: string; view: TextView } | null>(null);

  const load = useCallback(async () => {
    try {
      const found = await list();
      setChanges(found);
      if (selected && !found.files.some(({ path }) => path === selected)) setSelected(null);
      else if (selected) setDiff({ path: selected, view: await diff(selected) });
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, [list, diff, selected]);

  useEffect(() => {
    if (!online) return;
    // The next look starts when the last one is over: Git can be slow in a large project.
    let timer: ReturnType<typeof setTimeout>;
    let current = true;
    const look = async () => {
      if (document.visibilityState === "visible") await load();
      if (current) timer = setTimeout(() => void look(), REFRESH_MS);
    };
    void look();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [online, load]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {children?.(changes, load)}
      {error ? (
        <p role="alert" className="whitespace-pre-wrap break-words border-b border-border px-5 py-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {changes && changes.files.length === 0 ? (
        <p className="p-5 text-sm text-muted-foreground">
          {changes.base ? `Nothing differs from ${changes.base}.` : "Nothing has changed since the last commit."}
        </p>
      ) : null}
      {changes && changes.files.length > 0 ? (
        <div className={cn("grid min-h-0 flex-1", stacked ? "grid-rows-[minmax(6rem,2fr)_3fr]" : "grid-cols-[17rem_minmax(0,1fr)]")}>
          <ul aria-label="Changed files" className={cn("overflow-y-auto border-border py-2", stacked ? "border-b" : "border-r")}>
            {changes.files.map((file) => (
              <li key={file.path}>
                <button
                  type="button"
                  title={plain(file.old_path ? `${file.old_path} → ${file.path}` : file.path)}
                  aria-pressed={selected === file.path}
                  className={cn("flex w-full items-center gap-2 px-3 py-1 text-left text-xs hover:bg-accent", selected === file.path && "bg-accent")}
                  onClick={() => setSelected(file.path)}
                >
                  <span className={cn("w-3 shrink-0 font-mono", KIND[file.kind].className)} title={KIND[file.kind].label}>
                    <span aria-hidden>{KIND[file.kind].letter}</span>
                    <span className="sr-only">{KIND[file.kind].label}</span>
                  </span>
                  <span dir="rtl" className="min-w-0 flex-1 truncate text-left font-mono">
                    <bdi dir="ltr">{plain(file.path)}</bdi>
                  </span>
                  {file.added === null ? null : (
                    <span className="shrink-0 tabular-nums">
                      <span className="text-status-up">+{file.added}</span> <span className="text-status-down">-{file.removed}</span>
                    </span>
                  )}
                </button>
              </li>
            ))}
            {changes.total > changes.files.length ? (
              <li className="px-3 py-2 text-xs text-muted-foreground">and {changes.total - changes.files.length} more</li>
            ) : null}
          </ul>
          <div className="overflow-auto">
            {shown && shown.path === selected ? (
              <CodeText view={shown.view} isDiff />
            ) : (
              <p className="p-4 text-sm text-muted-foreground">{selected ? "Reading…" : "Choose a file to see what changed."}</p>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
