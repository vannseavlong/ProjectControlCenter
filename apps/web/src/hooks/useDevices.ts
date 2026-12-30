"use client";

import { queryOptions, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { devicesRefetchMs } from "@/lib/devices";

export const DEVICES_KEY = ["devices"] as const;

const query = queryOptions({
  queryKey: DEVICES_KEY,
  queryFn: api.devices.list,
  refetchInterval: ({ state }) => devicesRefetchMs(state.data?.devices, Date.now()),
});

export function useDevices() {
  return useQuery({ ...query, select: (response) => response.devices });
}

/** Messages not started yet, by agent id. Same request as `useDevices`. */
export function useWaitingMessages() {
  return useQuery({ ...query, select: (response) => response.waiting });
}
