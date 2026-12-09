"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@pcc/ui";
import { api } from "@/lib/api-client";

const KEY = ["widget-token"] as const;

export function useWidgetTokenStatus() {
  return useQuery({ queryKey: KEY, queryFn: api.widgetToken.status });
}

export function useCreateWidgetToken() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.widgetToken.create,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: KEY }),
    onError: (error: Error) => toast.error(error.message),
  });
}

export function useRevokeWidgetToken() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.widgetToken.revoke,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: KEY });
      toast.success("Widget token revoked");
    },
    onError: (error: Error) => toast.error(error.message),
  });
}
