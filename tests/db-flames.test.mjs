// Flames (likes) on posts and profile photos (20261203000100_flames_and_profile_photos.sql). Same rules as
// db-v2.test.mjs: a real local Postgres with setup.sql loaded twice, every request run the way PostgREST runs it.
//
//   cd tests && npm install && node --test db-flames.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { XP, DAILY_CAP, levelStart, levelFor, tierFor, MAX_LEVEL, opinionType } from '../rewards.js';

const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres';
const DB = 'verd_test_flames';
const here = p => new URL(p, import.meta.url);
let pool, today;

const day = (base, delta) => { const d = new Date(base + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + delta); return d.toISOString().slice(0, 10); };

async function as(role, uid, sql, params = []) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`set local role ${role}`);
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(uid ? { sub: uid, role } : { role })]);
    const r = await c.query(sql, params);
    await c.query('commit');
    return r;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
const admin = (sql, params) => pool.query(sql, params);
const one = async (sql, params) => (await admin(sql, params)).rows[0];
const denied = async (promise, why) => {
  await assert.rejects(promise, e => { assert.equal(e.code, '42501', `${why}: expected permission denied, got ${e.code} ${e.message}`); return true; }, why);
};
const refused = async (promise, pattern, why) => {
  await assert.rejects(promise, e => { assert.match(e.message, pattern, `${why}: got ${e.code} ${e.message}`); return true; }, why);
};
const call = (uid, fn, args = [], role = 'authenticated') =>
  as(role, uid, `select public.${fn}(${args.map((_, i) => '$' + (i + 1)).join(', ')}) as r`, args).then(r => r.rows[0].r);

// A person with a profile, a name and an age (asks are 13+). real: signed in with Google; otherwise anonymous.
async function person(name = null, { real = true, born = 1995 } = {}) {
  const id = randomUUID();
  await admin('insert into auth.users (id, is_anonymous, email) values ($1, $2, $3)', [id, !real, real ? id.slice(0, 8) + '@example.com' : null]);
  const code = (await call(id, 'my_profile')).code;
  if (name) await admin('update public.profiles set name = $2 where id = $1', [id, name]);
  if (born) await call(id, 'set_birth', [born, 6]);
  return { id, code, name };
}
const befriend = async (a, b) => { await call(a.id, 'add_friend', [b.code]); await call(b.id, 'add_friend', [a.code]); };

let answers = 2;
before(async () => {
  const root = new pg.Client({ connectionString: ADMIN_URL });
  await root.connect();
  await root.query(`drop database if exists ${DB} with (force)`);
  await root.query(`create database ${DB}`);
  await root.end();
  const url = new URL(ADMIN_URL); url.pathname = '/' + DB;
  pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
  await admin(readFileSync(here('./supabase-stub.sql'), 'utf8'));
  const setup = readFileSync(here('../setup.sql'), 'utf8');
  await admin(setup);
  await admin(setup);   // running it twice must be safe
  today = (await one(`select verd_private.today()::text as d`)).d;
  answers = (await one('select array_length(q.answers, 1) as k from verd_private.question_for($1::date) q', [today])).k || 2;
});
after(async () => { await pool?.end(); });

// A tiny real JPEG (1x1), as base64, the way the app sends a photo.
const JPEG = '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=';
const post = async (u, scope = 'world') => (await one(`insert into public.posts (user_id, body, scope, country, status) values ($1, 'Is this a test?', $2, 'US', 'approved') returning id`, [u.id, scope])).id;

test('a flame counts once per person, comes back off, shows in the feed, and needs to see the post', async () => {
  const a = await person('Ava'), b = await person('Ben'), c = await person('Cy'), guest = await person(null, { real: false, born: null });
  const pid = await post(a);
  assert.deepEqual(await call(b.id, 'like_post', [pid, true, 'US', null, null]), { likes: 1, liked: true });
  assert.deepEqual(await call(b.id, 'like_post', [pid, true, 'US', null, null]), { likes: 1, liked: true }, 'twice is still one');
  assert.deepEqual(await call(guest.id, 'like_post', [pid, true, 'US', null, null]), { likes: 2, liked: true }, 'a guest can flame too');
  assert.deepEqual(await call(a.id, 'like_post', [pid, true, 'US', null, null]), { likes: 3, liked: true }, 'your own post too');
  assert.deepEqual(await call(b.id, 'like_post', [pid, false, 'US', null, null]), { likes: 2, liked: false }, 'taken back');
  const seen = (await call(c.id, 'get_posts', ['US', null, null])).posts.find(p => String(p.id) === String(pid));
  assert.equal(seen.likes, 2); assert.equal(seen.liked, false);
  const mine = (await call(guest.id, 'get_posts', ['US', null, null])).posts.find(p => String(p.id) === String(pid));
  assert.equal(mine.liked, true);
  const fp = await post(a, 'friends');
  await refused(call(c.id, 'like_post', [fp, true, 'US', null, null]), /no such post/, 'a stranger cannot flame a friends post');
  await befriend(a, c);
  assert.equal((await call(c.id, 'like_post', [fp, true, 'US', null, null])).likes, 1, 'a friend can');
  await denied(as('anon', null, `select public.like_post(${pid}, true)`), 'signed out');
  await denied(as('authenticated', b.id, 'select * from public.post_likes'), 'reading the table');
});

test('a profile photo: Google and 13+ to set it, only you and mutual friends ever get it, metadata gone, null takes it down', async () => {
  const a = await person('Ava'), b = await person('Ben'), c = await person('Cy'), guest = await person(null, { real: false, born: null });
  const kid = await person('Kid', { born: new Date().getFullYear() - 10 });
  await refused(call(guest.id, 'set_profile_photo', [JPEG]), /sign in with google/, 'a guest');
  await refused(call(kid.id, 'set_profile_photo', [JPEG]), /13 and older/, 'under 13');
  await refused(call(a.id, 'set_profile_photo', ['bm90IGEganBlZw==']), /bad photo/, 'not a JPEG');
  assert.deepEqual(await call(a.id, 'set_profile_photo', [JPEG]), { photo: true });
  await befriend(a, b);
  await call(c.id, 'add_friend', [a.code]);   // one way only: not friends
  const codes = [a.code, b.code, c.code];
  assert.deepEqual(Object.keys(await call(a.id, 'profile_photos', [codes])), [a.code], 'yours');
  assert.deepEqual(Object.keys(await call(b.id, 'profile_photos', [codes])), [a.code], 'a mutual friend');
  assert.deepEqual(await call(c.id, 'profile_photos', [codes]), {}, 'someone who only added you');
  assert.deepEqual(await call(guest.id, 'profile_photos', [codes]), {}, 'a stranger');
  const kept = (await one('select jpeg from public.profile_photos where user_id = $1', [a.id])).jpeg;
  assert.equal(kept[0], 0xff); assert.equal(kept[1], 0xd8, 'kept as a JPEG');
  assert.deepEqual(await call(a.id, 'set_profile_photo', [null]), { photo: false });
  assert.deepEqual(await call(b.id, 'profile_photos', [codes]), {}, 'gone');
  await denied(as('anon', null, `select public.profile_photos(array['x'])`), 'signed out');
  await denied(as('authenticated', b.id, 'select * from public.profile_photos'), 'reading the table');
});
