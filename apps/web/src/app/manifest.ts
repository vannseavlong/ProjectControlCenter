import type { MetadataRoute } from "next";

/** Matches the dark `--background` token in globals.css so the splash/status bar blend with the app. */
const THEME = "#0b1020";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Project Control Center",
    short_name: "PCC",
    description: "Mission Control for your projects: backend uptime, deploy status and agents.",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: THEME,
    theme_color: THEME,
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
