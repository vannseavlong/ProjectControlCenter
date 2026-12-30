"use client";

import { Square } from "lucide-react";
import { ApprovalQuestion, Button, Card, useSettled } from "@pcc/ui";
import type { Agent, Device, PendingApproval } from "@pcc/types";
import { useRunSignal } from "@/hooks/useRunSignal";
import { RefusedError } from "@/lib/api-client";
import { currentRun, type CurrentRun } from "@/lib/devices";
import { formatRelativeTime } from "@/lib/format";

/** A computer looks for answers every 10 s. After this long, "about 10 seconds" is no longer true. */
const PICKUP_LATE_MS = 60_000;

const BUTTON_CLASS = "min-h-11 sm:min-h-9";

/** What became of a click. The computer's next report, not this, shows that an answer took effect. */
function SignalStatus({ signal, run, now }: { signal: ReturnType<typeof useRunSignal>; run: CurrentRun; now: number }) {
  let status = "";
  if (signal.isPending) status = "Sending…";
  else if (signal.isSuccess && run.online) {
    status =
      now - signal.submittedAt > PICKUP_LATE_MS
        ? `Sent, but ${run.device.name} has not picked it up yet.`
        : `Sent, ${run.device.name} picks this up within about 10 seconds.`;
  }
  return (
    <>
      <p role="status" className="text-sm text-muted-foreground empty:hidden">
        {status}
      </p>
      {signal.isError ? (
        <p role="alert" className="break-words text-sm text-destructive">
          {signal.error instanceof RefusedError ? "Not sent." : "Could not confirm that this was sent."}{" "}
          {signal.error.message}
        </p>
      ) : null}
    </>
  );
}

interface ApprovalProps {
  agentId: string;
  approval: PendingApproval;
  run: CurrentRun;
  settled: boolean;
  now: number;
}

function Approval({ agentId, approval, run, settled, now }: ApprovalProps) {
  const signal = useRunSignal();
  const disabled = !run.online || !settled || signal.isPending || signal.isSuccess;
  const answer = (kind: "allow" | "deny") => signal.mutate({ agent_id: agentId, kind, target_id: approval.id });

  return (
    <li>
      <ApprovalQuestion tool={approval.tool} detail={approval.detail} asked={`Asked ${formatRelativeTime(approval.at, now)}`}>
        {(seen) => (
          <>
            {approval.cut ? (
              <p className="text-sm text-muted-foreground">
                This is only the beginning, the rest is too long to show here. To read and allow it, run{" "}
                <code className="font-mono text-xs text-foreground [overflow-wrap:anywhere]">
                  pnpm --filter @pcc/agent-bridge watch
                </code>{" "}
                on {run.device.name}.
              </p>
            ) : seen ? null : (
              <p className="text-sm text-muted-foreground">There is more below. Scroll to the end before you allow it.</p>
            )}
            <div className="flex flex-wrap gap-2">
              {approval.cut ? null : (
                <Button className={BUTTON_CLASS} disabled={disabled || !seen} onClick={() => answer("allow")}>
                  Allow once
                </Button>
              )}
              <Button variant="secondary" className={BUTTON_CLASS} disabled={disabled} onClick={() => answer("deny")}>
                Deny
              </Button>
            </div>
            <SignalStatus signal={signal} run={run} now={now} />
          </>
        )}
      </ApprovalQuestion>
    </li>
  );
}

function StopRun({ agentId, commandId, run, now }: { agentId: string; commandId: string; run: CurrentRun; now: number }) {
  const signal = useRunSignal();
  return (
    <div className="space-y-2">
      <Button
        variant="secondary"
        className={BUTTON_CLASS}
        disabled={!run.online || signal.isPending || signal.isSuccess}
        onClick={() => signal.mutate({ agent_id: agentId, kind: "stop", target_id: commandId })}
      >
        <Square className="mr-2 size-4" aria-hidden /> Stop
      </Button>
      <SignalStatus signal={signal} run={run} now={now} />
    </div>
  );
}

interface AgentRunCardProps {
  agent: Agent;
  devices: Device[] | undefined;
  now: number;
}

/** The agent's current run: its open questions and a way to stop it. Shows nothing when it isn't working. */
export function AgentRunCard({ agent, devices, now }: AgentRunCardProps) {
  const run = currentRun(agent, devices, now);
  const waiting = run?.activity.state === "waiting";
  const approvals = (waiting && run.activity.approvals) || [];
  const settled = useSettled(approvals.map(({ id }) => id).join());
  const title = waiting ? `${agent.agent_name} is waiting for your answer` : `${agent.agent_name} is working`;

  return (
    <>
      {/* Always there: a live region added together with its text is often not announced. */}
      <p role="status" className="sr-only">
        {run?.online ? title : ""}
      </p>
      {run ? (
        <Card className={waiting && run.online ? "space-y-3 border-status-sleeping/60" : "space-y-3"}>
          <h2 className="break-words text-sm font-semibold text-foreground">
            {run.online ? title : `Last known: ${title}`}
          </h2>
          {run.online ? null : (
            <p className="text-sm text-muted-foreground">
              {run.device.name} is offline, seen {formatRelativeTime(run.device.last_seen, now)}. This may be out of date,
              and it can&apos;t receive an answer now.
            </p>
          )}
          {approvals.length > 0 ? (
            <ul className="space-y-3">
              {approvals.map((approval) => (
                <Approval
                  key={approval.id}
                  agentId={agent._id}
                  approval={approval}
                  run={run}
                  settled={settled}
                  now={now}
                />
              ))}
            </ul>
          ) : null}
          {run.activity.command_id ? (
            <StopRun
              key={run.activity.command_id}
              agentId={agent._id}
              commandId={run.activity.command_id}
              run={run}
              now={now}
            />
          ) : null}
        </Card>
      ) : null}
    </>
  );
}
