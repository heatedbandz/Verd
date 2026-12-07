// Verd's service worker: the app opens with no connection, and keeps itself up to date.
// The page and every file it names on this site live in one cache. Opening Verd is served from that cache
// straight away; then the newest page is fetched in the background and, if it or its code changed, the page and
// everything it names are downloaded and swapped in together, so the next launch is the new version.
// A built copy names its code by content (assets/app-1a2b3c.js), so its page changes whenever the code does;
// an unbuilt copy (a local server, the tests) keeps plain names, so its code is compared too.
// Nothing here needs a version number bumped by hand.
// Requests to other sites (the database) are never touched, so counts and results always come fresh from the
// network: an answer made offline waits in the app's outbox (outbox.js, in IndexedDB) and goes once it's back.
// Every address of the app (/, /me, /settings, /archive, /queue, /debates, /friends and below) opens from the one
// cached page, and the pages' own code is downloaded with it, so Me or Past verdicts open with no signal too.
// /privacy and /terms come from the network, and from the copy kept last time when there's none.
const CACHE = "verd-shell", LEGAL_CACHE = "verd-legal";
const SCOPE = new URL("./", location).pathname;
const APP = /^(?:|index\.html|@[A-Za-z0-9_]{1,30}|(?:me|settings|explore|welcome|archive|queue|debates|friends|admin|f)(?:\/.*)?)$/;
const LEGAL = /^(?:privacy|terms|privacy\.html|terms\.html|legal\.css)$/;
// Code only worth having with a connection (error reports, live counts, analytics, the robot check): kept when used.
const ONLINE_ONLY = /^(?:sentry-lite|live-lite|analytics|captcha)-/;
const ICONS = ["manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png"];
const local = u => new URL(u, location.origin + SCOPE).pathname;
// A file whose name changes with its content never has to be checked again.
const fixed = p => p.startsWith(SCOPE + "assets/");

// The files a page names on this site: its scripts, preloads, styles and the manifest.
function named(html){
  const out = new Set();
  for (const m of html.matchAll(/<(?:script|link)\b[^>]*?\s(?:src|href)="([^"]+)"/g)){
    const u = new URL(m[1], location.origin + SCOPE);
    if (u.origin === location.origin && /\.(m?js|css|webmanifest)$/.test(u.pathname)) out.add(u.pathname);
  }
  return [...out];
}
// The pages' own code, which the app's code loads when a page is opened: named inside the built code.
function chunks(js){
  const out = new Set();
  for (const m of js.matchAll(/["'](?:assets\/|\.\/)([\w-]+-[\w-]{8}\.js)["']/g))
    if (!ONLINE_ONLY.test(m[1])) out.add(SCOPE + "assets/" + m[1]);
  return [...out];
}
async function fetchOk(u){ const r = await fetch(u, { cache: "no-cache" }); if (!r.ok) throw new Error(u + " " + r.status); return r; }

// Downloads the page and everything it names first, and only then puts them in the cache, so it never holds half
// of one version. Files the old page needed and the new one doesn't are dropped.
async function install(page){
  page = page || await fetchOk(SCOPE);
  const html = await page.clone().text();
  let urls = [...new Set([...named(html), ...ICONS.map(local)])];
  let got = await Promise.all(urls.map(fetchOk));
  const more = [];
  for (let i = 0; i < urls.length; i++) if (fixed(urls[i]) && urls[i].endsWith(".js")) more.push(...chunks(await got[i].clone().text()));
  const extra = [...new Set(more)].filter(u => !urls.includes(u));
  got = got.concat(await Promise.all(extra.map(fetchOk))); urls = urls.concat(extra);
  const c = await caches.open(CACHE), keep = new Set([SCOPE, ...urls]);
  await Promise.all(got.map((r, i) => c.put(urls[i], r)));
  await c.put(SCOPE, page);
  for (const k of await c.keys()) if (!keep.has(new URL(k.url).pathname)) await c.delete(k);
}

self.addEventListener("install", e => e.waitUntil(install().then(() => self.skipWaiting())));
self.addEventListener("activate", e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== LEGAL_CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())
));

// After a launch: has the page or its code changed since it was cached? Then fetch the whole new version.
async function refresh(){
  try{
    const c = await caches.open(CACHE), page = await fetchOk(SCOPE), html = await page.clone().text(), had = await c.match(SCOPE);
    let changed = !had || await had.text() !== html;
    for (const p of changed ? [] : named(html).filter(p => !fixed(p))){
      const [now, old] = await Promise.all([fetch(p, { cache: "no-cache" }), c.match(p)]);
      if (now.ok && (!old || await now.text() !== await old.text())){ changed = true; break; }
    }
    if (changed) await install(page);
  }catch(e){ /* offline: try again next launch */ }
}

self.addEventListener("fetch", e => {
  const r = e.request, url = new URL(r.url);
  if (r.method !== "GET" || url.origin !== location.origin) return;
  const rel = url.pathname.startsWith(SCOPE) ? url.pathname.slice(SCOPE.length).replace(/\/+$/, "") : null;
  if (rel !== null && LEGAL.test(rel)){
    e.respondWith(fetch(r).then(res => { if (res.ok){ const copy = res.clone(); caches.open(LEGAL_CACHE).then(c => c.put(url.pathname, copy)); } return res; })
      .catch(() => caches.open(LEGAL_CACHE).then(c => c.match(url.pathname)).then(hit => hit || Response.error())));
    return;
  }
  if (r.mode === "navigate"){
    // Only the app itself. Other pages on the site (share pages, the README) go to the network as usual.
    if (rel === null || !APP.test(rel)) return;
    e.respondWith(caches.match(SCOPE, { ignoreSearch: true, ignoreVary: true }).then(hit => hit || fetch(r)));
    e.waitUntil(refresh());
    return;
  }
  if (url.pathname.startsWith(SCOPE + "api/")) return;   // preview images and share pages always come fresh
  // Code loaded later (live counts, error reports) is kept once fetched, so it works offline next time.
  e.respondWith(caches.match(r, { ignoreVary: true }).then(hit => hit || fetch(r).then(res => {
    if (res.ok && fixed(url.pathname)){ const copy = res.clone(); caches.open(CACHE).then(c => c.put(r, copy)); }
    return res;
  })));
});
