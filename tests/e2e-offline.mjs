// The installed app with no connection, on the real production build (vite build) against fake-supabase.mjs: after
// one visit, Today, Me and Past verdicts open offline from the service worker's copy; an answer made offline waits
// in the outbox and is counted once when the connection is back; the database is never cached. Also on the real
// build: a page opened at its own address never shows Today first, and its code is preloaded by the first script.
//
//   cd tests && node --test e2e-offline.mjs     (needs Postgres and Playwright; builds into a temporary folder)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import pg from 'pg';
import { startFakeSupabase, PACIFIC_ALREADY } from './fake-supabase.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = new URL('..', import.meta.url).pathname;
const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres';
const DB = 'verd_offline', PORT = 8192;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
let fake, out, server, browser, today;

// The build served the way vercel.json routes it: the app's addresses get index.html, /privacy and /terms their pages.
function serveDist(dir, port){
  const s = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/' || /^\/(@[A-Za-z0-9_]{1,30}|(me|settings|explore|welcome|archive|queue|debates|friends)(\/.*)?)$/.test(p)) p = '/index.html';
    if (p === '/privacy' || p === '/terms') p += '.html';
    const f = path.join(dir, p);
    if (!f.startsWith(dir) || !existsSync(f) || statSync(f).isDirectory()){ res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }); res.end(readFileSync(f));
  });
  return new Promise(r => s.listen(port, () => r(s)));
}

before(async () => {
  const root = new pg.Client({ connectionString: ADMIN_URL }); await root.connect();
  await root.query(`drop database if exists ${DB} with (force)`); await root.query(`create database ${DB}`); await root.end();
  const url = new URL(ADMIN_URL); url.pathname = '/' + DB;
  const setup = new pg.Pool({ connectionString: url.toString() });
  await setup.query(readFileSync(new URL('./supabase-stub.sql', import.meta.url), 'utf8'));
  await setup.query(readFileSync(new URL('../setup.sql', import.meta.url), 'utf8'));
  await setup.query(PACIFIC_ALREADY);
  today = (await setup.query('select verd_private.today()::text as d')).rows[0].d;
  await setup.end();
  fake = await startFakeSupabase({ databaseUrl: url.toString(), port: 54332 });
  out = mkdtempSync(path.join(tmpdir(), 'verd-dist-'));
  execFileSync(path.join(ROOT, 'node_modules/.bin/vite'), ['build', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, env: { ...process.env, VITE_SUPABASE_URL: fake.url, VITE_SUPABASE_KEY: fake.anonKey, VERCEL_ENV: '' }, stdio: 'inherit' });
  server = await serveDist(out, PORT);
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); await fake?.close(); if (out) rmSync(out, { recursive: true, force: true }); });

test('after one visit Verd opens with no connection, and an answer made offline is counted once', async () => {
  const site = 'http://localhost:' + PORT;
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const p = await ctx.newPage(), errors = [];
  p.on('pageerror', e => errors.push(e.message));
  await p.goto(site + '/');
  // The service worker takes over, with the page and the pages' code in its cache.
  await p.waitForFunction(async () => { const r = await navigator.serviceWorker.ready; return !!r.active && (await caches.keys()).includes('verd-shell'); }, null, { timeout: 15000 });
  await p.reload(); await p.waitForFunction(() => !!navigator.serviceWorker.controller);
  await p.waitForFunction(async () => { const c = await caches.open('verd-shell'); return (await c.keys()).some(k => /\/assets\/me-[\w-]+\.js$/.test(k.url)); }, null, { timeout: 15000 });
  const cached = await p.evaluate(async () => (await (await caches.open('verd-shell')).keys()).map(k => new URL(k.url).pathname));
  assert.ok(!cached.some(u => u.includes('/rest/') || u.includes('/auth/')), 'nothing from the database is cached');
  const question = await p.textContent('#qText');

  await ctx.setOffline(true);
  for (const [where, heading] of [['/', question], ['/me', 'Me'], ['/archive', 'Past verdicts'], ['/settings', 'Settings']]){
    await p.goto(site + where);
    const h = where === '/' ? '#qText' : '.page-head h1';
    await p.waitForSelector(h, { timeout: 8000 });
    assert.equal((await p.textContent(h)).trim(), heading, where + ' opens offline');
  }
  await p.goto(site + '/');
  await p.waitForSelector('#navItems .nav-item');
  await p.click('#answers .ans >> nth=0');
  await p.waitForFunction(() => document.querySelector('#qcard').dataset.state === 'waiting', null, { timeout: 8000 });
  assert.match(await p.textContent('#status'), /It counts as soon as you're back online\./);

  await ctx.setOffline(false);
  await p.evaluate(() => dispatchEvent(new Event('online')));
  await p.waitForFunction(() => !['waiting', 'sending', 'open'].includes(document.querySelector('#qcard').dataset.state), null, { timeout: 10000 });
  await p.waitForTimeout(500);
  const votes = (await fake.pool.query('select choice from public.votes where day = $1', [today])).rows;
  assert.deepEqual(votes.map(v => v.choice), [0], 'counted once');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('opened straight at /me or /archive, Today never shows first and the page\'s code is preloaded', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  // Before every frame is painted, note whether Today is on screen, until the page's own view is up.
  await ctx.addInitScript(() => {
    window.__today = [];
    const tick = () => {
      const t = document.getElementById('today');
      if (t) window.__today.push(getComputedStyle(t).display !== 'none' && !t.hidden);
      if (!document.querySelector('[data-view]:not(#today)[data-mounted]')) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const p = await ctx.newPage();
  for (const [where, name, heading] of [['/me', 'me', 'Me'], ['/archive', 'archive', 'Past verdicts']]){
    await p.goto('http://localhost:' + PORT + where);
    await p.waitForSelector('[data-view="' + name + '"][data-mounted] .page-head h1');
    assert.equal((await p.textContent('[data-view="' + name + '"] .page-head h1')).trim(), heading);
    const seen = await p.evaluate(() => window.__today);
    assert.ok(seen.length > 0 && !seen.includes(true), where + ': Today was never on screen');
    const pre = await p.evaluate(() => [...document.querySelectorAll('link[rel="modulepreload"]')].map(l => new URL(l.href).pathname));
    assert.ok(pre.some(u => new RegExp('^/assets/' + name + '-[\\w-]+\\.js$').test(u)), where + ': its code is preloaded (' + pre.join(', ') + ')');
  }
  await p.goto('http://localhost:' + PORT + '/');
  await p.waitForSelector('#navItems .nav-item');
  assert.equal(await p.evaluate(() => getComputedStyle(document.getElementById('today')).display), 'block', 'Today shows at /');
  await ctx.close();
});
