import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { settingsTable } from "@pcc/db";

export interface AccessTokenStatus {
  configured: boolean;
  createdAt: string | null;
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * One revocable bearer token for a caller that cannot hold a browser session. Each kind has its own
 * prefix and its own rows in `settings`, so one kind is never accepted in place of another.
 *
 * @param tokenPrefix start of the raw token, letters, digits and underscores only
 * @param settingsPrefix start of the two `settings` keys. The generic settings route must refuse it.
 */
export function defineAccessToken(tokenPrefix: string, settingsPrefix: string) {
  const hashKey = `${settingsPrefix}hash`;
  const createdKey = `${settingsPrefix}created_at`;
  const pattern = new RegExp(`^(?:Bearer )?(${tokenPrefix}[A-Za-z0-9_-]{20,100})$`);

  return {
    /** Creates or replaces the token. Only its hash is stored; the raw token is returned once. */
    async create(): Promise<{ token: string; createdAt: string }> {
      const token = `${tokenPrefix}${randomBytes(32).toString("base64url")}`;
      const createdAt = new Date().toISOString();
      await settingsTable().upsert({
        where: { key: hashKey },
        data: { key: hashKey, value: hashToken(token), secret: true },
      });
      await settingsTable().upsert({
        where: { key: createdKey },
        data: { key: createdKey, value: createdAt, secret: false },
      });
      return { token, createdAt };
    },

    async revoke(): Promise<void> {
      await settingsTable().delete({ where: { key: hashKey } });
      await settingsTable().delete({ where: { key: createdKey } });
    },

    async status(): Promise<AccessTokenStatus> {
      const [hashRow, createdRow] = await Promise.all([
        settingsTable().findOne({ where: { key: hashKey } }),
        settingsTable().findOne({ where: { key: createdKey } }),
      ]);
      return { configured: Boolean(hashRow?.value), createdAt: createdRow?.value ?? null };
    },

    /** Constant-time check of the `Authorization` header against the stored hash. Fails closed. The
     * word `Bearer` may be missing: some tools that store a header send only the pasted value. */
    async verify(request: Request): Promise<boolean> {
      const match = pattern.exec(request.headers.get("authorization") ?? "");
      if (!match) return false;

      const row = await settingsTable().findOne({ where: { key: hashKey } });
      if (!row?.value) return false;

      const expected = Buffer.from(row.value, "hex");
      const actual = Buffer.from(hashToken(match[1]!), "hex");
      return expected.length === actual.length && timingSafeEqual(expected, actual);
    },
  };
}
