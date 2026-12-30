import { createSheetAdapter, type SheetAdapter } from "longcelot-sheet-db";
import projectsSchema from "../schemas/admin/projects";
import agentsSchema from "../schemas/admin/agents";
import pingLogsSchema from "../schemas/admin/ping_logs";
import commandQueueSchema from "../schemas/admin/command_queue";
import settingsSchema from "../schemas/admin/settings";
import portfolioSchema from "../schemas/admin/portfolio";
import devicesSchema from "../schemas/admin/devices";
import runSignalsSchema from "../schemas/admin/run_signals";

let adapter: SheetAdapter | undefined;

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value;
}

function buildAdapter(): SheetAdapter {
  const instance = createSheetAdapter({
    adminSheetId: requireEnv("ADMIN_SHEET_ID"),
    credentials: {
      clientId: requireEnv("GOOGLE_CLIENT_ID"),
      clientSecret: requireEnv("GOOGLE_CLIENT_SECRET"),
      redirectUri: requireEnv("GOOGLE_REDIRECT_URI"),
    },
    // Single-actor tool (plan §5) — a static refresh token is enough, no need for the pluggable
    // `tokenStore` (get/set per actorId) the adapter also supports. `googleapis`'s OAuth2 client
    // auto-refreshes the access token from just `refresh_token` on first use (see SheetClient's
    // `auth.setCredentials`), so nothing else needs to be stored.
    tokens: { refresh_token: requireEnv("ADMIN_OAUTH_REFRESH_TOKEN") },
  });

  instance.registerSchemas([
    projectsSchema,
    agentsSchema,
    pingLogsSchema,
    commandQueueSchema,
    settingsSchema,
    portfolioSchema,
    devicesSchema,
    runSignalsSchema,
  ]);

  return instance;
}

/** Lazily-built process-wide adapter singleton. Never call `createSheetAdapter` outside this file. */
export function getAdapter(): SheetAdapter {
  if (!adapter) {
    adapter = buildAdapter();
  }
  return adapter;
}

/** The one spreadsheet this tool uses. */
export const getAdminSheetId = (): string => requireEnv("ADMIN_SHEET_ID");

/**
 * Forgets cached and in-flight reads of one tab. lsdb lets overlapping reads share one request, so
 * after a request that never answers, every later read of that tab would wait on it too.
 */
export function dropPendingReads(tableName: string): void {
  getAdapter().getClient().invalidateCache(requireEnv("ADMIN_SHEET_ID"), tableName);
}

/**
 * Reads several tabs with one request instead of one each, for the reads that follow within the cache's
 * 2 s. Never fails: a tab that can't be read makes its own read fail, with an error callers know.
 */
export async function prefetchTabs(tableNames: string[]): Promise<void> {
  await getAdminContext().prefetch(tableNames).catch(() => {});
}

/** Sheet-DB context bound to the single `admin` actor this portal uses. */
export function getAdminContext(): SheetAdapter {
  return getAdapter().withContext({
    userId: "admin",
    actor: "admin",
    actorSheetId: requireEnv("ADMIN_SHEET_ID"),
  });
}
