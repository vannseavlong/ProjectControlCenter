import type { AgentMode } from "@pcc/protocol";

const MODES: Record<AgentMode, { name: string; text: string }> = {
  manual: { name: "Manual", text: "Asks before it edits files or runs commands." },
  accept_edits: { name: "Accept edits", text: "Edits files in the project by itself. Asks before it runs commands." },
  plan: { name: "Plan", text: "Only reads, and answers with a plan. Change the mode to have it carried out." },
  auto: { name: "Auto", text: "Edits files and runs commands in the sandbox by itself." },
};
const GATE = "Critical actions always ask first: deleting folders, pushing, secrets, the network, anything outside the sandbox.";

interface ModePickerProps<M extends AgentMode> {
  modes: readonly M[];
  value: M | null;
  onChange: (mode: M | null) => void;
  /** The agent has full access from the portal, which is used when no mode is chosen. */
  hasFullAccess?: boolean;
  /** Codex has a sandbox, but nothing that asks about critical actions in it. */
  isCodex?: boolean;
  disabled: boolean;
}

/** How much agents may do without asking. */
export function ModePicker<M extends AgentMode>({ modes, value, onChange, hasFullAccess = false, isCodex = false, disabled }: ModePickerProps<M>) {
  const shown = value ?? (hasFullAccess ? null : "auto");
  const gate = isCodex ? "Codex asks only before it leaves its sandbox." : GATE;
  const title = `${shown ? MODES[shown].text : "No sandbox, does everything by itself."} ${isCodex && !shown ? "Codex never asks here." : gate}`;
  return (
    <label className="flex items-center gap-2 text-xs text-muted-foreground" title={title}>
      Mode
      <select
        value={shown ?? ""}
        disabled={disabled}
        className="h-7 rounded-md border border-input bg-background px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-60"
        onChange={({ target }) => onChange(modes.find((mode) => mode === target.value) ?? null)}
      >
        {hasFullAccess ? <option value="">Full access</option> : null}
        {modes.map((mode) => (
          <option key={mode} value={mode} disabled={isCodex && (mode === "manual" || mode === "accept_edits")}>
            {MODES[mode].name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** The same in words, where there is room. */
export const ModeText = ({ mode }: { mode: AgentMode }) => (
  <>
    {MODES[mode].text} {GATE}
  </>
);
