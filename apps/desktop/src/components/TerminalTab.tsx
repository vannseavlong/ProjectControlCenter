import { useEffect, useRef } from "react";
import "@xterm/xterm/css/xterm.css";
import { openTerminal } from "../lib/terminals";

/** The owner's own shell in the folder the agent works in. It goes on while something else is on screen. */
export function TerminalTab({ agentId, folder }: { agentId: string; folder: string }) {
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const terminal = openTerminal(agentId, folder);
    box.append(terminal.element);
    terminal.fit();
    terminal.focus();
    const observer = new ResizeObserver(() => terminal.fit());
    observer.observe(box);
    return () => {
      observer.disconnect();
      terminal.element.remove();
    };
  }, [agentId, folder]);
  return <div ref={boxRef} className="min-h-0 flex-1 overflow-hidden bg-background p-3" />;
}
