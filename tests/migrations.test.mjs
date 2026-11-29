// setup.sql is built from supabase/ and never edited by hand, so the migrations and the pasted file can't drift.
//   node --test tests/migrations.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSetup, migrations, MIGRATION_NAME } from '../tools/build-setup.mjs';

test('setup.sql is exactly what supabase/ builds', () => {
  const setup = readFileSync(new URL('../setup.sql', import.meta.url), 'utf8');
  assert.ok(setup === buildSetup(), 'setup.sql is out of date or was edited by hand: run node tools/build-setup.mjs');
});

test('migrations are named <14-digit timestamp>_<name>.sql and start with the live baseline', () => {
  const files = migrations();
  assert.ok(files.length > 0);
  for (const f of files) assert.match(f, MIGRATION_NAME);
  assert.equal(files[0], '20261128000000_live_baseline.sql');
  assert.deepEqual([...files].sort(), files);
  assert.equal(new Set(files.map(f => f.slice(0, 14))).size, files.length, 'two migrations share a timestamp');
});

test('the result line comes last, so the SQL Editor shows it', () => {
  const setup = readFileSync(new URL('../setup.sql', import.meta.url), 'utf8').trimEnd();
  assert.match(setup.split('\n').slice(-6).join('\n'), /select 'Verd is set up/);
});
