// The seed debates: 15, 5 Fix-it, every line passes the app's screening and the database's, and running the seed
// twice leaves the arena as it was.
//   cd tests && node --test seed-debates.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { SEEDS, seedSql } from '../scripts/seed-debates.mjs';
import { screen } from '../debates-core.js';

const TOPICS = ['school', 'food', 'style', 'dating', 'sports', 'music', 'money', 'tech', 'rather', 'takes', 'future', 'life'];
const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres';
const DB = 'verd_test_seeds';
let pool;

test('15 seeds, 5 of them Fix-it, across the existing topics, each passing the app\'s screening', () => {
  assert.equal(SEEDS.length, 15);
  assert.equal(SEEDS.filter(s => s[1] === 'fixit').length, 5);
  assert.equal(new Set(SEEDS.map(s => s[0])).size, 15, 'unique keys');
  for (const [key, kind, topic, title, a, b] of SEEDS) {
    assert.ok(TOPICS.includes(topic), key + ' topic');
    assert.equal(screen(title, 'topic').decision, 'ok', key + ': ' + JSON.stringify(screen(title, 'topic')));
    assert.ok(title.length >= 8 && title.length <= 120, key);
    if (kind === 'fixit') assert.equal(a, null); else assert.ok(a && b && a !== b, key + ' two sides');
  }
});

before(async () => {
  const root = new pg.Client({ connectionString: ADMIN_URL });
  await root.connect();
  await root.query(`drop database if exists ${DB} with (force)`);
  await root.query(`create database ${DB}`);
  await root.end();
  const url = new URL(ADMIN_URL); url.pathname = '/' + DB;
  pool = new pg.Pool({ connectionString: url.toString() });
  await pool.query(readFileSync(new URL('./supabase-stub.sql', import.meta.url), 'utf8'));
  await pool.query(readFileSync(new URL('../setup.sql', import.meta.url), 'utf8'));
});
after(async () => { await pool?.end(); });

test('the database screening passes every seed too, and seeding twice changes nothing', async () => {
  for (const [key, , , title, a, b] of SEEDS) {
    const { r } = (await pool.query(`select verd_private.screen_text($1, 'topic') as r`, [[title, a, b].filter(Boolean).join(' ')])).rows[0];
    assert.equal(r, 'ok', key);
  }
  await pool.query(seedSql());
  const first = (await pool.query(`select seed_key, status, opens_at from public.debates where seed_key is not null order by seed_key`)).rows;
  assert.equal(first.length, 15);
  assert.equal(first.filter(r => r.status === 'open').length, 5);
  await pool.query(`update public.debates set reports = 0 where seed_key = 's01-school-start'`);
  await pool.query(seedSql());
  const second = (await pool.query(`select seed_key, status, opens_at from public.debates where seed_key is not null order by seed_key`)).rows;
  assert.deepEqual(second, first);
  // The scheduled ones open when their time comes.
  await pool.query(`update public.debates set opens_at = now() - interval '1 minute' where seed_key = 's06-rent-buy'`);
  await pool.query(`select verd_private.tick()`);
  assert.equal((await pool.query(`select status from public.debates where seed_key = 's06-rent-buy'`)).rows[0].status, 'open');
});
