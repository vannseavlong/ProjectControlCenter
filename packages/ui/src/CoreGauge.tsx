import { cn } from "./cn";

export type CoreGaugeTone = "up" | "sleeping" | "down";

export interface CoreGaugeProps {
  /** Healthy count shown in the centre and as the arc fill. */
  value: number;
  total: number;
  /** Overall health — drives the green / amber / red glow. */
  tone: CoreGaugeTone;
  size?: number;
  label?: string;
  className?: string;
}

const TICKS = 60;

/** Rounded because Node and the browser differ in the last digits of sin/cos, which breaks hydration. */
const point = (trig: number, radius: number) => Math.round((100 + trig * radius) * 1000) / 1000;

/**
 * Radial "core" gauge for the engine-HUD look: tick ring, health arc, glowing centre. Presentation
 * only; the same shape is mirrored natively in the iOS/Android widgets (see Tasks/widgets-design.md).
 */
export function CoreGauge({ value, total, tone, size = 160, label = "HEALTH", className }: CoreGaugeProps) {
  const ratio = total > 0 ? Math.min(1, Math.max(0, value / total)) : 0;
  const color = `oklch(var(--status-${tone}))`;
  const R = 62;
  const C = 2 * Math.PI * R;

  return (
    <svg
      viewBox="0 0 200 200"
      width={size}
      height={size}
      role="img"
      aria-label={`${value} of ${total} healthy`}
      className={cn("shrink-0", className)}
    >
      {Array.from({ length: TICKS }, (_, i) => {
        const a = (i / TICKS) * Math.PI * 2 - Math.PI / 2;
        const long = i % 5 === 0;
        const r1 = long ? 80 : 84;
        const lit = i / TICKS <= ratio;
        return (
          <line
            key={i}
            x1={point(Math.cos(a), r1)}
            y1={point(Math.sin(a), r1)}
            x2={point(Math.cos(a), 92)}
            y2={point(Math.sin(a), 92)}
            stroke={lit ? color : "oklch(var(--primary))"}
            strokeOpacity={lit ? 0.9 : long ? 0.45 : 0.22}
            strokeWidth={long ? 2.2 : 1.4}
            strokeLinecap="round"
          />
        );
      })}
      <circle cx="100" cy="100" r={R} fill="none" stroke="oklch(var(--primary) / 0.18)" strokeWidth="9" />
      <circle
        cx="100"
        cy="100"
        r={R}
        fill="none"
        stroke={color}
        strokeWidth="9"
        strokeLinecap="round"
        strokeDasharray={`${C * ratio} ${C}`}
        transform="rotate(-90 100 100)"
        style={{ filter: `drop-shadow(0 0 6px ${color})` }}
      />
      <circle cx="100" cy="100" r="44" fill={color} fillOpacity="0.1" stroke={color} strokeOpacity="0.5" />
      <text
        x="100"
        y="104"
        textAnchor="middle"
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        fontSize="28"
        fontWeight="700"
        fill="oklch(var(--foreground))"
      >
        {value}/{total}
      </text>
      <text
        x="100"
        y="124"
        textAnchor="middle"
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        fontSize="9"
        letterSpacing="2"
        fill="oklch(var(--muted-foreground))"
      >
        {label}
      </text>
    </svg>
  );
}
