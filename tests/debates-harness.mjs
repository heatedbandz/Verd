// A stand-alone page for the Debates route: tokens.css, a floating nav like the app shell's, and routes/debates.js
// mounted with a ctx whose backend talks to the stand-in Supabase (fake-supabase.mjs) on a real local Postgres with
// setup.sql and the seed debates loaded. The end-to-end tests, the screenshots and the Lighthouse runs use it, so the
// Debates screens can be checked on their own while the app shell changes around them.
//
//   node tests/debates-harness.mjs     starts it on http://localhost:5190/debates (Ctrl-C stops it)
// With bundle: true (Lighthouse, screenshots) the Debates code is served the way a build ships it: one minified file
// from Vite, gzipped. The page follows the phone's light or dark setting the way the app shell does (data-theme).
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { gzipSync } from 'node:zlib';
import { startFakeSupabase, PACIFIC_ALREADY } from './fake-supabase.mjs';
import { seedSql } from '../scripts/seed-debates.mjs';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const SERVED = /^\/(tokens\.css|debates-core\.js|core\.js|routes\/debates\.js|debates\/[a-z]+\.js)$/;

const page = (fake, key) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Debates · Verd</title>
<meta name="description" content="Debates on Verd: pick a side, make your case, change minds.">
<script>if (matchMedia("(prefers-color-scheme: light)").matches) document.documentElement.dataset.theme = "light";</script>
<link rel="stylesheet" href="/tokens.css">
<style>
html{background:var(--color-bg)}
body{margin:0;min-height:100vh;background:var(--gradient-page);background-attachment:fixed;color:var(--color-ink);font-family:var(--font-sans);-webkit-font-smoothing:antialiased}
.nav{position:fixed;left:50%;bottom:calc(var(--nav-gap) + var(--safe-b));transform:translateX(-50%);display:flex;gap:var(--space-1);height:var(--nav-h);padding:var(--space-2);border-radius:var(--radius-pill);background:var(--color-nav);border:1px solid var(--color-card-edge);box-shadow:var(--shadow-2);z-index:40}
.nav a{display:grid;place-items:center;min-width:56px;padding:0 var(--space-3);white-space:nowrap;border-radius:var(--radius-pill);color:var(--color-ink-muted);text-decoration:none;font-weight:var(--font-weight-bold);font-size:var(--font-size-sm)}
.nav a[aria-current]{background:var(--color-surface-2);color:var(--color-ink)}
</style></head>
<body><main id="root"></main>
<nav class="nav" aria-label="Main"><a href="/" data-route>Today</a><a href="/debates" data-route aria-current="page">Debates</a><a href="/debates?new=debate" data-route><span><span aria-hidden="true">+ </span>New</span></a><a href="/me" data-route>Me</a></nav>
<script type="module">
import route from "/routes/debates.js";
const BASE = ${JSON.stringify(fake)}, KEY = ${JSON.stringify(key)};
let token = localStorage.getItem("dbh_token");
async function ensureSession(){
  if (token) return;
  const r = await fetch(BASE + "/auth/v1/signup", { method: "POST", headers: { apikey: KEY, "Content-Type": "application/json" }, body: "{}" });
  token = (await r.json()).access_token; localStorage.setItem("dbh_token", token);
}
async function rpc(name, args = {}, needAuth){
  if (needAuth) await ensureSession();
  const r = await fetch(BASE + "/rest/v1/rpc/" + name, { method: "POST", headers: { apikey: KEY, "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) }, body: JSON.stringify(args) });
  const body = await r.json().catch(() => null);
  if (!r.ok){ const e = new Error((body && body.message) || "rpc " + r.status); e.status = r.status; throw e; }
  window.__rpcs = (window.__rpcs || 0) + 1;
  return body;
}
const root = document.getElementById("root");
const params = () => location.pathname.replace(/^\\/(debates|d)\\/?/, "").split("/").filter(Boolean);
const ctx = { backend: { rpc, ensureSession, signedIn: () => !!token }, navigate, flag: () => true, params: params() };
function navigate(p){ history.pushState({}, "", p); return show(); }
function show(){ window.scrollTo(0, 0); return route.update(root, { ...ctx, params: params() }); }
addEventListener("popstate", show);
document.addEventListener("click", e => { const a = e.target.closest && e.target.closest("a[data-route]"); if (!a || e.metaKey) return; e.preventDefault(); navigate(a.getAttribute("href")); });
window.__ready = Promise.resolve(route.mount(root, ctx)).then(() => true);
</script></body></html>`;

export async function startHarness({ port = 5190, fakePort = 54390, databaseUrl, bundle = false } = {}) {
  let built = null;
  if (bundle) {
    const { build } = await import('vite');
    const out = await build({ configFile: false, root: ROOT, logLevel: 'silent', build: { write: false, minify: true, emptyOutDir: false,
      lib: { entry: 'routes/debates.js', formats: ['es'], fileName: 'debates' } } });
    built = (Array.isArray(out) ? out[0] : out).output[0].code;
  }
  const ADMIN = databaseUrl || process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres';
  const DB = 'verd_debates_harness_' + port;
  const root = new pg.Client({ connectionString: ADMIN });
  await root.connect();
  await root.query(`drop database if exists ${DB} with (force)`);
  await root.query(`create database ${DB}`);
  await root.end();
  const url = new URL(ADMIN); url.pathname = '/' + DB;
  const admin = new pg.Pool({ connectionString: url.toString(), max: 4 });
  await admin.query(readFileSync(new URL('./supabase-stub.sql', import.meta.url), 'utf8'));
  await admin.query(readFileSync(new URL('../setup.sql', import.meta.url), 'utf8'));
  await admin.query(PACIFIC_ALREADY);
  await admin.query(`insert into public.app_config (key, value) values ('posting_paused', 0), ('auto_approve', 1) on conflict (key) do update set value = excluded.value`);
  await admin.query(seedSql());
  const fake = await startFakeSupabase({ databaseUrl: url.toString(), port: fakePort });
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(req.url.split('?')[0]);
    if (SERVED.test(p) && existsSync(path.join(ROOT, p))) {
      const body = built && p === '/routes/debates.js' ? Buffer.from(built) : readFileSync(path.join(ROOT, p));
      const gz = bundle && /gzip/.test(req.headers['accept-encoding'] || '');
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...(gz ? { 'Content-Encoding': 'gzip' } : {}) });
      return res.end(gz ? gzipSync(body) : body);
    }
    if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }
    const html = Buffer.from(page(fake.url, fake.anonKey)), gz = bundle && /gzip/.test(req.headers['accept-encoding'] || '');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...(gz ? { 'Content-Encoding': 'gzip' } : {}) });
    res.end(gz ? gzipSync(html) : html);
  });
  await new Promise(r => server.listen(port, r));
  // Accounts for tests: real ones (Google, 13+, with an @name) can write.
  async function account({ real = true, hours = 24 * 30, name, mod = false } = {}) {
    const id = randomUUID();
    await admin.query(`insert into auth.users (id, is_anonymous, email, created_at) values ($1, $2, $3, now() - make_interval(hours => $4))`, [id, !real, real ? id.slice(0, 8) + '@example.com' : null, hours]);
    if (real) {
      await admin.query(`select verd_private.ensure_profile($1)`, [id]);
      await admin.query(`update public.profiles set born = (extract(year from now())::int - 20) * 12, username = $2 where id = $1`, [id, name || 'p' + id.slice(0, 8).replace(/-/g, '')]);
    }
    if (mod) await admin.query(`insert into public.moderators (user_id) values ($1) on conflict do nothing`, [id]);
    return { id, token: JSON.parse(fake.sessionFor(id, !real)).at };
  }
  if (!(await admin.query('select 1 from public.moderators limit 1')).rows.length) await account({ mod: true, name: 'verd_mod' });
  return {
    url: `http://localhost:${port}`, fake, admin, account,
    close: async () => { server.close(); await fake.close(); await admin.end(); }
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const h = await startHarness({ bundle: process.argv.includes('--bundle') });
  console.log('Debates harness: ' + h.url + '/debates');
}
