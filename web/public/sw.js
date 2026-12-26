// Keeps the app shell so the last scorecard opens with no network. Match data itself is saved by the page.
const CACHE = "krikbuzz-shell-v1";

async function cacheShell() {
  const cache = await caches.open(CACHE);
  const page = await fetch("/", { cache: "no-store" });
  const html = await page.clone().text();
  await cache.put("/", page);
  // File names are hashed at build time, so read them from the page and its stylesheet.
  const files = [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map(
    (m) => m[1],
  );
  for (const css of files.filter((f) => f.endsWith(".css"))) {
    const text = await (await fetch(css)).text();
    files.push(
      ...[...text.matchAll(/url\((\/assets\/[^)]+\.woff2)\)/g)].map(
        (m) => m[1],
      ),
    );
  }
  await Promise.all(
    [...new Set(files)].map((f) => cache.add(f).catch(() => {})),
  );
  // Drop files from earlier builds.
  const wanted = new Set(["/", ...files]);
  for (const request of await cache.keys())
    if (!wanted.has(new URL(request.url).pathname)) await cache.delete(request);
}

self.addEventListener("install", (event) =>
  event.waitUntil(cacheShell().then(() => self.skipWaiting())),
);
self.addEventListener("activate", (event) =>
  event.waitUntil(self.clients.claim()),
);

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (
    request.method !== "GET" ||
    url.origin !== location.origin ||
    url.pathname.startsWith("/api")
  )
    return;

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          // A new build has new file names: refresh the saved shell in the background.
          if (response.ok) event.waitUntil(cacheShell().catch(() => {}));
          return response;
        } catch {
          return (await caches.match("/")) ?? Response.error();
        }
      })(),
    );
    return;
  }
  event.respondWith(caches.match(request).then((hit) => hit ?? fetch(request)));
});

self.addEventListener("push", (event) => {
  const { title, body, matchId } = event.data.json();
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "/icon-192.png",
      tag: `wicket-${matchId}`,
      renotify: true,
      data: { matchId },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { matchId } = event.notification.data;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window" });
      // The most recently used page. It is told which match to show: its url here is only where it first opened.
      const [page] = windows;
      if (!page)
        return self.clients.openWindow(
          `/?match=${encodeURIComponent(matchId)}`,
        );
      page.postMessage({ type: "open-match", matchId });
      return page.focus();
    })(),
  );
});
