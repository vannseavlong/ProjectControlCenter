import { Button, Textarea } from "@pcc/ui";
import { SendHorizontal } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import { errorText } from "../lib/format";

interface ComposerProps {
  agentName: string;
  /** Kept by the parent, so a half-written message survives a change of view. */
  text: string;
  onText: (text: string) => void;
  onSend: (text: string) => Promise<void>;
  /** Why nothing can be sent now. */
  blocked: string | null;
  rows?: number;
  placeholder?: string;
}

export function Composer({ agentName, text, onText, onSend, blocked, rows = 2, placeholder }: ComposerProps) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    const message = text.trim();
    if (!message || blocked || sending) return;
    setSending(true);
    setError(null);
    try {
      await onSend(message);
      onText("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSending(false);
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    // Enter also confirms a word in Khmer, Chinese or Japanese input. That must not send.
    // WebKit reports that Enter with the old code 229, after `isComposing` has already ended.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    void send();
  }

  return (
    <div className="space-y-1.5">
      <div className="flex items-end gap-2">
        <Textarea
          rows={rows}
          value={text}
          readOnly={sending}
          onChange={(event) => onText(event.target.value)}
          onKeyDown={onKeyDown}
          aria-label={`Message to ${agentName}`}
          placeholder={blocked ?? placeholder ?? `Message ${agentName}`}
          className="min-h-0 resize-none text-sm"
        />
        <Button className="h-9 shrink-0" aria-label="Send" disabled={!text.trim() || !!blocked || sending} onClick={() => void send()}>
          <SendHorizontal className="size-4" aria-hidden />
        </Button>
      </div>
      {error ? (
        <p role="alert" className="break-words text-xs text-destructive">
          Not sent. {error}
        </p>
      ) : null}
    </div>
  );
}
