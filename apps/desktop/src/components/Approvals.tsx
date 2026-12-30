import type { Approval, Decision } from "@pcc/protocol";
import { ApprovalQuestion, Button, useSettled } from "@pcc/ui";
import { useState } from "react";
import { errorText, timeAgo } from "../lib/format";

interface ApprovalsProps {
  approvals: Approval[];
  agentName: (approval: Approval) => string;
  onAnswer: (approvalId: string, decision: Decision) => Promise<boolean>;
  onOpen: (agentId: string) => void;
  online: boolean;
  now: number;
}

/** All open questions of this computer. */
export function Approvals({ approvals, agentName, onAnswer, onOpen, online, now }: ApprovalsProps) {
  const settled = useSettled(approvals.map(({ id }) => id).join());
  return (
    <section aria-label="Needs you" className="flex min-h-0 flex-1 flex-col">
      <h2 className="hud-label px-4 pb-2 pt-4" role="status">
        Needs you{approvals.length > 0 ? ` (${approvals.length})` : ""}
      </h2>
      {approvals.length === 0 ? (
        <p className="px-4 text-sm text-muted-foreground">{online ? "No open questions." : "Not known while the runtime is not connected."}</p>
      ) : (
        <ul className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-4">
          {approvals.map((approval) => (
            <Question
              key={approval.id}
              approval={approval}
              agentName={agentName(approval)}
              onAnswer={onAnswer}
              onOpen={onOpen}
              enabled={online && settled}
              now={now}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

interface QuestionProps extends Pick<ApprovalsProps, "onAnswer" | "onOpen" | "now"> {
  approval: Approval;
  agentName: string;
  enabled: boolean;
}

function Question({ approval, agentName, onAnswer, onOpen, enabled, now }: QuestionProps) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function answer(decision: Decision) {
    setSending(true);
    setError(null);
    try {
      if (!(await onAnswer(approval.id, decision))) setError("This was already answered, or the agent has stopped.");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSending(false);
    }
  }

  return (
    <li className="space-y-1.5">
      <button type="button" className="text-sm font-medium hover:underline" onClick={() => onOpen(approval.agent_id)}>
        {agentName}
      </button>
      <ApprovalQuestion tool={approval.tool} detail={approval.detail} asked={`Asked ${timeAgo(approval.created_at, now)}`}>
        {(seen) => (
          <>
            {seen ? null : <p className="text-xs text-muted-foreground">There is more below. Scroll to the end before you allow it.</p>}
            <div className="flex gap-2">
              <Button disabled={!enabled || !seen || sending} onClick={() => void answer("allow")}>
                Allow once
              </Button>
              <Button variant="secondary" disabled={!enabled || sending} onClick={() => void answer("deny")}>
                Deny
              </Button>
            </div>
            {error ? (
              <p role="alert" className="break-words text-xs text-destructive">
                {error}
              </p>
            ) : null}
          </>
        )}
      </ApprovalQuestion>
    </li>
  );
}
