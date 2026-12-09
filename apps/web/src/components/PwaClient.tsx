"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@pcc/ui";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const DISMISS_KEY = "pcc-install-dismissed";

function isStandalone(): boolean {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function subscribeOnline(callback: () => void) {
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}

/** Registers the service worker, shows an offline banner, and offers installation (Chromium prompt or iOS hint). */
export function PwaClient() {
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [dismissedNow, setDismissedNow] = useState(false);
  const iosEligible = useSyncExternalStore(
    () => () => undefined,
    () => /iphone|ipad|ipod/i.test(navigator.userAgent) && localStorage.getItem(DISMISS_KEY) !== "1" && !isStandalone(),
    () => false,
  );
  const showIosHint = iosEligible && !dismissedNow;
  const offline = !useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);

  useEffect(() => {
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    }

    const dismissed = localStorage.getItem(DISMISS_KEY) === "1";
    const onPrompt = (event: Event) => {
      event.preventDefault();
      if (!dismissed && !isStandalone()) setInstallEvent(event as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);

    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
    };
  }, []);

  function dismiss() {
    localStorage.setItem(DISMISS_KEY, "1");
    setInstallEvent(null);
    setDismissedNow(true);
  }

  async function install() {
    if (!installEvent) return;
    await installEvent.prompt();
    await installEvent.userChoice;
    setInstallEvent(null);
  }

  return (
    <>
      {offline && (
        <div role="status" className="fixed inset-x-0 top-0 z-[60] bg-status-sleeping/90 px-3 py-1 text-center font-mono text-xs text-background">
          OFFLINE — SHOWING LAST SYNCED DATA
        </div>
      )}
      {(installEvent || showIosHint) && (
        <div className="fixed inset-x-3 bottom-3 z-[60] flex items-center gap-3 rounded-lg border border-primary/40 bg-card/95 p-3 shadow-lg backdrop-blur md:left-auto md:max-w-sm">
          <p className="flex-1 text-sm">
            {installEvent ? "Install Project Control Center as an app." : "Install: tap Share, then Add to Home Screen."}
          </p>
          {installEvent && <Button onClick={install}>Install</Button>}
          <Button variant="ghost" onClick={dismiss}>Not now</Button>
        </div>
      )}
    </>
  );
}
