"use strict";
// Change VERSION whenever any cached file changes. Deploy the full release together.
const VERSION = "v16-final-1";
const PREFIX = "hokuchiku-english:" + self.registration.scope + ":";
const CACHE = PREFIX + VERSION;
const FILES = ["index.html", "style.css", "app.js", "pwa.js", "data/questions.json", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png"];
const urlFor = file => new URL(file, self.registration.scope).href;

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    // Never overwrite a working release if a developer forgot to bump VERSION.
    if (await caches.has(CACHE)) throw new Error("Update sw.js VERSION before deploying changed files.");
    const cache = await caches.open(CACHE);
    try {
      await cache.addAll(FILES.map(file => new Request(urlFor(file), { cache: "reload" })));
    } catch (error) {
      await caches.delete(CACHE);
      throw error;
    }
    // An update waits here. Only the user's update action can skip waiting.
  })());
});
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    for (const file of FILES) if (!await cache.match(urlFor(file))) throw new Error("Incomplete offline cache");
    for (const key of await caches.keys()) if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
    for (const client of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) {
      if (client.url.startsWith(self.registration.scope)) client.postMessage({ type: "RELEASE_ACTIVE" });
    }
    // Do not claim a first-load page: its network assets may belong to an older release.
  })());
});
self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  const root = new URL(self.registration.scope);
  if (url.origin !== root.origin) return;
  const file = url.pathname === root.pathname ? "index.html" : FILES.find(file => new URL(urlFor(file)).pathname === url.pathname);
  if (!file) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // Cache-only for this release prevents old HTML from loading newer JS or JSON.
    return await cache.match(urlFor(file)) || new Response("オフライン用ファイルが見つかりません。オンラインで再度開いてください。", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  })());
});
self.addEventListener("message", event => {
  if (event.data?.type !== "APPLY_UPDATE") return;
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const appClients = clients.filter(client => client.url.startsWith(self.registration.scope));
    // A live older tab must not keep running old JS under the new worker.
    if (appClients.length !== 1 || appClients[0].id !== event.source?.id) {
      event.source?.postMessage({ type: "UPDATE_BLOCKED", text: "このアプリの他のタブやウィンドウを閉じてから更新してください。" });
      return;
    }
    await self.skipWaiting();
  })());
});
