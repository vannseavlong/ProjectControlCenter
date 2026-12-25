"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@pcc/ui";
import { api } from "@/lib/api-client";

const KEY = ["portfolio-key"] as const;

export function usePortfolioKeyStatus() {
  return useQuery({ queryKey: KEY, queryFn: api.portfolioKey.status });
}

export function useCreatePortfolioKey() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.portfolioKey.create,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: KEY }),
    onError: (error: Error) => toast.error(error.message),
  });
}

export function useRevokePortfolioKey() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.portfolioKey.revoke,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: KEY });
      toast.success("Portfolio update key revoked");
    },
    onError: (error: Error) => toast.error(error.message),
  });
}
