const REPO = "vannseavlong/ProjectControlCenter";
const MAC_FILE = "Project-Control-Center-mac.dmg";
/** Published by .github/workflows/desktop-release.yml. */
const FILES = `https://github.com/${REPO}/releases/download/`;

export const RELEASES_URL = `https://github.com/${REPO}/releases`;

export interface DesktopRelease {
  version: string;
  publishedAt: string;
  url: string;
  bytes: number;
}

/** What GitHub says about the newest release. Null when it is not one of the desktop app. */
export function readRelease(value: unknown): DesktopRelease | null {
  const release = value as { tag_name?: unknown; published_at?: unknown; assets?: unknown };
  const version = /^desktop-v(\d+\.\d+\.\d+)$/.exec(String(release?.tag_name))?.[1];
  if (!version || typeof release.published_at !== "string" || !Array.isArray(release.assets)) return null;
  const file = (release.assets as { name?: unknown; size?: unknown; browser_download_url?: unknown }[]).find(({ name }) => name === MAC_FILE);
  if (typeof file?.size !== "number" || typeof file.browser_download_url !== "string" || !file.browser_download_url.startsWith(FILES)) return null;
  return { version, publishedAt: release.published_at, url: file.browser_download_url, bytes: file.size };
}

/** "none": nothing was released yet. "unknown": GitHub could not be asked. */
export async function latestRelease(): Promise<DesktopRelease | "none" | "unknown"> {
  try {
    const response = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json" },
      cache: "no-store", // A kept answer would hide a new release from the first visitor.
      signal: AbortSignal.timeout(5_000),
    });
    if (response.status === 404) return "none";
    if (!response.ok) return "unknown";
    return readRelease(await response.json()) ?? "unknown";
  } catch {
    return "unknown";
  }
}
