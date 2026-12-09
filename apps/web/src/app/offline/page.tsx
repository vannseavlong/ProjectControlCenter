export const metadata = { title: "Offline · Project Control Center" };

/** Precached by the service worker and shown when a page can't be loaded and has no cached copy. */
export default function OfflinePage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-3 p-6 text-center">
      <p className="font-mono text-xs uppercase tracking-widest text-primary">SIGNAL LOST</p>
      <h1 className="text-2xl font-semibold">You&apos;re offline</h1>
      <p className="max-w-sm text-sm text-muted-foreground">
        Project Control Center can&apos;t reach the network. Pages you opened before will still load with
        their last synced data; reconnect to refresh.
      </p>
    </main>
  );
}
