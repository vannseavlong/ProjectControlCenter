"use client";

import { useCallback, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Command, CommandStatus } from "@pcc/types";
import { DEVICES_KEY } from "@/hooks/useDevices";
import { api } from "@/lib/api-client";
import { GIVE_UP_MS, MAX_FAILING_MS, WORK_CHECK_MS, nextCheckMs } from "@/lib/command-poll";
import { isWorkingNow } from "@/lib/devices";

export type CommandOutcome =
  | { kind: "done"; command: Command }
  | { kind: "failed"; command: Command }
  | { kind: "timeout"; status: CommandStatus }
  | { kind: "error"; message: string }
  /** Another poll took over, or the page moved on. The command itself goes on. */
  | { kind: "cancelled" };

/**
 * Checks `GET /api/commands/:id` until the command is `done` or `failed`, or there is no point in
 * going on. Only one poll runs at a time: starting a new one, or unmounting, cancels the last.
 */
export function useCommandPoll() {
  const queryClient = useQueryClient();
  const cancelRef = useRef<(() => void) | null>(null);

  const cancel = useCallback(() => {
    cancelRef.current?.();
    cancelRef.current = null;
  }, []);

  // A message can still be on its way when the page closes. Nothing could cancel a poll started then.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancel();
    };
  }, [cancel]);

  const poll = useCallback(
    (commandId: string, agentId: string) =>
      new Promise<CommandOutcome>((resolve) => {
        cancel();
        if (!mounted.current) return resolve({ kind: "cancelled" });
        let timer: ReturnType<typeof setTimeout>;
        let settled = false;
        const startedAt = Date.now();
        let nextWorkCheckAt = startedAt + GIVE_UP_MS;
        let failingSince: number | null = null;
        let lastCheck = false;
        let checksInProgress = 0;

        const finish = (outcome: CommandOutcome) => {
          settled = true;
          clearTimeout(timer);
          resolve(outcome);
        };
        cancelRef.current = () => finish({ kind: "cancelled" });

        const schedule = () => {
          timer = setTimeout(() => void check(), nextCheckMs(Date.now() - startedAt, failingSince !== null));
        };

        // Not from the cache: a hidden tab stops refreshing it.
        const isAgentWorking = async () => {
          const { devices } = await queryClient.fetchQuery({ queryKey: DEVICES_KEY, queryFn: api.devices.list, staleTime: 0 });
          return isWorkingNow(agentId, devices, Date.now());
        };

        const refreshDevices = () => void queryClient.invalidateQueries({ queryKey: DEVICES_KEY });

        async function check() {
          try {
            const { command } = await api.commands.get(commandId);
            if (settled) return;
            if (command.status === "done" || command.status === "failed") {
              refreshDevices();
              return finish({ kind: command.status, command });
            }
            // The second time, because the computer reports the run a moment after it takes the command.
            if (command.status === "in_progress" && ++checksInProgress === 2) refreshDevices();
            if (Date.now() >= nextWorkCheckAt) {
              // A question to the owner can stay open for hours, so time alone doesn't end this.
              if (await isAgentWorking()) {
                lastCheck = false;
                nextWorkCheckAt = Date.now() + WORK_CHECK_MS;
              } else if (lastCheck) {
                return finish({ kind: "timeout", status: command.status });
              } else {
                lastCheck = true; // It may have finished between the two reads, so look once more.
              }
            }
            failingSince = null;
          } catch (error) {
            if (settled) return;
            failingSince ??= Date.now();
            if (Date.now() - failingSince >= MAX_FAILING_MS) {
              return finish({ kind: "error", message: error instanceof Error ? error.message : "Failed to check command status" });
            }
          }
          if (!settled) schedule();
        }

        schedule();
      }),
    [cancel, queryClient],
  );

  return { poll, cancel };
}
