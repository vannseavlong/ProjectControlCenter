import { createHash, timingSafeEqual } from "node:crypto";
import type { NextResponse } from "next/server";
import { apiError } from "./api-response";

// Hashing first gives timingSafeEqual the equal lengths it needs without leaking the secret's length.
const digest = (value: string) => createHash("sha256").update(value).digest();

/**
 * Bearer-token gate for `/api/cron/**`, which `proxy.ts` leaves out of the session check. Returns
 * the response to send when the caller is refused, or `null` when the request may go on. A missing
 * `CRON_SECRET` only opens the route under `next dev`; anywhere else it is a broken deployment.
 */
export function rejectUnauthorizedCron(request: Request): NextResponse | null {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return process.env.NODE_ENV === "development"
      ? null
      : apiError(500, "CRON_SECRET is not set on the server, so cron requests are refused");
  }
  const authHeader = request.headers.get("authorization") ?? "";
  return timingSafeEqual(digest(authHeader), digest(`Bearer ${secret}`)) ? null : apiError(401, "Unauthorized");
}
