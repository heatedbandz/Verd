// Screenshots of how Verd looks and moves, for comparing two versions side by side (a pull request's before and after).
// It runs the real setup.sql on a local Postgres behind fake-supabase.mjs, opens the app at two iPhone sizes in light
// and dark, and saves: today's question, the reveal (just after the verdict lands), a post in the feed, Me, and a
// badge unlocking (the message as it comes in, then Me with the new badge).
//
//   node tests/look.mjs <folder>          (needs Postgres and Playwright; ~1 minute)
import { readFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import pg from 'pg';
import { startFakeSupabase, PACIFIC_ALREADY } from './fake-supabase.mjs';
import { serveSite, pointAt } from './serve.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const OUT = process.argv[2]; if (!OUT) { console.error('usage: node tests/look.mjs <folder>'); process.exit(2); }
mkdirSync(OUT, { recursive: true });
const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres', DB = 'verd_look', PORT = 8097;
const SIZES = [[390, 844], [430, 932]], SCHEMES = ['light', 'dark'];

const root = new pg.Client({ connectionString: ADMIN_URL }); await root.connect();
await root.query(`drop database if exists ${DB} with (force)`); await root.query(`create database ${DB}`); await root.end();
const url = new URL(ADMIN_URL); url.pathname = '/' + DB;
const pool = new pg.Pool({ connectionString: url.toString() });
await pool.query(readFileSync(new URL('./supabase-stub.sql', import.meta.url), 'utf8'));
await pool.query(readFileSync(new URL('../setup.sql', import.meta.url), 'utf8'));
await pool.query(PACIFIC_ALREADY);
const today = (await pool.query('select verd_private.today()::text as d')).rows[0].d;
const fake = await startFakeSupabase({ databaseUrl: url.toString(), port: 54397 });
const site = await serveSite(PORT);
const browser = await chromium.launch();

// 12 people already answered today, and two people's posts are up.
const user = async () => (await pool.query('insert into auth.users (id) values (gen_random_uuid()) returning id')).rows[0].id, seeded = [];
for (const [choice, k] of [8, 4].entries()) for (let i = 0; i < k; i++){
  const id = await user(); seeded.push(id);
  await pool.query('insert into public.votes (day, user_id, choice, country) values ($1, $2, $3, $4)', [today, id, choice, 'US']);
}
const author = await user();
for (const [body, color] of [['Is it rude to recline your seat on a plane?', 4], ['Pineapple on pizza: yes or no?', 0]]) {
  const id = (await pool.query(`insert into public.posts (user_id, body, scope, status, country, color, reviewed_at) values ($1, $2, 'world', 'approved', 'US', $3, now()) returning id`, [author, body, color])).rows[0].id;
  for (const v of [1, 1, -1]) await pool.query('insert into public.post_votes (post_id, user_id, v) values ($1, $2, $3)', [id, await user(), v]);
}

// The 9 days before today, answered on this phone (so the next answer is the 10th: the Answers badge goes up to Silver).
const past = Array.from({ length: 9 }, (_, i) => new Date(Date.parse(today + 'T00:00:00Z') - (i + 1) * 864e5).toISOString().slice(0, 10));
async function phone([width, height], scheme, extra = {}) {
  await pool.query('delete from public.votes where day = $1 and not (user_id = any($2))', [today, seeded]);   // every phone sees the same 12
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: scheme,
    serviceWorkers: 'block', locale: 'en-US', timezoneId: 'America/Los_Angeles' });
  await ctx.route('**/app.js', async route => { const r = await route.fetch(); await route.fulfill({ response: r, body: pointAt(await r.text(), fake.url, fake.anonKey) }); });
  const la = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
  const items = { es_born: '"2009-04"', es_country: '"US"', es_stats: '"yes"', es_nudgeOff: '99999', es_intro: JSON.stringify(JSON.stringify(la)), ...extra };
  await ctx.addInitScript(items => { if (!sessionStorage.getItem('seeded')) { for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v); sessionStorage.setItem('seeded', '1'); } }, items);
  const p = await ctx.newPage();
  p.on('pageerror', e => console.error('page error:', e.message));
  await p.goto(`http://localhost:${PORT}/verd/`); await p.waitForSelector('.slide[data-id=daily] .ans'); await p.waitForTimeout(1200);
  return { p, ctx };
}
const shot = (p, name) => p.screenshot({ path: `${OUT}/${name}.png` });

for (const size of SIZES) for (const scheme of SCHEMES) {
  const tag = `${size[0]}-${scheme}`;
  // Today's question, the reveal, a post, Me
  let { p, ctx } = await phone(size, scheme);
  await shot(p, `${tag}-1-question`);
  await p.click('.slide[data-id=daily] .ans');
  await (await p.waitForSelector('[data-guess=most]')).click();
  await p.waitForTimeout(1500); await shot(p, `${tag}-2-reveal`);
  await p.evaluate(() => { const f = document.getElementById('feed'), s = f.querySelector('.slide[data-id^="p"]'); f.scrollTop = s.offsetTop; });
  await p.waitForTimeout(900); await shot(p, `${tag}-3-feed`);
  await p.click('#navMe'); await p.waitForTimeout(900); await shot(p, `${tag}-4-profile`);
  await ctx.close();
  // A badge going up: the 10th answer
  const myVotes = Object.fromEntries(past.map(d => [d, { choice: 0, country: 'US', q: 'An earlier question' }]));
  ({ p, ctx } = await phone(size, scheme, { es_myVotes: JSON.stringify(myVotes), es_badgeLv: JSON.stringify({ answers: 1 }) }));
  await p.click('.slide[data-id=daily] .ans');
  await (await p.waitForSelector('[data-guess=most]')).click();
  await p.waitForFunction(() => /badge/.test(document.getElementById('toast').textContent) && !document.getElementById('toast').hidden, null, { timeout: 8000 });
  await p.waitForTimeout(520); await shot(p, `${tag}-5-badge`);
  await p.click('#navMe'); await p.waitForTimeout(400); await p.evaluate(() => document.getElementById('badges').scrollIntoView({ block: 'center' }));
  await p.waitForTimeout(900); await shot(p, `${tag}-6-badge-me`);
  await ctx.close();
}
await browser.close(); site.close(); await fake.close(); await pool.end();
console.log('saved to', OUT);
