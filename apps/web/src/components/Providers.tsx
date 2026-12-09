"use client";

import { useState, type ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { Toaster } from "@pcc/ui";
import { OFFLINE_MAX_AGE_MS, PERSISTED_QUERY_ROOTS, createOfflinePersister } from "@/lib/offline";
import { PwaClient } from "./PwaClient";

/** plan §11: poll on an interval, not every render — 45s default matches the 30-60s guidance. */
const DEFAULT_REFETCH_INTERVAL_MS = 45_000;

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            refetchInterval: DEFAULT_REFETCH_INTERVAL_MS,
            refetchOnWindowFocus: false,
            retry: 1,
            // Must be >= the persister's maxAge, or restored queries are garbage-collected immediately.
            gcTime: OFFLINE_MAX_AGE_MS,
          },
        },
      }),
  );

  const [persister] = useState(createOfflinePersister);

  return (
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={{
        persister,
        maxAge: OFFLINE_MAX_AGE_MS,
        dehydrateOptions: {
          shouldDehydrateQuery: (query) =>
            query.state.status === "success" && PERSISTED_QUERY_ROOTS.includes(String(query.queryKey[0])),
        },
      }}
    >
      {children}
      <Toaster />
      <PwaClient />
    </PersistQueryClientProvider>
  );
}
