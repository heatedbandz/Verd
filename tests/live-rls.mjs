// Attacks the REAL Supabase project over HTTPS with the public key, like anyone on the internet could.
// Every check must be denied. It casts no votes, so real results stay clean. It signs in once, as one
// anonymous user marked verd_check, with no votes and an empty profile, so a run is easy to tell apart from people.
//
//   SUPABASE_KEY=sb_publishable_... node tests/live-rls.mjs     the live project (live-project.json), with its
//                                                                publishable key (GitHub: the LIVE_SUPABASE_KEY variable)
//   SUPABASE_URL=https://xxxx.supabase.co SUPABASE_KEY=sb_publishable_... node tests/live-rls.mjs     another project
// (SUPABASE_ANON_KEY works too, for an older project's anon public key.)
import { readFileSync } from 'node:fs';
const read = f => readFileSync(new URL(f, import.meta.url), 'utf8');
const app = read('../app.js'), setting = k => (app.match(new RegExp(k + ': "([^"]*)"')) || [])[1] || '';   // the old app kept them in app.js
const url = (process.env.SUPABASE_URL || JSON.parse(read('../live-project.json')).url || setting('supabaseUrl')).replace(/\/+$/, '');
const key = process.env.SUPABASE_KEY || process.env.SUPABASE_ANON_KEY || setting('supabaseKey');
if (!url || !key) { console.error('Set SUPABASE_KEY to the project\'s publishable key (and SUPABASE_URL for a project other than the live one).'); process.exit(2); }
console.log('Checking ' + url + '\n');

let failed = 0;
const check = (ok, what, detail = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + what + (ok ? '' : '  ' + detail)); if (!ok) failed++; };
// Signed out, the key goes only in apikey, as the app sends it: a publishable key isn't a token.
const h = token => ({ apikey: key, ...(token ? { Authorization: 'Bearer ' + token } : {}), 'Content-Type': 'application/json' });
// Today as the database counts it (it moves from UTC days to Pacific ones once): get_question says. An older
// setup.sql without it counted UTC days.
const asked = await fetch(`${url}/rest/v1/rpc/get_question`, { method: 'POST', headers: h(), body: '{}' }).then(r => r.ok ? r.json() : null).catch(() => null);
const today = (asked && asked.day) || new Date().toISOString().slice(0, 10);

let signInError = '';
async function signIn() {
  const r = await fetch(url + '/auth/v1/signup', { method: 'POST', headers: h(), body: JSON.stringify({ data: { verd_check: true } }) });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) { signInError = r.status + ' ' + JSON.stringify(b).slice(0, 160); return null; }
  return b.access_token;
}
const denied = r => r.status === 401 || r.status === 403 || r.status === 404;
// Every table setup.sql makes, so a new one is checked the day it's added. The posting ones are checked with posting.
const TABLES = [...new Set([...read('../setup.sql').matchAll(/create table if not exists public\.(\w+)/g)].map(m => m[1]))];
const POSTING = ['posts', 'post_votes', 'comments', 'reports', 'moderators', 'bans', 'post_photos'];

// Set up as PLAN.md says: setup.sql run, and anonymous sign-ins switched on. If either is missing the rest
// still runs, so one run shows everything that needs doing.
const probe = await fetch(`${url}/rest/v1/rpc/get_results`, { method: 'POST', headers: h(), body: JSON.stringify({ d: today, n: 2, cc: 'US' }) });
check(probe.ok, 'setup.sql is installed (the results function answers)', `${probe.status} ${(await probe.text()).slice(0, 160)}`);
const user = await signIn();
check(!!user, 'anonymous sign-ins are switched on (Authentication > Sign In / Providers)', signInError);
for (const [who, token] of user ? [['anon', null], ['signed-in user', user]] : [['anon', null]]) {
  for (const t of TABLES.filter(t => !POSTING.includes(t))) {
    const r = await fetch(`${url}/rest/v1/${t}?select=*`, { headers: h(token) });
    const body = await r.text();
    check(denied(r) || body === '[]', `${who} cannot read ${t}`, `${r.status} ${body.slice(0, 120)}`);
    check(!/user_id|"choice"/.test(body), `${who} sees no raw rows in ${t}`, body.slice(0, 120));
  }
  for (const [m, body] of [['POST', { day: today, choice: 0 }], ['PATCH', { choice: 1 }], ['DELETE', null]]) {
    const r = await fetch(`${url}/rest/v1/votes${m === 'POST' ? '' : '?day=eq.' + today}`, { method: m, headers: { ...h(token), Prefer: 'return=representation' }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    check(denied(r) || (m !== 'POST' && text === '[]'), `${who} cannot ${m} votes`, `${r.status} ${text.slice(0, 120)}`);
  }
  const helper = await fetch(`${url}/rest/v1/rpc/cfg`, { method: 'POST', headers: h(token), body: JSON.stringify({ k: 'min_world' }) });
  check(helper.status >= 400, `${who} cannot call private helpers`, String(helper.status));
}

// The newest setup.sql ran, not an older copy: friend names (set_my_name) and streak post limits (my_profile's
// public_wait). my_profile makes the check user an empty profile (a friend code, no votes), the only thing it writes.
{
  const names = await fetch(`${url}/rest/v1/rpc/set_my_name`, { method: 'POST', headers: h(), body: JSON.stringify({ n: 'x' }) });
  check(names.status !== 404, 'setup.sql has friend names (set_my_name exists)', `${names.status} ${(await names.text()).slice(0, 120)}`);
  if (user) {
    const r = await fetch(`${url}/rest/v1/rpc/my_profile`, { method: 'POST', headers: h(user), body: '{}' });
    const text = await r.text();
    check(r.ok && /"public_wait"/.test(text), 'setup.sql has streak post limits (my_profile gives public_wait)', `${r.status} ${text.slice(0, 160)}`);
  }
}

// The vote function is installed, and refuses an answer that doesn't exist before it writes anything.
if (user) {
  const r = await fetch(`${url}/rest/v1/rpc/cast_vote`, { method: 'POST', headers: h(user), body: JSON.stringify({ d: today, c: 9, n: 2 }) });
  const text = await r.text();
  check(r.status === 400 && /bad answer/.test(text), 'a signed-in user cannot vote for an answer that does not exist', `${r.status} ${text.slice(0, 120)}`);
}

// Personal functions need a session.
for (const [fn, args] of [['cast_vote', { d: today, c: 0, n: 2 }], ['my_profile', {}], ['friend_match', { codes: ['AAAAAA'] }], ['import_votes', { items: [] }], ['suggest_question', { q: 'Is this a test?', answers: ['Yes', 'No'] }],
    ['my_friends', {}], ['my_votes', {}], ['friends_votes', { d: today }], ['add_friend', { c: 'AAAAAA' }], ['find_user', { n: 'verd' }], ['block_user', { c: 'AAAAAA' }],
    ['report_user', { c: 'AAAAAA', why: 'spam' }], ['set_privacy', { who_sees: 'me' }], ['delete_account', { sure: false }], ['my_invite', {}], ['reported_people', {}], ['ban_person', { c: 'AAAAAA', for_days: 7, why: 'x' }]]) {
  const r = await fetch(`${url}/rest/v1/rpc/${fn}`, { method: 'POST', headers: h(), body: JSON.stringify(args) });
  check(denied(r) || r.status === 400, `anon cannot call ${fn}`, `${r.status} ${(await r.text()).slice(0, 120)}`);
}

// No peeking: someone who hasn't voted today sees no counts, signed in or not. The signed-in user above
// hasn't voted (the vote it tried was refused), so it is that person; it would see counts if that vote had landed.
for (const [who, token] of user ? [['anon', null], ['signed-in user who has not voted', user]] : [['anon', null]]) {
  const r = await fetch(`${url}/rest/v1/rpc/get_results`, { method: 'POST', headers: h(token), body: JSON.stringify({ d: today, n: 2, cc: 'US' }) });
  const b = await r.json().catch(() => null);
  check(r.ok && b && b.visible === false && b.world.counts === null, `${who} cannot peek at today's results`, `${r.status} ${JSON.stringify(b).slice(0, 160)}`);
}

// Posting (the posting part of setup.sql). Skipped until that's installed. Then: anyone can read approved posts
// and nothing more, the tables stay closed, and an anonymous account can't post, comment, review or block.
// Nothing here writes: every call below is refused before it would, and nothing is judged or reported.
const gp = await fetch(`${url}/rest/v1/rpc/get_posts`, { method: 'POST', headers: h(), body: '{}' });
if (gp.status === 404) console.log('SKIP posting checks: the posting part of setup.sql is not installed yet');
else {
  const text = await gp.text(); let b = null; try { b = JSON.parse(text); } catch {}
  check(gp.ok && b && Array.isArray(b.posts), 'anyone can read approved posts', `${gp.status} ${text.slice(0, 160)}`);
  check(!/user_id|reviewed_by|"email"/.test(text), 'posts carry no account ids or emails', text.slice(0, 160));
  for (const [who, token] of user ? [['anon', null], ['signed-in user', user]] : [['anon', null]]) {
    for (const t of POSTING) {
      const r = await fetch(`${url}/rest/v1/${t}?select=*`, { headers: h(token) });
      const body = await r.text();
      check(denied(r) || body === '[]', `${who} cannot read ${t}`, `${r.status} ${body.slice(0, 120)}`);
    }
    const w = await fetch(`${url}/rest/v1/posts`, { method: 'POST', headers: { ...h(token), Prefer: 'return=representation' }, body: JSON.stringify({ body: 'Is this a test?', scope: 'world' }) });
    check(denied(w), `${who} cannot write posts directly`, `${w.status} ${(await w.text()).slice(0, 120)}`);
  }
  for (const [fn, args] of [['create_post', { body: 'Is this a test?', color: 0, scope: 'world' }], ['create_comment', { pid: 1, body: 'A test' }],
      ['judge_post', { pid: 1, yes: true }], ['report_item', { what: 'post', iid: 1 }], ['delete_mine', { what: 'post', iid: 1 }],
      ['set_birth', { y: 2000, m: 1 }], ['review_queue', {}], ['review_item', { what: 'post', iid: 1, decision: 'approve' }], ['ban_author', { what: 'post', iid: 1 }],
      ['get_photos', { pid: 1 }]]) {
    const r = await fetch(`${url}/rest/v1/rpc/${fn}`, { method: 'POST', headers: h(), body: JSON.stringify(args) });
    check(denied(r), `anon cannot call ${fn}`, `${r.status} ${(await r.text()).slice(0, 120)}`);
  }
  if (user) for (const [fn, args, why] of [
      ['create_post', { body: 'Is this a test?', color: 0, scope: 'world', cc: 'US' }, /posting is closed|sign in to post/],
      ['create_comment', { pid: 1, body: 'A test' }, /posting is closed|sign in to post/],
      ['review_queue', {}, /moderators only/],
      ['review_item', { what: 'post', iid: 1, decision: 'approve' }, /moderators only/],
      ['ban_author', { what: 'post', iid: 1 }, /moderators only/]]) {
    const r = await fetch(`${url}/rest/v1/rpc/${fn}`, { method: 'POST', headers: h(user), body: JSON.stringify(args) });
    const body = await r.text();
    check(r.status >= 400 && why.test(body), `an anonymous account cannot call ${fn}`, `${r.status} ${body.slice(0, 120)}`);
  }
  // Photos: only for mutual friends signed in with Google (404 until the setup.sql with photos is installed).
  if (user) {
    const r = await fetch(`${url}/rest/v1/rpc/get_photos`, { method: 'POST', headers: h(user), body: JSON.stringify({ pid: 1 }) });
    const body = await r.text();
    check(r.status === 404 || (r.status >= 400 && /no such post/.test(body)), 'an anonymous account gets no photos', `${r.status} ${body.slice(0, 120)}`);
  }
}

// Link previews (get_post_preview, 404 until the setup.sql with it is installed). The website's picture maker asks
// it, signed out, for the words to draw on a post's link picture. Only a World post that's up gives anything, and
// then only its question, its two answers and its colour: never who wrote it, its votes, photos or place. Every other
// post (friends', a place's, waiting, turned down, taken down) and every id that isn't there gives the same null.
// The public key can't tell what kind each post is, so: every answer it gets must be a World post the signed-out feed
// shows too, with exactly those four things, and nothing else may come back. It only reads.
const pv = await fetch(`${url}/rest/v1/rpc/get_post_preview`, { method: 'POST', headers: h(), body: JSON.stringify({ pid: 1 }) });
if (pv.status === 404) console.log('SKIP link preview checks: get_post_preview is not installed yet');
else {
  const first = await pv.text();
  check(pv.ok, "anyone can ask for a post's link preview", `${pv.status} ${first.slice(0, 120)}`);
  const feed = await fetch(`${url}/rest/v1/rpc/get_posts`, { method: 'POST', headers: h(), body: '{}' }).then(r => r.json()).catch(() => null);
  const posts = (feed && Array.isArray(feed.posts)) ? feed.posts : [];
  const world = new Map(posts.filter(p => p.scope === 'world' && !p.photos).map(p => [Number(p.id), p]));
  // The feed shows the newest 60: past that, an older World post can have a preview the feed no longer lists.
  const whole = posts.length < 60, oldest = Math.min(...posts.map(p => Number(p.id)), Infinity);
  const top = Math.min(Math.max(0, ...posts.map(p => Number(p.id))) + 100, 1000);
  const KEYS = 'color,opt_a,opt_b,text';
  const bad = { shape: [], stray: [], words: [], status: [] };
  let shown = 0;
  for (let from = 1; from <= top; from += 10) {
    await Promise.all(Array.from({ length: Math.min(10, top - from + 1) }, (_, i) => from + i).map(async id => {
      const r = await fetch(`${url}/rest/v1/rpc/get_post_preview`, { method: 'POST', headers: h(), body: JSON.stringify({ pid: id }) });
      const text = await r.text(); let b; try { b = JSON.parse(text); } catch { b = undefined; }
      if (!r.ok) return bad.status.push(`${id}: ${r.status}`);
      if (b === null) return;
      shown++;
      if (!b || typeof b !== 'object' || Object.keys(b).sort().join() !== KEYS || typeof b.text !== 'string' || !Number.isInteger(b.color)
          || ![b.opt_a, b.opt_b].every(o => o === null || typeof o === 'string')) return bad.shape.push(`${id}: ${text.slice(0, 100)}`);
      const p = world.get(id);
      if (!p) { if (whole || id >= oldest) bad.stray.push(id); return; }
      if (b.text !== p.body || b.color !== p.color || b.opt_a !== (p.a ?? null) || b.opt_b !== (p.b ?? null)) bad.words.push(id);
    }));
  }
  check(!bad.status.length, 'link previews answer every id', bad.status.slice(0, 5).join(', '));
  check(!bad.shape.length, 'a link preview carries only the question, the two answers and the colour (no author, votes, photos or place)', bad.shape.slice(0, 3).join(' | '));
  check(!bad.stray.length, 'only World posts that are up have link previews: every other post gives null', 'ids ' + bad.stray.slice(0, 10).join(', '));
  check(!bad.words.length, "a link preview has the post's own words", 'ids ' + bad.words.slice(0, 10).join(', '));
  console.log(`  (${shown} of ids 1 to ${top} have a preview; the signed-out feed shows ${world.size} World posts)`);
  if (user) {
    const r = await fetch(`${url}/rest/v1/rpc/get_post_preview`, { method: 'POST', headers: h(user), body: JSON.stringify({ pid: 1 }) });
    check(denied(r), 'a signed-in account cannot call get_post_preview (only the website asks, signed out)', `${r.status} ${(await r.text()).slice(0, 120)}`);
  }
}

console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll checks passed: the public key can only do what setup.sql allows.');
process.exit(failed ? 1 : 0);
