"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@pcc/ui";
import type { PortfolioItemInput, PortfolioResponse } from "@pcc/types";
import { api } from "@/lib/api-client";

const PORTFOLIO_KEY = ["portfolio"] as const;
/** Changes a few times a week, so it polls far less often than service status (sheet read quota). */
const REFETCH_INTERVAL_MS = 5 * 60_000;

export function usePortfolio() {
  return useQuery({ queryKey: PORTFOLIO_KEY, queryFn: api.portfolio.get, refetchInterval: REFETCH_INTERVAL_MS });
}

export function useCreatePortfolioTab() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.portfolio.setup(),
    onSuccess: (portfolio) => {
      queryClient.setQueryData<PortfolioResponse>(PORTFOLIO_KEY, portfolio);
      toast.success("Portfolio tab created");
    },
    onError: (error: Error) => toast.error(error.message),
  });
}

export function useSavePortfolio() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (items: PortfolioItemInput[]) => api.portfolio.save(items),
    // A poll already on its way would put the old data back after the save.
    onMutate: () => queryClient.cancelQueries({ queryKey: PORTFOLIO_KEY }),
    onSuccess: ({ ready, items, created, updated }) => {
      queryClient.setQueryData<PortfolioResponse>(PORTFOLIO_KEY, { ready, items });
      const parts = [created ? `${created} added` : "", updated ? `${updated} updated` : ""].filter(Boolean);
      toast.success(`Saved: ${parts.join(", ")}`);
    },
    // Some rows may have been saved before the failure. The dialog shows the message itself.
    onError: () => queryClient.invalidateQueries({ queryKey: PORTFOLIO_KEY }),
  });
}
