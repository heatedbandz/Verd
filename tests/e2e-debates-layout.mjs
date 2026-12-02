// The Debates pages inside the real app (its nav, columns and rail), built the way Vercel builds it, at every width
// from a phone to a big screen. Guards the bug Heaton hit on a laptop: the side panel (rank card and Today's debates)
// sat on top of the feed, because the page split into two columns by the window's width while the app had given it
// one 560 px column. Checks, at each width:
//   - nothing scrolls sideways
//   - the side panel is either below the feed or wholly to its right, never on top of it, and the feed keeps room
//   - the filter chips stay inside the feed's column
//   - a debate shows both sides' arguments side by side once there's room, and one side with a switch on phones
//
//   cd tests && node --test e2e-debates-layout.mjs     (needs Postgres, Playwright and the app's own npm install)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, existsSync, statSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, extname } from 'node:path';
import { tmpdir } from 'node:os';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import pg from 'pg';
import { startFakeSupabase, PACIFIC_ALREADY } from './fake-supabase.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = new URL('..', import.meta.url).pathname;
const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres';
const DB = 'verd_debates_layout', PORT = 8193;
// Phone, tablet, Heaton's laptop, the edge of the wide layout (1080), and big screens.
const WIDTHS = [375, 768, 1011, 1079, 1080, 1280, 1440, 1920];
let fake, server, browser, BUILD, site, session, debateId;

before(async () => {
  const root = new pg.Client({ connectionString: ADMIN_URL }); await root.connect();
  await root.query(`drop database if exists ${DB} with (force)`); await root.query(`create database ${DB}`); await root.end();
  const url = new URL(ADMIN_URL); url.pathname = '/' + DB;
  const setup = new pg.Pool({ connectionString: url.toString() });
  await setup.query(readFileSync(new URL('./supabase-stub.sql', import.meta.url), 'utf8'));
  await setup.query(readFileSync(new URL('../setup.sql', import.meta.url), 'utf8'));
  await setup.query(PACIFIC_ALREADY);
  await setup.query(execSync('node scripts/seed-debates.mjs --sql', { cwd: ROOT }).toString());
  // Arguments on both sides of the first debate, from two other people.
  debateId = (await setup.query("select id from public.debates where seed_key = 's01-school-start'")).rows[0].id;
  for (const [side, body] of [[0, 'Teens are wired to sleep later, and an 8 a.m. start fights that.'], [1, 'A later start pushes practice and jobs into the evening.']]) {
    const uid = (await setup.query('insert into auth.users (id, is_anonymous) values (gen_random_uuid(), false) returning id')).rows[0].id;
    await setup.query('insert into public.arguments (debate_id, user_id, side, body) values ($1, $2, $3, $4)', [debateId, uid, side, body]);
  }
  const me = (await setup.query('insert into auth.users (id, is_anonymous) values (gen_random_uuid(), false) returning id')).rows[0].id;
  await setup.end();
  fake = await startFakeSupabase({ databaseUrl: url.toString(), port: 54393 });
  session = fake.sessionFor(me, false);
  BUILD = mkdtempSync(join(tmpdir(), 'verd-debates-layout-'));
  execSync(`npx vite build --outDir ${BUILD} --emptyOutDir`, { cwd: ROOT, stdio: 'ignore', env: { ...process.env, VITE_SUPABASE_URL: fake.url, VITE_SUPABASE_KEY: fake.anonKey } });
  const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
  server = createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html';
    let f = join(BUILD, p); if (!f.startsWith(BUILD) || !existsSync(f) || statSync(f).isDirectory()) f = join(BUILD, 'index.html');
    res.writeHead(200, { 'Content-Type': TYPES[extname(f)] || 'application/octet-stream' }); res.end(readFileSync(f));
  });
  await new Promise(r => server.listen(PORT, r));
  site = 'http://localhost:' + PORT;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); await fake?.close(); if (BUILD) rmSync(BUILD, { recursive: true, force: true }); });

// A signed-in person (so the rank card shows), tour seen, at a width.
async function open(path, width){
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
  await ctx.addInitScript(s => { localStorage.setItem('es_sb', s); localStorage.setItem('es_toured', 'true'); localStorage.setItem('es_born', JSON.stringify('1996-05')); }, session);
  const p = await ctx.newPage(), errors = [];
  p.on('pageerror', e => errors.push(e.message));
  await p.goto(site + path);
  return { p, ctx, errors };
}

test('the Arena: the side panel never sits on the feed, at any width', async () => {
  for (const w of WIDTHS) {
    const { p, ctx, errors } = await open('/debates', w);
    await p.waitForSelector('.db-list .db-card', { timeout: 15000 });
    await p.waitForSelector('.db-aside .db-card', { timeout: 15000 });
    const m = await p.evaluate(() => {
      const r = s => document.querySelector(s).getBoundingClientRect();
      const feed = document.querySelector('.db-grid').firstElementChild.getBoundingClientRect(), aside = r('.db-aside'), chips = r('.db-chips');
      return { sideways: document.documentElement.scrollWidth - innerWidth, feedW: feed.width, feedL: feed.left, feedR: feed.right, feedB: feed.bottom,
        asideL: aside.left, asideT: aside.top, chipsL: chips.left, chipsR: chips.right };
    });
    const at = `at ${w}px`;
    assert.ok(m.sideways <= 0, `nothing scrolls sideways ${at} (${m.sideways}px)`);
    const below = m.asideT >= m.feedB - 1, beside = m.asideL >= m.feedR - 1;
    assert.ok(below || beside, `the side panel is below the feed or to its right ${at}: ${JSON.stringify(m)}`);
    assert.ok(m.feedW >= 300, `the feed keeps room ${at} (${Math.round(m.feedW)}px)`);
    if (beside) assert.ok(m.chipsR <= m.asideL, `the filter chips stay out from under the side panel ${at}`);
    if (w >= 1280) assert.ok(beside, `big screens show the side panel beside the feed ${at}`);
    assert.deepEqual(errors, [], `no page errors ${at}`);
    await ctx.close();
  }
});

test('a debate: both sides side by side once there is room, one side and a switch on phones', async () => {
  for (const w of WIDTHS) {
    const { p, ctx, errors } = await open('/debates/' + debateId, w);
    await p.waitForSelector('.db-cols .db-col', { timeout: 15000 });
    const seen = await p.$$eval('.db-col', cs => cs.map(c => c.getBoundingClientRect().width > 0));
    const switchShown = await p.$eval('.db-sideswitch', s => s.getBoundingClientRect().height > 0);
    const sideways = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    const at = `at ${w}px`;
    assert.ok(sideways <= 0, `nothing scrolls sideways ${at}`);
    if (w >= 768) { assert.deepEqual(seen, [true, true], `both sides' arguments show ${at}`); assert.equal(switchShown, false, `no side switch needed ${at}`); }
    else { assert.deepEqual(seen, [true, false], `one side at a time ${at}`); assert.equal(switchShown, true, `the side switch shows ${at}`); }
    assert.deepEqual(errors, [], `no page errors ${at}`);
    await ctx.close();
  }
});
