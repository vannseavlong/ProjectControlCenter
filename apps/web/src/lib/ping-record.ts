import { pingLogsTable, projectsTable } from "@pcc/db";
import type { PingLog, PingStatus, Project, ProjectStatus } from "@pcc/types";
import { RATE_LIMITED_STATUS, type PingResult } from "./render";

export interface RecordedPing {
  project: Project;
  status: ProjectStatus;
}

export interface PingRecord {
  /** New `ping_logs` row. */
  log: Pick<PingLog, "project_id" | "status" | "response_time_ms">;
  /** Fields to update on the project's row. */
  update: Pick<Project, "status" | "last_checked" | "has_health_endpoint">;
}

/**
 * Maps a `PingResult`/`WakeResult` to the rows to store, without writing. The one place this
 * mapping lives — see `apps/web/src/lib/render.ts`'s `PingResult.healthEndpointDetected` for why a
 * timed-out result (`null`) leaves `has_health_endpoint` untouched instead of guessing `false`.
 */
export function toPingRecord(project: Project, result: PingResult): PingRecord {
  // No answer from the service itself: it timed out, or Render turned the request away (429).
  const noAnswer = result.timedOut || result.statusCode === RATE_LIMITED_STATUS;
  const pingStatus: PingStatus = result.ok ? "success" : noAnswer ? "timeout" : "error";
  const status: ProjectStatus = result.ok ? "up" : noAnswer ? "sleeping" : "down";
  return {
    log: { project_id: project._id, status: pingStatus, response_time_ms: result.responseTimeMs },
    update: {
      status,
      last_checked: new Date().toISOString(),
      ...(result.healthEndpointDetected !== null ? { has_health_endpoint: result.healthEndpointDetected } : {}),
    },
  };
}

/**
 * Stores one ping: writes a `ping_logs` row and updates the project's row. Shared by the health,
 * wake and wake-all routes. The cron health check batches its log rows instead, see `health-check.ts`.
 */
export async function recordPingResult(project: Project, result: PingResult): Promise<RecordedPing> {
  const { log, update } = toPingRecord(project, result);

  await pingLogsTable().create(log);
  await projectsTable().update({ where: { _id: project._id }, data: { ...update } });

  return { project: { ...project, ...update }, status: update.status };
}
