import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySessionToken } from "@/lib/auth/session";

/** `/api/cron/**` has its own `CRON_SECRET` bearer-token gate (see that route) — no browser session to check there. */
const PUBLIC_PREFIXES = [
  "/login",
  "/api/auth",
  "/api/cron",
  // PWA assets: must load without a session (the browser fetches the manifest and registers the
  // service worker before/without login). They contain no user data.
  "/manifest.webmanifest",
  "/sw.js",
  "/icons",
  "/offline",
];

/**
 * `/api/widget/**` (read-only summary) is gated by its own revocable bearer token inside the
 * route — widgets can't hold a browser session. Deliberately does NOT cover `/api/widget-admin`
 * (token create/revoke), which stays behind the session cookie. Token hashing needs node:crypto,
 * so the check lives in the route handler, not here on the Edge.
 *
 * `/api/portfolio-sync` works the same way with its own update-only key. Creating and revoking that
 * key (`/api/portfolio-key`) stays behind the session cookie.
 */
const BEARER_PREFIXES = ["/api/widget", "/api/portfolio-sync"];

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if ([...PUBLIC_PREFIXES, ...BEARER_PREFIXES].some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) {
    return NextResponse.next();
  }

  const token = request.cookies.get(SESSION_COOKIE)?.value;
  const session = token ? await verifySessionToken(token) : null;
  if (session) {
    return NextResponse.next();
  }

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const loginUrl = new URL("/login", request.url);
  loginUrl.searchParams.set("next", pathname);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
