import type { Metadata } from "next";
import { Download } from "lucide-react";
import { Button, Card } from "@pcc/ui";
import { latestRelease, RELEASES_URL } from "@/lib/desktop-release";

export const metadata: Metadata = { title: "Download" };
/** Asks GitHub on each visit, so a new release shows at once. */
export const dynamic = "force-dynamic";

const STEPS = [
  "Open the downloaded file and drag Project Control Center to Applications. If an older version is open, choose Stop runtime in it first, then quit it.",
  "Open it from Applications. The first time, macOS refuses, because the app is not signed by Apple. Go to System Settings, Privacy & Security, and choose Open Anyway.",
  "Follow the start screen: it shows how to give the app access to your Google Sheet, then starts the agent runtime. Claude Code has to be installed and signed in on that Mac.",
];

export default async function DownloadPage() {
  const release = await latestRelease();
  return (
    <div className="max-w-3xl space-y-4">
      <h1 className="text-2xl font-semibold">Download</h1>

      <Card className="space-y-4">
        <div className="space-y-1">
          <h2 className="text-sm font-semibold">Mac app</h2>
          <p className="text-sm text-muted-foreground">Runs agents on your Mac, with live output, goals and voice commands. For Apple silicon (M1 or newer) and macOS 13 or newer.</p>
        </div>
        {release === "none" ? (
          <p className="text-sm">Nothing was released yet.</p>
        ) : release === "unknown" ? (
          <p className="text-sm">
            GitHub could not be asked for the newest version.{" "}
            <a className="underline underline-offset-2" href={RELEASES_URL}>
              See all versions on GitHub
            </a>
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <Button asChild>
              <a href={release.url}>
                <Download className="size-4" aria-hidden /> Download {release.version}
              </a>
            </Button>
            <span className="text-xs text-muted-foreground">
              {Math.round(release.bytes / 1_000_000)} MB, released {new Date(release.publishedAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}
            </span>
            <a className="text-xs underline underline-offset-2" href={RELEASES_URL}>
              All versions
            </a>
          </div>
        )}
        <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
          {STEPS.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <p className="text-sm text-muted-foreground">You need this page once per Mac. After version 0.2.0 the app tells you about new versions and installs them itself.</p>
        <p className="text-sm text-muted-foreground">
          If the runtime does not start after that, run this in Terminal and open the app again:{" "}
          <code className="font-mono text-xs [overflow-wrap:anywhere]">xattr -dr com.apple.quarantine &quot;/Applications/Project Control Center.app&quot;</code>
        </p>
      </Card>

      <Card className="space-y-1">
        <h2 className="text-sm font-semibold">Windows, phone or tablet</h2>
        <p className="text-sm text-muted-foreground">
          There is no Windows app yet. Install this website instead: in Chrome or Edge, choose Install in the address bar. On a phone, choose
          Add to Home Screen. You can message your agents, answer their questions and stop them, wherever they run.
        </p>
      </Card>
    </div>
  );
}
