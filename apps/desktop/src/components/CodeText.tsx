import type { TextView } from "@pcc/protocol";
import { cn, revealHidden } from "@pcc/ui";
import { memo } from "react";

const plain = (text: string) => revealHidden(text).map((part) => part.text).join("");

/** Text of a file or of a difference, written by an agent or anyone else. */
export const CodeText = memo(function CodeText({ view, isDiff = false }: { view: TextView; isDiff?: boolean }) {
  if (view.binary) return <p className="p-4 text-sm text-muted-foreground">This is not text, so it can&apos;t be shown.</p>;
  if (!view.text) return <p className="p-4 text-sm text-muted-foreground">{isDiff ? "No change in the content." : "The file is empty."}</p>;
  let inHeader = isDiff;
  const classOf = (line: string) => {
    if (line.startsWith("diff --git ")) inHeader = true;
    else if (line.startsWith("@@")) inHeader = false;
    return inHeader ? "text-muted-foreground" : diffClass(line);
  };
  return (
    <>
      {view.cut ? <p className="border-b border-border px-4 py-2 text-xs text-status-sleeping">Too long to show. This is only the beginning.</p> : null}
      <pre className="w-max min-w-full py-2 font-mono text-xs leading-5">
        {view.text
          .replace(/\r?\n$/, "")
          .split(/\r?\n/)
          .map((line, index) => (
            <div key={index} className={cn("px-4 [content-visibility:auto]", isDiff && classOf(line))}>
              {plain(line) || " "}
            </div>
          ))}
      </pre>
    </>
  );
});

function diffClass(line: string): string {
  if (line.startsWith("@@")) return "text-primary";
  if (line.startsWith("+")) return "bg-status-up/10 text-status-up";
  if (line.startsWith("-")) return "bg-status-down/10 text-status-down";
  return "";
}
