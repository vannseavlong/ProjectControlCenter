# Engine HUD — design tokens

Original style shared by the PWA dashboard and the iOS/Android widgets. No film assets, logos or layouts.

| Token | Dark (default) | Light |
|---|---|---|
| Panel | navy glass `oklch(0.2 0.04 275 / .78)`, blur 8px | frosted steel `oklch(0.97 0.01 240 / .85)` |
| Accent line | electric cyan `oklch(0.78 0.14 205)` (`--primary`), 1px, ~45% alpha | `oklch(0.6 0.15 220)` |
| Texture | hex grid, cyan ~7% alpha, vector (no bitmap) | same, ~5% |
| Text | `--foreground` / `--muted-foreground` | dark ink, contrast >= 4.5:1 |
| Status glow | `--status-up` green `.72 .19 145`, `--status-sleeping` amber `.8 .16 85`, `--status-down` red `.63 .24 25` | same hues, slightly darker |
| Labels | monospace, 0.7rem, +0.14em tracking, UPPERCASE (`SYS`, `LAT 142ms`, `DEPLOY READY`) | same |

**Core gauge** (`packages/ui` `CoreGauge`): 60-tick ring (every 5th longer), 9px arc filled to `up/total`, glow colour = overall tone, centre `UP/TOTAL` in mono + `HEALTH` caption.
**Rows**: L-shaped corner brackets (top-left + bottom-right), 2px each, accent colour; status dot + name + telemetry.
**Scan line**: 2px gradient sweep. Animated only in the PWA and only without `prefers-reduced-motion`; a static frame (line at ~35% height) in native widgets.
**Widget sizes**: small = core + counts; medium = core + 3 rows; large = core + 6 rows; lock screen = mini gauge + `n/N`.

Web implementation: `.hud-panel`, `.hud-brackets`, `.hud-scan`, `.hud-label` in `apps/web/src/app/globals.css`.
