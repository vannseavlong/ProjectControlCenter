"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api-client";

/** As often as a computer reports. More would only use up the sheet's read quota. */
const REFETCH_INTERVAL_MS = 30_000;

const query = { queryKey: ["devices"], queryFn: api.devices.list, refetchInterval: REFETCH_INTERVAL_MS };

export function useDevices() {
  return useQuery({ ...query, select: (response) => response.devices });
}

/** Messages not started yet, by agent id. Same request as `useDevices`. */
export function useWaitingMessages() {
  return useQuery({ ...query, select: (response) => response.waiting });
}
