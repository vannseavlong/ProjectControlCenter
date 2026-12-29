/**
 * True only for the error Google returns when a tab does not exist. lsdb passes it through
 * unchanged: HTTP 400, "Unable to parse range: portfolio!A:ZZ". The status alone is not enough,
 * because an expired login ("invalid_grant") is a 400 too.
 */
export function isTabMissing(error: unknown, tab: string): boolean {
  if (!(error instanceof Error)) return false;
  const { code, status } = error as Error & { code?: unknown; status?: unknown };
  if (Number(code) !== 400 && Number(status) !== 400) return false;
  const range = /^Unable to parse range: (.+)$/i.exec(error.message)?.[1]?.toLowerCase();
  return range !== undefined && (range.startsWith(`${tab}!`) || range.startsWith(`'${tab}'!`));
}
