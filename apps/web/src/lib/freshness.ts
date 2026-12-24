import type { ProjectStatus } from "@pcc/types";
import { formatRelativeTime } from "./format";

/** A stored status older than this is no longer evidence of the current state. The one place to change it. */
export const STALE_AFTER_HOURS = 12;
export const STALE_AFTER_MS = STALE_AFTER_HOURS * 60 * 60 * 1000;

/** Empty sheet cells reach us as `null`, whatever the row type says. */
type StoredTime = string | number | null | undefined;

/**
 * Whether something checked at `checkedAt` still describes the present. Missing and unreadable
 * times are never fresh. The check is symmetric so a slightly slow browser clock doesn't reject a
 * check made seconds ago, while a wildly wrong future time is still refused.
 */
export function isFresh(checkedAt: StoredTime, now: number): boolean {
  if (!checkedAt) return false;
  const age = Math.abs(now - new Date(checkedAt).getTime());
  return age <= STALE_AFTER_MS; // NaN (unreadable time) compares false
}

/** The status we can stand behind right now: the stored one while fresh, otherwise "unknown". */
export function currentStatus(
  status: ProjectStatus | null | undefined,
  checkedAt: StoredTime,
  now: number,
): ProjectStatus {
  return status && isFresh(checkedAt, now) ? status : "unknown";
}

/** Words for a stored status: "up" while fresh, "last seen up 2d ago" once stale, "never checked" without a check. */
export function statusLabel(
  status: ProjectStatus | null | undefined,
  checkedAt: string | null | undefined,
  now: number,
): string {
  if (!checkedAt) return "never checked";
  if (Number.isNaN(new Date(checkedAt).getTime())) return "check time unreadable";
  if (isFresh(checkedAt, now)) return status ?? "unknown";
  const age = formatRelativeTime(checkedAt, now);
  return !status || status === "unknown" ? `last checked ${age}` : `last seen ${status} ${age}`;
}
