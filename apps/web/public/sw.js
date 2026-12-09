/* Project Control Center service worker — hand-written on purpose (no next-pwa/Serwist).
 *
 * Strategy:
 *  - Precache the /offline shell + icons.
 *  - Navigations: network-first; successful non-redirected HTML is cached so an offline reopen
 *    still gets the (data-free) app shell; otherwise fall back to /offline.
 *  - /_next/static/*: cache-first (content-hashed, immutable).
 *  - /api/* is NEVER handled here: authenticated JSON must not live in shared Cache Storage
 *    (it would survive logout). "Last dashboard data" is persisted client-side instead
 *    (see Providers.tsx) and wiped on sign-out.
 */
const VERSION = "v1";
const SHELL_CACHE = `pcc-shell-${VERSION}`;
const PAGE_CACHE = `pcc-pages-${VERSION}`;
const STATIC_CACHE = `pcc-static-${VERSION}`;
const KEEP = [SHELL_CACHE, PAGE_CACHE, STATIC_CACHE];
const PRECACHE = ["/offline", "/icons/icon-192.png", "/icons/icon-512.png", "/manifest.webmanifest"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !KEEP.includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  // Sent on sign-out so cached pages don't outlive the session.
  if (event.data === "CLEAR_PAGES") event.waitUntil(caches.delete(PAGE_CACHE));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirstPage(request));
    return;
  }
  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(cacheFirst(request));
  }
});

async function networkFirstPage(request) {
  try {
    const response = await fetch(request);
    // Only cache real pages — never the redirect to /login, and not the login page itself.
    const path = new URL(request.url).pathname;
    if (response.ok && !response.redirected && path !== "/login") {
      const cache = await caches.open(PAGE_CACHE);
      cache.put(request, response.clone());
    }
    return response;
  } catch {
    const cached = await caches.match(request, { cacheName: PAGE_CACHE });
    if (cached) return cached;
    const shell = await caches.match("/offline", { cacheName: SHELL_CACHE });
    return shell || new Response("Offline", { status: 503, headers: { "Content-Type": "text/plain" } });
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(STATIC_CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone());
  return response;
}
