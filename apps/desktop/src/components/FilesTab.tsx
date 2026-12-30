import type { FileEntry, TextView } from "@pcc/protocol";
import { cn, revealHidden } from "@pcc/ui";
import { ChevronRight, File, FileQuestion } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { errorText } from "../lib/format";
import type { Runtime } from "../lib/useRuntime";
import { CodeText } from "./CodeText";

const MAX_ENTRIES = 2_000; // As in the runtime, which leaves the rest out.
const plain = (text: string) => revealHidden(text).map((part) => part.text).join("");

/** The files of the folder the agent works in, to read. Editing is for the agent, the terminal and the owner's editor. */
export function FilesTab({ agentId, call }: { agentId: string; call: Runtime["call"] }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [reads, setReads] = useState(0);
  const [shown, setShown] = useState<{ path: string; view?: TextView; error?: string } | null>(null);

  useEffect(() => {
    if (selected === null) return;
    let current = true;
    call("files.read", { agent_id: agentId, path: selected }).then(
      (view) => current && setShown({ path: selected, view }),
      (err: unknown) => current && setShown({ path: selected, error: errorText(err) }),
    );
    return () => {
      current = false;
    };
  }, [agentId, call, selected, reads]);

  /** Choosing the open file again reads it again. */
  const choose = (path: string) => {
    setSelected(path);
    setReads((count) => count + 1);
  };
  const file = shown?.path === selected ? shown : null;
  return (
    <div className="grid min-h-0 flex-1 grid-cols-[17rem_minmax(0,1fr)]">
      <div className="overflow-auto border-r border-border py-2">
        <Folder agentId={agentId} call={call} path="" depth={0} selected={selected} onSelect={choose} />
      </div>
      <div className="flex min-h-0 flex-col">
        {selected === null ? (
          <p className="p-4 text-sm text-muted-foreground">Choose a file to read it.</p>
        ) : (
          <>
            <h2 className="truncate border-b border-border px-4 py-2 font-mono text-xs" title={plain(selected)}>
              {plain(selected)}
            </h2>
            <div className="min-h-0 flex-1 overflow-auto">
              {file?.view ? <CodeText view={file.view} /> : <p className="p-4 text-sm text-muted-foreground">{file?.error ?? "Reading…"}</p>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

interface FolderProps {
  agentId: string;
  call: Runtime["call"];
  path: string;
  depth: number;
  selected: string | null;
  onSelect: (path: string) => void;
}

const ROW = "flex w-full items-center gap-1.5 py-1 pr-3 text-left font-mono text-xs hover:bg-accent";

/** Read each time it is opened. */
function Folder({ agentId, call, path, depth, selected, onSelect }: FolderProps) {
  const [entries, setEntries] = useState<FileEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());

  const load = useCallback(
    () => call("files.list", { agent_id: agentId, path }).then(setEntries, (err: unknown) => setError(errorText(err))),
    [agentId, call, path],
  );
  useEffect(() => void load(), [load]);

  const indent = { paddingLeft: `${0.75 + depth * 0.9}rem` };
  if (error) return <p className="px-3 py-1 text-xs text-destructive">{error}</p>;
  if (!entries) return <p className="py-1 text-xs text-muted-foreground" style={indent}>Reading…</p>;
  if (entries.length === 0) return <p className="py-1 text-xs text-muted-foreground" style={indent}>Empty</p>;
  return (
    <ul>
      {entries.map(({ name, kind }) => {
        const full = path ? `${path}/${name}` : name;
        if (kind === "folder") {
          const isOpen = open.has(name);
          const toggle = () => {
            const next = new Set(open);
            if (!next.delete(name)) next.add(name);
            setOpen(next);
          };
          return (
            <li key={name}>
              <button type="button" aria-expanded={isOpen} className={ROW} style={indent} onClick={toggle}>
                <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", isOpen && "rotate-90")} aria-hidden />
                <span className="truncate">{plain(name)}</span>
              </button>
              {isOpen ? <Folder agentId={agentId} call={call} path={full} depth={depth + 1} selected={selected} onSelect={onSelect} /> : null}
            </li>
          );
        }
        const Icon = kind === "file" ? File : FileQuestion;
        return (
          <li key={name}>
            <button type="button" aria-pressed={selected === full} className={cn(ROW, selected === full && "bg-accent")} style={indent} onClick={() => onSelect(full)}>
              <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="truncate">{plain(name)}</span>
            </button>
          </li>
        );
      })}
      {entries.length >= MAX_ENTRIES ? <li className="py-1 text-xs text-muted-foreground" style={indent}>Only the first {MAX_ENTRIES} are shown.</li> : null}
    </ul>
  );
}
