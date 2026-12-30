"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { revealHidden } from "./untrusted-text";

/** How long the buttons rest after the questions moved, so a click meant for one can't hit the next. */
const SETTLE_MS = 1_000;

/** Text written by an agent, exactly as it is. The override keeps right-to-left letters from reordering a command. */
export function UntrustedText({ text }: { text: string }) {
  return (
    <span dir="ltr" className="[unicode-bidi:bidi-override]">
      {revealHidden(text).map((part, index) =>
        part.escaped ? (
          <mark key={index} className="rounded-sm bg-status-sleeping/20 text-status-sleeping">
            {part.text}
          </mark>
        ) : (
          part.text
        ),
      )}
    </span>
  );
}

/** Whether all of a scrolling box has been in view. Measured, because only the browser knows how text wraps. */
function useSeenToEnd() {
  const boxRef = useRef<HTMLPreElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);

  useEffect(() => {
    const box = boxRef.current;
    const content = contentRef.current;
    if (!box || !content) return;
    const check = () => {
      if (box.scrollTop + box.clientHeight >= box.scrollHeight - 2) setSeen(true);
    };
    const observer = new ResizeObserver(check); // Also reports once at the start.
    observer.observe(content);
    box.addEventListener("scroll", check, { passive: true });
    return () => {
      observer.disconnect();
      box.removeEventListener("scroll", check);
    };
  }, []);

  return { boxRef, contentRef, seen };
}

/** False for a moment after `key` changes. */
export function useSettled(key: string): boolean {
  const [settledKey, setSettledKey] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setSettledKey(key), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [key]);
  return settledKey === key;
}

export interface ApprovalQuestionProps {
  tool: string;
  /** The whole command, path or input, written by an agent. */
  detail: string;
  /** Such as "Asked 2 min ago". */
  asked: string;
  /** `seen` is false until all of `detail` has been in view. Don't let the owner allow it before that. */
  children: (seen: boolean) => ReactNode;
}

/** What an agent asks to do, shown so that nothing of it can be missed or misread. */
export function ApprovalQuestion({ tool, detail, asked, children }: ApprovalQuestionProps) {
  const { boxRef, contentRef, seen } = useSeenToEnd();
  return (
    <div className="space-y-3 rounded-md border border-border p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="min-w-0 break-all font-mono text-sm font-medium">
          <UntrustedText text={tool} />
        </h3>
        <span className="text-xs text-muted-foreground">{asked}</span>
      </div>
      <pre
        ref={boxRef}
        tabIndex={0}
        role="region"
        aria-label="What the agent wants to do"
        className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-md bg-muted p-3 font-mono text-xs [overflow-wrap:anywhere] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <div ref={contentRef}>
          <UntrustedText text={detail} />
        </div>
      </pre>
      {children(seen)}
    </div>
  );
}
