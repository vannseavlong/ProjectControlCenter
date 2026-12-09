/**
 * Widget summary contract — the single source of truth shared by the web API
 * (`GET /api/widget/summary`), the iOS widget (apps/ios) and the Android widget (apps/android).
 * Swift and Kotlin models are hand-mirrored from this file; when you change it, bump `version`
 * if the change is breaking and update both mirrors plus `fixtures/widget-summary.json`.
 */
export type WidgetBackendState = "up" | "down" | "sleeping" | "unknown";
export type WidgetDeployState = "ready" | "building" | "error" | "canceled" | "unknown";
/** Drives the green / amber / red glow of the widget's central gauge. */
export type WidgetOverall = "ok" | "degraded" | "down";

export interface WidgetProject {
  id: string;
  name: string;
  type: "frontend" | "backend";
  /** Null for frontend projects. */
  backend: WidgetBackendState | null;
  /** Latest ping response time in ms; null when unknown or not a backend. */
  responseMs: number | null;
  /** Null for backend projects. */
  deploy: WidgetDeployState | null;
  /** ISO timestamp of the last check for this project. */
  updatedAt: string | null;
}

export interface WidgetTotals {
  projects: number;
  up: number;
  down: number;
  sleeping: number;
  unknown: number;
}

export interface WidgetSummary {
  version: 1;
  generatedAt: string;
  overall: WidgetOverall;
  totals: WidgetTotals;
  /** Capped (default 12), problem projects first. */
  projects: WidgetProject[];
  /** Deep-link target the widgets open on tap. */
  appUrl: string;
}
