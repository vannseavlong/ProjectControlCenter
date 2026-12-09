import { del, get, set } from "idb-keyval";
import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";

/**
 * Last-synced dashboard data for offline use. Only these query roots are persisted — settings and
 * the widget-token status are deliberately excluded. Wiped on sign-out (`clearOfflineData`).
 */
const PERSIST_KEY = "pcc-query-cache";
export const PERSISTED_QUERY_ROOTS = ["projects", "agents", "ping-logs"];
export const OFFLINE_MAX_AGE_MS = 1000 * 60 * 60 * 24 * 7;

export function createOfflinePersister() {
  return createAsyncStoragePersister({
    key: PERSIST_KEY,
    throttleTime: 2000,
    storage: {
      getItem: (key) => get<string>(key).then((v) => v ?? null),
      setItem: (key, value) => set(key, value),
      removeItem: (key) => del(key),
    },
  });
}

/** Removes persisted dashboard data and cached pages. Call on sign-out. */
export async function clearOfflineData(): Promise<void> {
  await del(PERSIST_KEY).catch(() => undefined);
  if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
    const registration = await navigator.serviceWorker.getRegistration();
    registration?.active?.postMessage("CLEAR_PAGES");
  }
}
