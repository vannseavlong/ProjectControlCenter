import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { settingsTable } from "@pcc/db";

/** Settings keys owned by the widget token. The generic /api/settings route refuses to write these. */
export const WIDGET_TOKEN_HASH_KEY = "widget_token_hash";
export const WIDGET_TOKEN_CREATED_KEY = "widget_token_created_at";
export const WIDGET_TOKEN_KEY_PREFIX = "widget_token_";

const TOKEN_PREFIX = "pcc_w_";

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Only the SHA-256 hash is persisted; the raw token is returned to the caller exactly once. */
export async function createWidgetToken(): Promise<{ token: string; createdAt: string }> {
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const createdAt = new Date().toISOString();
  await settingsTable().upsert({
    where: { key: WIDGET_TOKEN_HASH_KEY },
    data: { key: WIDGET_TOKEN_HASH_KEY, value: hashToken(token), secret: true },
  });
  await settingsTable().upsert({
    where: { key: WIDGET_TOKEN_CREATED_KEY },
    data: { key: WIDGET_TOKEN_CREATED_KEY, value: createdAt, secret: false },
  });
  return { token, createdAt };
}

export async function revokeWidgetToken(): Promise<void> {
  await settingsTable().delete({ where: { key: WIDGET_TOKEN_HASH_KEY } });
  await settingsTable().delete({ where: { key: WIDGET_TOKEN_CREATED_KEY } });
}

export async function getWidgetTokenStatus(): Promise<{ configured: boolean; createdAt: string | null }> {
  const [hashRow, createdRow] = await Promise.all([
    settingsTable().findOne({ where: { key: WIDGET_TOKEN_HASH_KEY } }),
    settingsTable().findOne({ where: { key: WIDGET_TOKEN_CREATED_KEY } }),
  ]);
  return { configured: Boolean(hashRow?.value), createdAt: createdRow?.value ?? null };
}

/** Constant-time check of an `Authorization: Bearer …` header against the stored hash. Fails closed. */
export async function verifyWidgetRequest(request: Request): Promise<boolean> {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer (pcc_w_[A-Za-z0-9_-]{20,})$/.exec(header);
  if (!match) return false;

  const row = await settingsTable().findOne({ where: { key: WIDGET_TOKEN_HASH_KEY } });
  if (!row?.value) return false;

  const expected = Buffer.from(row.value, "hex");
  const actual = Buffer.from(hashToken(match[1]!), "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
