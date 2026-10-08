const CACHE_VERSION = "virtue-v2-v1";
const STATIC_CACHE = `${CACHE_VERSION}-static`;
const PAGE_CACHE = `${CACHE_VERSION}-pages`;

// Assets that never change — cache forever
const PRECACHE_ASSETS = [
  "/offline.html",
  "/manifest.json",
  "/icons/icon-192x192.png",
  "/icons/icon-512x512.png",
];

// ── Install: pre-cache critical assets ──────────────────────────────────────
self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(STATIC_CACHE).then((cache) => cache.addAll(PRECACHE_ASSETS))
  );
});

// ── Activate: purge old caches ───────────────────────────────────────────────
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k.startsWith("virtue-v2-") && k !== STATIC_CACHE && k !== PAGE_CACHE)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

// ── Fetch: caching strategies ────────────────────────────────────────────────
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Never intercept: non-GET, Next.js internals, HMR, extensions, API routes
  if (
    request.method !== "GET" ||
    !url.protocol.startsWith("http") ||
    url.pathname.startsWith("/_next/") ||
    url.pathname.startsWith("/api/") ||
    url.pathname.includes("webpack-hmr") ||
    url.hostname !== self.location.hostname
  ) {
    return;
  }

  // Static assets (images, icons, fonts): cache-first
  if (
    url.pathname.startsWith("/icons/") ||
    url.pathname.startsWith("/images/") ||
    url.pathname.match(/\.(png|jpg|jpeg|svg|webp|woff2?|ttf|ico)$/)
  ) {
    event.respondWith(cacheFirst(request, STATIC_CACHE));
    return;
  }

  // Navigation requests (HTML pages): network-first, fall back to cache, then offline page
  if (request.mode === "navigate") {
    event.respondWith(networkFirstWithOfflineFallback(request));
    return;
  }

  // Everything else: stale-while-revalidate (JS/CSS chunks served by Next.js build hash)
  event.respondWith(staleWhileRevalidate(request, PAGE_CACHE));
});

async function cacheFirst(request, cacheName) {
  const cached = await caches.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(cacheName);
      cache.put(request, response.clone());
    }
    return response;
  } catch {
    return new Response("Offline", { status: 503 });
  }
}

async function networkFirstWithOfflineFallback(request) {
  try {
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(PAGE_CACHE);
      cache.put(request, response.clone());
    }
    return response;
  } catch {
    const cached = await caches.match(request);
    if (cached) return cached;
    return caches.match("/offline.html");
  }
}

async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  const networkFetch = fetch(request).then((response) => {
    if (response.ok) cache.put(request, response.clone());
    return response;
  }).catch(() => null);
  return cached || (await networkFetch) || new Response("Offline", { status: 503 });
}

// ── Push Notifications ───────────────────────────────────────────────────────
self.addEventListener("push", (event) => {
  if (!event.data) return;
  try {
    const payload = event.data.json();
    const options = {
      body: payload.body,
      icon: payload.icon || "/icons/icon-192x192.png",
      badge: payload.badge || "/icons/icon-192x192.png",
      image: payload.image || null,
      data: {
        url: payload.url || "/parent/dashboard",
        deliveryId: payload.deliveryId,
      },
      actions: payload.actions || [],
      tag: payload.tag || "default",
      renotify: true,
    };
    event.waitUntil(
      Promise.all([
        self.registration.showNotification(payload.title, options),
        updateBadgeCount(payload.unreadCount),
        logDeliveryReceipt(payload.deliveryId, "DELIVERED"),
      ])
    );
  } catch (err) {
    console.error("[SW] Push parse error:", err);
  }
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data?.url || "/parent/dashboard";
  const deliveryId = event.notification.data?.deliveryId;
  event.waitUntil(
    Promise.all([
      logDeliveryReceipt(deliveryId, "CLICKED"),
      clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
        for (const w of windows) {
          if (w.url === url && "focus" in w) return w.focus();
        }
        return clients.openWindow(url);
      }),
    ])
  );
});

self.addEventListener("notificationclose", (event) => {
  const deliveryId = event.notification.data?.deliveryId;
  if (deliveryId) event.waitUntil(logDeliveryReceipt(deliveryId, "DISMISSED"));
});

async function logDeliveryReceipt(deliveryId, status) {
  if (!deliveryId) return;
  try {
    await fetch("/api/notifications/analytics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deliveryId, status }),
    });
  } catch {}
}

async function updateBadgeCount(count) {
  if ("setAppBadge" in navigator) {
    count > 0 ? await navigator.setAppBadge(count) : await navigator.clearAppBadge();
  }
}
