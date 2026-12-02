// Screenshots of every Debates screen at 375, 768 and 1440 wide (dark, as most phones show Verd), a light-theme set
// at 375, and the share pictures, into docs/review-after/thread-2/. Also checks Reduce Motion: with it on, nothing
// in Debates animates. The data is real rows on the harness database: seeded debates, people with @names, votes,
// arguments, a closed debate and a Fix-it with fixes.
//
//   node tests/screens-debates.mjs     (needs Postgres; about two minutes)
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { startHarness } from './debates-harness.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const OUT = new URL('../docs/review-after/thread-2/', import.meta.url).pathname;
rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
const h = await startHarness({ port: 5192, fakePort: 54392, bundle: true });
const q = async (sql, args) => (await h.admin.query(sql, args)).rows;

// People, and an arena with something in it.
const NAMES = ['maya_r', 'devonk', 'sam_talks', 'priya_v', 'leo_debates', 'nina_j', 'omar88', 'tess', 'jules_b', 'kai_w', 'ren', 'ava_m'];
const people = [];
for (const name of NAMES) people.push((await h.account({ name })).id);
const open = (await q(`select id, kind, title from public.debates where status = 'open' order by id`));
const debate = open.find(d => d.kind === 'debate'), fix = open.find(d => d.kind === 'fixit');
const ARGS = {
  0: ['Teens are wired to sleep later. An 8 AM start fights biology, and grades show it.', 'Districts that moved to 8:30 saw attendance go up within a year.', 'Later starts mean fewer kids driving half-asleep.'],
  1: ['A later start pushes practice and jobs into the evening, so kids just sleep later too.', 'Buses run in tiers; moving one school moves every other one.']
};
async function argue(did, n = 12) {
  for (let i = 0; i < n; i++) await q(`insert into public.debate_votes (debate_id, user_id, side, first_side, created_at) values ($1, $2, $3, $3, now() - make_interval(mins => $4)) on conflict do nothing`,
    [did, people[i], i % 3 === 2 ? 1 : 0, 30 + i * 7]);
  // Each argues the side they picked: 0, 1 and 3 for, 2 and 5 against.
  const AUTHORS = { 0: [0, 1, 3], 1: [2, 5] };
  let k = 0;
  for (const side of [0, 1]) for (const [j, body] of ARGS[side].entries()) {
    const by = people[AUTHORS[side][j]]; k++;
    await q(`insert into public.arguments (debate_id, user_id, side, body, votes, votes_other, minds_changed, created_at) values ($1, $2, $3, $4, $5, $6, $7, now() - make_interval(mins => $8)) on conflict do nothing`,
      [did, by, side, body, 14 - k * 2, k % 2 + 1, k === 1 ? 2 : k === 4 ? 1 : 0, 25 + k]);
  }
}
await argue(debate.id);
for (const d of open.filter(d => d.kind !== 'fixit' && d.id !== debate.id).slice(0, 3)) await argue(d.id, 5 + (d.id % 5));
await q(`insert into public.solutions (debate_id, user_id, body, votes, notes) values
  ($1, $2, 'Open a second grab-and-go line for sandwiches and wraps', 9, 'Start with one cart by the gym on Mondays and see if the line halves.'),
  ($1, $3, 'Stagger lunch by grade, five minutes apart', 6, null),
  ($1, $4, 'Let people pre-order on the school app before second period', 3, null)`, [fix.id, people[3], people[4], people[5]]);
// A debate that has closed into its verdict.
const [closed] = await q(`insert into public.debates (kind, title, side_a, side_b, topic, status, opens_at, closes_at) values
  ('versus', 'Cats or dogs: which makes the better roommate?', 'Cats', 'Dogs', 'takes', 'open', now() - interval '25 hours', now() + interval '1 hour') returning id`);
for (let i = 0; i < 12; i++) await q(`insert into public.debate_votes (debate_id, user_id, side, first_side) values ($1, $2, $3, $3)`, [closed.id, people[i], i < 7 ? 0 : 1]);
await q(`insert into public.arguments (debate_id, user_id, side, body, votes, minds_changed) values
  ($1, $2, 0, 'Cats clean themselves and never need a walk at 6 AM.', 9, 2), ($1, $3, 1, 'Dogs get you outside every day, which is good for you.', 7, 1),
  ($1, $4, 0, 'A cat is fine alone while you work a long shift.', 3, 0)`, [closed.id, people[0], people[8], people[1]]);
const a0 = (await q(`select id from public.arguments where debate_id = $1 order by votes desc limit 1`, [closed.id]))[0].id;
await q(`insert into public.mind_changes (debate_id, user_id, argument_id, from_side) values ($1, $2, $3, 1), ($1, $4, $3, 1)`, [closed.id, people[9], a0, people[10]]);
await q(`update public.debates set closes_at = now() - interval '1 minute' where id = $1`, [closed.id]);
await q(`select verd_private.job_close_debates()`);
await q(`select verd_private.job_refresh_ranks()`);
await q(`insert into verd_private.job_log (job, ms, result) values ('close_debates', 0, '{}')`);   // the page's own tick waits a minute

const browser = await chromium.launch();
const shots = [];
async function shoot(ctx, name, path, { full = true, wait } = {}) {
  const page = await ctx.newPage();
  await page.goto(h.url + path);
  await page.evaluate(() => window.__ready);
  await page.waitForSelector(wait || '.db :is(h1, h2)', { timeout: 15000 });
  // A whole-page picture would show the floating nav wherever the window ended, so it's left out of those; the
  // window-sized pictures (names ending in -window) keep it. Off-screen list rows skip painting (content-visibility),
  // so a whole-page picture paints them all.
  if (full) await page.addStyleTag({ content: '.nav{display:none}body{background-attachment:scroll}.db-list>li{content-visibility:visible}' });
  await page.waitForTimeout(400);
  const file = `${name}.jpg`;
  await page.screenshot({ path: OUT + file, fullPage: full, type: 'jpeg', quality: 82 });
  await page.close();
  shots.push(file);
}
const VIEWS = [
  ['feed-hot', '/debates'], ['feed-new', '/debates?f=new'], ['feed-top-today', '/debates?f=top'], ['feed-rising', '/debates?f=rising'],
  ['feed-fixit', '/debates?f=fixit'], ['feed-versus', '/debates?f=versus'],
  ['debate', '/debates/' + debate.id], ['fixit', '/debates/' + fix.id], ['verdict', `/debates/${closed.id}/verdict`],
  ['top10-before', '/debates/top'], ['hall-of-fame', '/debates/hall'], ['composer', '/debates?new=debate'], ['composer-fixit', '/debates?new=fix'],
  ['search', '/debates/search?q=school'], ['rules', '/debates/rules']
];
for (const [w, hgt] of [[375, 812], [768, 1024], [1440, 900]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: hgt }, deviceScaleFactor: 2, colorScheme: 'dark' });
  for (const [name, path] of VIEWS) await shoot(ctx, `${w}-${name}`, path);
  await shoot(ctx, `${w}-feed-window`, '/debates', { full: false });
  await shoot(ctx, `${w}-debate-window`, '/debates/' + debate.id, { full: false });
  await ctx.close();
}
// The Top 10 once it's real: ten ranked debates.
const more = await q(`insert into public.debates (kind, title, side_a, side_b, topic, status, opens_at, closes_at)
  select 'debate', t, 'For', 'Against', 'takes', 'open', now() - interval '3 hours', now() + interval '21 hours'
    from unnest(array['Should phones be banned in class?', 'Is cereal a soup?', 'Should the school week be four days?', 'Are e-books better than paper books?',
      'Should homework be optional?', 'Is it OK to recline your seat on a plane?', 'Should tipping be replaced by higher wages?', 'Is a hot dog a sandwich?']) t returning id`);
for (const [i, d] of more.entries()) for (let j = 0; j < 3 + (i % 6); j++)
  await q(`insert into public.debate_votes (debate_id, user_id, side, first_side) values ($1, $2, $3, $3)`, [d.id, people[j], (i + j) % 2]);
await q(`select verd_private.job_refresh_ranks()`);
for (const [w, hgt] of [[375, 812], [768, 1024], [1440, 900]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: hgt }, deviceScaleFactor: 2, colorScheme: 'dark' });
  await shoot(ctx, `${w}-top10-after`, '/debates/top');
  await ctx.close();
}
// Light theme, on a phone.
{
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, colorScheme: 'light' });
  for (const [name, path] of [['feed-hot', '/debates'], ['debate', '/debates/' + debate.id], ['verdict', `/debates/${closed.id}/verdict`], ['top10-after', '/debates/top']])
    await shoot(ctx, `375-light-${name}`, path);
  await ctx.close();
}
// Share pictures, drawn by the page itself (debates/share.js) from the tokens.
{
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, colorScheme: 'dark' });
  const page = await ctx.newPage();
  await page.goto(h.url + '/debates'); await page.evaluate(() => window.__ready);
  const cards = await page.evaluate(async () => {
    const { drawShareCard } = await import('/debates/share.js');
    const out = {};
    const data = {
      verdict: { title: 'Cats or dogs: which makes the better roommate?', side_a: 'Cats', side_b: 'Dogs', pa: 58, pb: 42, minds: 3, rank: 2, top: [{ side: 0, body: 'Cats clean themselves and never need a walk at 6 AM.' }] },
      rank: { rank: 3, title: 'Should school start at 9 instead of 8?' }, minds: { minds: 4 }, queue: { title: 'Would you rather never use social media again or never watch TV again?', upvotes: 42 }
    };
    for (const [k, d] of Object.entries(data)) out[k] = (await drawShareCard(k, d)).toDataURL('image/jpeg', 0.85);
    return out;
  });
  for (const [k, url] of Object.entries(cards)) { writeFileSync(`${OUT}share-${k}.jpg`, Buffer.from(url.split(',')[1], 'base64')); shots.push(`share-${k}.jpg`); }
  await ctx.close();
}
// Reduce Motion: nothing animates or moves.
let motion;
{
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto(h.url + '/debates/' + debate.id); await page.evaluate(() => window.__ready); await page.waitForSelector('.db h1');
  motion = await page.evaluate(() => [...document.querySelectorAll('.db *')].map(e => getComputedStyle(e))
    .filter(s => (s.animationName !== 'none' && parseFloat(s.animationDuration) > 0) || parseFloat(s.transitionDuration) > 0).length);
  await ctx.close();
}
await browser.close(); await h.close();
const index = `# Thread 2 screens (Debates)

Made by \`node tests/screens-debates.mjs\` on ${new Date().toISOString().slice(0, 10)}, from the Debates code as a build ships it, on a
real database with seeded debates, votes, arguments, a closed debate and a Fix-it. Dark theme unless the name says
light; 375, 768 and 1440 are the window widths. With Reduce Motion on, elements still animating: ${motion}.

${shots.map(f => `- [${f}](${f})`).join('\n')}
`;
writeFileSync(OUT + 'README.md', index);
console.log(`${shots.length} pictures in docs/review-after/thread-2/; Reduce Motion leaves ${motion} animating`);
if (motion) process.exit(1);
