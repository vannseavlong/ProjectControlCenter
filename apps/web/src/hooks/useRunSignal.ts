"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { DEVICES_KEY } from "@/hooks/useDevices";
import { api } from "@/lib/api-client";

export function useRunSignal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.runSignals.send,
    // A refusal usually means the run has moved on since the page last looked.
    onError: () => queryClient.invalidateQueries({ queryKey: DEVICES_KEY }),
  });
}
