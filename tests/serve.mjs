// A tiny static server for the unbuilt site, the way Vercel serves the built one: files at the root, and the app's
// own addresses (/me, /settings, /archive, /queue, /debates, /friends and below) get index.html. /privacy and /terms
// get their pages. An old /verd/ prefix (GitHub Pages days) is still accepted and dropped.
// edit(path, body) may change a file on its way out (tests use it to ship a new version, or keys).
// The database settings in api.js are always blanked first, so no test can reach Verd's real database:
// a test that needs a database puts its address in with pointAt (the stand-in's, or the live one in live-smoke.mjs).
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const APP = /^\/(@[A-Za-z0-9_]{1,30}|(me|settings|explore|welcome|archive|queue|debates|friends|admin|f)(\/.*)?)$/;
const CONFIG_FILES = new Set(['/api.js', '/app.js']);

export const offline = js => js.replace(/supabaseUrl: "[^"]*"/, 'supabaseUrl: ""').replace(/supabaseKey: "[^"]*"/, 'supabaseKey: ""');
// Points the unbuilt api.js at a database (the stand-in, in the tests), the way a build's settings would.
export function pointAt(js, url, key){
  const out = js.replace('supabaseUrl: ENV.VITE_SUPABASE_URL || ""', 'supabaseUrl: ' + JSON.stringify(url))
    .replace('supabaseKey: ENV.VITE_SUPABASE_KEY || ""', 'supabaseKey: ' + JSON.stringify(key));
  if (!out.includes('supabaseUrl: ' + JSON.stringify(url))) throw new Error('api.js is not pointed at the stand-in database');
  return out;
}
// Where a request's file is: "/" and the app's addresses are index.html.
export function fileFor(urlPath){
  let p = decodeURIComponent(urlPath.split('?')[0].split('#')[0]);
  if (p === '/verd' || p.startsWith('/verd/')) p = p.slice('/verd'.length) || '/';
  // A real file wins over an app address (/debates/style.js is Debates' code, not the /debates/... page).
  if (/\.[a-z0-9]+$/i.test(p) && existsSync(path.join(ROOT, p))) return p;
  if (p === '/' || p === '' || APP.test(p.replace(/\/+$/, ''))) return '/index.html';
  if (p === '/privacy' || p === '/terms') return p + '.html';
  return p;
}
export function serveSite(port, edit = (p, body) => body){
  const s = http.createServer((req, res) => {
    const p = fileFor(req.url), file = path.join(ROOT, p);
    if (!file.startsWith(ROOT + path.sep) || /[\\/](tests|\.git|node_modules|supabase)[\\/]/.test(file) || !existsSync(file) || statSync(file).isDirectory()){ res.writeHead(404); return res.end(); }
    try { let raw = readFileSync(file); if (CONFIG_FILES.has(p)) raw = Buffer.from(offline(raw.toString()));
      const body = edit(p, raw); res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream' }); res.end(body); }
    catch { res.writeHead(404); res.end(); }
  });
  return new Promise(r => s.listen(port, () => r(s)));
}
