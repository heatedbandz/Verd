// A tiny static server that serves the repo under /verd/, like GitHub Pages serves the site.
// edit(path, body) may change a file on its way out (tests use it to ship a new version, or keys).
// The database settings in app.js are always blanked first, so no test can reach Verd's real database:
// a test that needs a database puts the stand-in's address in. Only { live: true } keeps them (live-smoke.mjs).
import http from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

export const offline = js => js.replace(/supabaseUrl: "[^"]*"/, 'supabaseUrl: ""').replace(/supabaseKey: "[^"]*"/, 'supabaseKey: ""');
// Points the unbuilt app.js at a database (the stand-in, in the tests), the way a build's settings would.
export function pointAt(js, url, key){
  const out = js.replace('supabaseUrl: ENV.VITE_SUPABASE_URL || ""', 'supabaseUrl: ' + JSON.stringify(url))
    .replace('supabaseKey: ENV.VITE_SUPABASE_KEY || ""', 'supabaseKey: ' + JSON.stringify(key));
  if (!out.includes('supabaseUrl: ' + JSON.stringify(url))) throw new Error('app.js is not pointed at the stand-in database');
  return out;
}
export function serveSite(port, edit = (p, body) => body, { live = false } = {}){
  const s = http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (!p.startsWith('/verd/')) { res.writeHead(404); return res.end(); }
    p = p.slice('/verd'.length); if (p.endsWith('/')) p += 'index.html';
    const file = path.join(ROOT, p);
    if (!file.startsWith(ROOT + path.sep) || /[\\/](tests|\.git)[\\/]/.test(file)) { res.writeHead(404); return res.end(); }
    try { let raw = readFileSync(file); if (p === '/app.js' && !live) raw = Buffer.from(offline(raw.toString()));
      const body = edit(p, raw); res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream' }); res.end(body); }
    catch { res.writeHead(404); res.end(); }
  });
  return new Promise(r => s.listen(port, () => r(s)));
}
