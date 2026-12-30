import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { shell } from "./shell";

/** A terminal lives on while another tab or agent is on screen, so it is kept outside of React. */
export interface OpenTerminal {
  /** Put this into the page to show it. */
  element: HTMLElement;
  /** Fits it to the element's current size. */
  fit(): void;
  focus(): void;
}

interface Entry extends OpenTerminal {
  id: string;
  terminal: Terminal;
  /** For the messages of a shell that is gone, and for a start that failed. */
  ended: boolean;
}

/** By agent and folder, so an agent that gets its own copy also gets a terminal in it. */
const entries = new Map<string, Entry>();
let listening: Promise<unknown> | null = null;

const byId = (id: string) => [...entries.values()].find((entry) => entry.id === id);

function listen(): Promise<unknown> {
  listening ??= Promise.all([
    shell.terminal.onOutput((id, data) => {
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
      const entry = byId(id);
      if (entry) entry.terminal.write(bytes, () => void shell.terminal.shown(id, bytes.length));
      else void shell.terminal.shown(id, bytes.length);
    }),
    shell.terminal.onEnded((id) => {
      const entry = byId(id);
      if (!entry) return;
      entry.ended = true;
      entry.terminal.write("\r\n\x1b[2mThe shell has ended. Press Enter for a new one.\x1b[0m\r\n");
    }),
  ]);
  return listening;
}

const css = (name: string) => `oklch(${getComputedStyle(document.documentElement).getPropertyValue(name)})`;

/** xterm reads only common colour notations. */
function toHex(color: string): string {
  const context = document.createElement("canvas").getContext("2d")!;
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
  return `#${[r, g, b].map((part) => part.toString(16).padStart(2, "0")).join("")}`;
}

export function openTerminal(agentId: string, folder: string): OpenTerminal {
  const key = `${agentId}\n${folder}`;
  const known = entries.get(key);
  if (known) return known;

  const element = document.createElement("div");
  element.className = "h-full w-full";
  const terminal = new Terminal({
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    fontSize: 12,
    scrollback: 5_000,
    theme: {
      background: toHex(css("--background")),
      foreground: toHex(css("--foreground")),
      cursor: toHex(css("--primary")),
      selectionBackground: toHex(css("--accent")),
    },
  });
  const fitAddon = new FitAddon();
  terminal.loadAddon(fitAddon);
  let opened = false;

  async function start() {
    entry.id = crypto.randomUUID();
    entry.ended = false;
    try {
      await listen();
      await shell.terminal.open(entry.id, folder, terminal.rows, terminal.cols);
      if (entries.get(key) !== entry) await shell.terminal.close(entry.id); // Closed while it started.
    } catch (err) {
      entry.ended = true;
      terminal.write(`Could not open a shell: ${String(err)}\r\nPress Enter to try again.\r\n`);
    }
  }

  const entry: Entry = {
    id: "",
    terminal,
    ended: false,
    element,
    fit() {
      if (!element.isConnected) return;
      if (!opened) {
        opened = true;
        terminal.open(element); // Only now, because it measures its letters.
        fitAddon.fit();
        void start();
      } else fitAddon.fit();
    },
    focus: () => terminal.focus(),
  };
  terminal.onData((data) => {
    if (!entry.ended) void shell.terminal.write(entry.id, data).catch(() => {});
    else if (data === "\r") void start();
  });
  terminal.onResize(({ rows, cols }) => {
    if (entry.id && !entry.ended) void shell.terminal.resize(entry.id, rows, cols);
  });
  entries.set(key, entry);
  return entry;
}

/** For when a folder is about to be removed. */
export function closeTerminal(agentId: string, folder: string): void {
  const key = `${agentId}\n${folder}`;
  const entry = entries.get(key);
  if (!entry) return;
  entries.delete(key);
  entry.terminal.dispose();
  void shell.terminal.close(entry.id);
}
