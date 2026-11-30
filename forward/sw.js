// Verd moved to a new address (see hop.js), so this old one no longer keeps a copy of the app on phones.
// A phone that kept the old copy gets this file the next time it opens Verd here: it deletes that copy, takes
// itself off, and reloads any Verd page that's open, which then goes on to the new address with what the phone
// saved. The reload adds ?moved= so it isn't answered from the browser's cache of the old page; hop.js drops it.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil((async () => {
  for (const k of await caches.keys()) await caches.delete(k);
  await self.registration.unregister();
  for (const c of await self.clients.matchAll({ type: "window" })){
    const u = new URL(c.url);
    u.searchParams.set("moved", String(Date.now()));
    await c.navigate(u.href).catch(() => {});
  }
})()));
