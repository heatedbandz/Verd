// Attacks the TEST Supabase project (never the live one) over HTTPS and Realtime, the way anyone on the internet
// could, after GitHub has loaded this branch's setup.sql into it (test-project.yml). Unlike live-rls.mjs it votes,
// adds friends, blocks and deletes accounts: that is what the test project is for. Everyone it signs up is an
// anonymous account marked verd_test, and every one of them is deleted again at the end.
//
//   node --env-file=.env --test tests/test-project.mjs     (.env made from .env.example)
//
// It refuses to run against the live project (live-project.json), and skips when no test project is given.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const liveUrl = JSON.parse(readFileSync(new URL('../live-project.json', import.meta.url), 'utf8')).url;
const url = (process.env.TEST_SUPABASE_URL || '').trim().replace(/\/+$/, '');
const key = (process.env.TEST_SUPABASE_KEY || '').trim();
const host = u => { try { return new URL(u).host.toLowerCase(); } catch { return ''; } };
const skip = !url || !key ? 'no test project given (TEST_SUPABASE_URL and TEST_SUPABASE_KEY)' : false;
if (url && host(url) === host(liveUrl)) {
  console.error('Refusing: ' + url + ' is the live project (live-project.json). This file votes and deletes accounts.');
  process.exit(2);
}

const h = token => ({ apikey: key, ...(token ? { Authorization: 'Bearer ' + token } : {}), 'Content-Type': 'application/json' });
const denied = r => [401, 403, 404, 406].includes(r.status);
async function rpc(fn, args = {}, token = null, extra = {}) {
  const r = await fetch(`${url}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { ...h(token), ...extra }, body: JSON.stringify(args) });
  const text = await r.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: r.status, ok: r.ok, body, text };
}
async function call(fn, args, token) {
  const r = await rpc(fn, args, token);
  if (!r.ok) throw new Error(`${fn}: ${r.status} ${r.text.slice(0, 200)}`);
  return r.body;
}
const sleep = ms => new Promise(res => setTimeout(res, ms));

// People made by this run: { token, id, code }
const people = [];
async function signUp() {
  const r = await fetch(url + '/auth/v1/signup', { method: 'POST', headers: h(), body: JSON.stringify({ data: { verd_test: true } }) });
  const b = await r.json().catch(() => ({}));
  if (!r.ok || !b.access_token) throw new Error('anonymous sign-up failed: ' + r.status + ' ' + JSON.stringify(b).slice(0, 200));
  const p = { token: b.access_token, id: b.user?.id, code: null, deleted: false };
  people.push(p);
  p.code = (await call('my_profile', {}, p.token)).code;
  return p;
}

let q;   // today's question: { day, answers }
before(async () => {
  if (skip) return;
  console.log('Test project: ' + url);
  q = await call('get_question', {}, null);
});
after(async () => {
  for (const p of people.filter(p => !p.deleted)) await rpc('delete_account', { sure: true }, p.token).catch(() => {});
});

// A Realtime connection speaking the Phoenix protocol, as supabase-js does.
function realtime() {
  const ws = new WebSocket(`${url.replace(/^http/, 'ws')}/realtime/v1/websocket?apikey=${encodeURIComponent(key)}&vsn=1.0.0`);
  const seen = [];
  let ref = 0;
  const opened = new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('Realtime did not connect')); });
  ws.onmessage = e => { try { seen.push(JSON.parse(e.data)); } catch {} };
  const send = (topic, event, payload) => { const r = String(++ref); ws.send(JSON.stringify({ topic, event, payload, ref: r, join_ref: '1' })); return r; };
  const beat = setInterval(() => ws.readyState === 1 && send('phoenix', 'heartbeat', {}), 20000);
  return {
    seen,
    async join(channel, token) {
      await opened;
      const topic = 'realtime:' + channel;
      const r = send(topic, 'phx_join', { config: { broadcast: { ack: false, self: false }, presence: { key: '' }, postgres_changes: [], private: true },
                                         ...(token ? { access_token: token } : {}) });
      for (let i = 0; i < 50; i++) {
        const reply = seen.find(m => m.topic === topic && m.event === 'phx_reply' && m.ref === r);
        if (reply) {
          await sleep(1500);   // a refusal can also come a moment later, as a system message or a close
          const later = seen.filter(m => m.topic === topic && (m.event === 'phx_close' || m.event === 'phx_error'
                                                               || (m.event === 'system' && m.payload?.status === 'error')));
          return { ok: reply.payload?.status === 'ok' && later.length === 0, reply, later };
        }
        await sleep(100);
      }
      return { ok: false, reply: null, later: [] };
    },
    broadcast(channel, event, payload) { send('realtime:' + channel, 'broadcast', { type: 'broadcast', event, payload }); },
    heard(channel, event) { return seen.filter(m => m.topic === 'realtime:' + channel && m.event === 'broadcast' && m.payload?.event === event); },
    close() { clearInterval(beat); try { ws.close(); } catch {} },
  };
}

test('the test project is set up: setup.sql is in, anonymous and Google sign-in are on', { skip }, async () => {
  const s = await (await fetch(url + '/auth/v1/settings', { headers: h() })).json();
  assert.equal(s.external?.anonymous_users, true, 'anonymous sign-ins (Authentication > Sign In / Providers)');
  assert.equal(s.external?.google, true, 'Google sign-in (Authentication > Sign In / Providers > Google)');
  assert.ok(Array.isArray(q.answers) && q.answers.length >= 2, 'get_question answers with today\'s question');
  assert.match(q.day, /^\d{4}-\d{2}-\d{2}$/);
});

test('no account to an answer: sign-up and vote, timed', { skip }, async () => {
  const t0 = performance.now();
  const p = await signUp();
  const r = await call('cast_vote', { d: q.day, c: 0, n: q.answers.length, cc: 'US' }, p.token);
  const ms = Math.round(performance.now() - t0);
  console.log(`  anonymous sign-up + profile + vote + results: ${ms} ms from GitHub's servers`);
  assert.equal(r.mine, 0);
  assert.ok(ms < 5000, 'answering without an account took ' + ms + ' ms');
});

test('raw tables can\'t be read or written with the public key, signed out or in', { skip }, async () => {
  const p = await signUp();
  await call('cast_vote', { d: q.day, c: 1, n: q.answers.length, cc: 'US' }, p.token);
  const tables = ['votes', 'profiles', 'friend_adds', 'invites', 'invite_joins', 'suggestions', 'app_config', 'blocked_terms',
                  'moderators', 'bans', 'posts', 'post_votes', 'comments', 'reports', 'post_photos', 'questions', 'editors',
                  'blocks', 'friend_declines', 'user_reports'];
  for (const [who, token] of [['signed out', null], ['signed in, after voting', p.token]]) {
    for (const t of tables) {
      const r = await fetch(`${url}/rest/v1/${t}?select=*`, { headers: h(token) });
      const body = await r.text();
      assert.ok(denied(r) || body === '[]', `${who} reads ${t}: ${r.status} ${body.slice(0, 120)}`);
    }
    for (const [m, body] of [['POST', { day: q.day, choice: 0 }], ['PATCH', { choice: 1 }], ['DELETE', null]]) {
      const r = await fetch(`${url}/rest/v1/votes${m === 'POST' ? '' : '?day=eq.' + q.day}`,
                            { method: m, headers: { ...h(token), Prefer: 'return=representation' }, body: body ? JSON.stringify(body) : undefined });
      const text = await r.text();
      assert.ok(denied(r) || (m !== 'POST' && text === '[]'), `${who} ${m}s votes: ${r.status} ${text.slice(0, 120)}`);
    }
    for (const [schema, fn] of [['verd_private', 'cfg'], ['verd_live', 'may_hear'], ['public', 'cfg']]) {
      const r = await rpc(fn, { k: 'min_world', topic: 'results:' + q.day }, token, { 'Content-Profile': schema });
      assert.ok(r.status >= 400, `${who} calls ${schema}.${fn}: ${r.status}`);
    }
  }
  const mine = await rpc('my_profile', {}, null);
  assert.ok(mine.status === 401 || mine.status === 403 || /permission denied/.test(mine.text), 'my_profile signed out: ' + mine.status);
});

test('one answer per person, results hidden until you answer', { skip }, async () => {
  const p = await signUp(), n = q.answers.length;
  const before = await call('get_results', { d: q.day, n, cc: 'US' }, p.token);
  assert.equal(before.visible, false); assert.equal(before.world.counts, null, 'no split before answering');
  const first = await call('cast_vote', { d: q.day, c: 0, n, cc: 'US' }, p.token);
  const again = await call('cast_vote', { d: q.day, c: 1, n, cc: 'US' }, p.token);
  assert.equal(again.mine, 0, 'the second answer changed nothing');
  assert.equal(again.world.n, first.world.n, 'and counted nothing');
  const tomorrow = new Date(Date.parse(q.day + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10);
  assert.ok((await rpc('get_question', { d: tomorrow })).status >= 400, 'tomorrow\'s question stays hidden');
  assert.deepEqual((await call('my_votes', {}, p.token)).map(v => [v.d, v.c]), [[q.day, 0]]);
});

test('friends: a request and a yes, friends\' answers only after answering, and a block ends it all', { skip }, async () => {
  const a = await signUp(), b = await signUp(), n = q.answers.length;
  assert.equal((await call('add_friend', { c: b.code }, a.token)).status, 'requested');
  assert.deepEqual((await call('friend_requests', {}, b.token)).map(r => r.code), [a.code]);
  assert.equal((await call('add_friend', { c: a.code }, b.token)).status, 'friends');
  const list = await call('my_friends', {}, a.token);
  assert.deepEqual([list.friends.map(f => f.code), list.sent, list.requests], [[b.code], [], []], 'one list, from the database');
  await call('cast_vote', { d: q.day, c: 1, n, cc: 'US' }, b.token);
  const shut = await call('friends_votes', {}, a.token);
  assert.equal(shut.open, false);
  assert.deepEqual(shut.friends.map(f => [f.code, f.answered, f.c]), [[b.code, true, null]], 'a sees that b answered, not what');
  await call('cast_vote', { d: q.day, c: 0, n, cc: 'US' }, a.token);
  assert.deepEqual((await call('friends_votes', {}, a.token)).friends.map(f => [f.code, f.c]), [[b.code, 1]], 'after answering, b\'s answer');
  await call('set_privacy', { who_sees: 'me' }, b.token);
  assert.deepEqual((await call('friends_votes', {}, a.token)).friends.map(f => [f.code, f.private, f.c]), [[b.code, true, null]], 'only me');
  assert.equal(await call('block_user', { c: a.code }, b.token), 'blocked');
  assert.deepEqual((await call('friends_votes', {}, a.token)).friends, [], 'blocked: gone');
  assert.deepEqual((await call('my_friends', {}, a.token)).friends, [], 'and off the list');
  assert.equal((await call('my_friends', {}, b.token)).blocked, 1);
  assert.ok((await rpc('add_friend', { c: b.code }, a.token)).status >= 400, 'and a can\'t add b again');
  const anon = await rpc('set_username', { n: 'test_name' }, a.token);
  assert.match(anon.text, /sign in with Google first/, 'anonymous accounts get no username');
});

test('live counts: only people who answered today can join results:<day>, nobody can send on it, and answers arrive', { skip }, async () => {
  const a = await signUp(), b = await signUp(), c = await signUp(), outsider = await signUp(), n = q.answers.length;
  const channel = 'results:' + q.day;
  await call('cast_vote', { d: q.day, c: 0, n, cc: 'US' }, a.token);
  await call('cast_vote', { d: q.day, c: 1, n, cc: 'US' }, b.token);
  const [ra, rb, ro, rn] = [realtime(), realtime(), realtime(), realtime()];
  try {
    assert.equal((await ro.join(channel, outsider.token)).ok, false, 'someone who has not answered is refused');
    assert.equal((await rn.join(channel, null)).ok, false, 'nobody signed in is refused');
    const ja = await ra.join(channel, a.token), jb = await rb.join(channel, b.token);
    assert.ok(ja.ok, 'a voter joins: ' + JSON.stringify(ja.reply?.payload || ja.later).slice(0, 200));
    assert.ok(jb.ok, 'another voter joins');
    ra.broadcast(channel, 'totals', { day: q.day, fake: true, world: { n: 999999 } });
    await sleep(3500);   // past the 3 seconds since the last send
    await call('cast_vote', { d: q.day, c: 1, n, cc: 'US' }, c.token);
    let got = [];
    for (let i = 0; i < 150 && !got.length; i++) { await sleep(100); got = rb.heard(channel, 'totals').filter(m => !m.payload.payload?.fake); }
    assert.ok(got.length > 0, 'a voter hears the new totals');
    const totals = got.at(-1).payload.payload;
    assert.equal(totals.day, q.day);
    assert.ok(totals.world.n >= 3, 'with the answers so far');
    assert.equal(rb.heard(channel, 'totals').filter(m => m.payload.payload?.fake).length, 0, 'nobody can send fake totals');
  } finally {
    for (const r of [ra, rb, ro, rn]) r.close();
  }
});

test('deleting an account removes the sign-in itself', { skip }, async () => {
  const p = await signUp();
  await call('cast_vote', { d: q.day, c: 0, n: q.answers.length, cc: 'US' }, p.token);
  assert.ok((await rpc('delete_account', {}, p.token)).status >= 400, 'not without saying sure');
  assert.equal(await call('delete_account', { sure: true }, p.token), 'deleted');
  p.deleted = true;
  const me = await fetch(url + '/auth/v1/user', { headers: h(p.token) });
  assert.notEqual(me.status, 200, 'the sign-in is gone: ' + me.status);
  // Its token is still signed until it expires, but it can't bring anything back.
  assert.equal((await rpc('my_profile', {}, p.token)).ok, false, 'an old token can\'t make a new profile');
  assert.equal((await rpc('cast_vote', { d: q.day, c: 1, n: q.answers.length, cc: 'US' }, p.token)).ok, false, 'or vote');
});

test('every account this run made is deleted again', { skip }, async () => {
  for (const p of people.filter(p => !p.deleted)) {
    assert.equal(await call('delete_account', { sure: true }, p.token), 'deleted');
    p.deleted = true;
  }
});
