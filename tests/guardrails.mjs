// Promises Verd makes that hold for every line of shipped code, checked by reading it.
//
//   cd tests && node --test guardrails.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { guard } from '../vite.config.js';

const SHIPPED = ['index.html', 'app.js', 'core.js', 'sw.js', 'moved.html', 'moved.js',
  'forward/index.html', 'forward/404.html', 'forward/carry.html', 'forward/hop.js', 'forward/app.js', 'forward/sw.js'];
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');

test('no notifications of any kind: no push, no notification permission, no badge number on the app icon', () => {
  for (const f of SHIPPED)
    assert.doesNotMatch(read(f), /\bNotification\b|PushManager|pushManager|showNotification|setAppBadge|periodicSync|addEventListener\(\s*["']push["']|onpush\b/, f);
});

test('a build never ships a secret key, and only the production build may name the live database', () => {
  const live = JSON.parse(read('live-project.json')).url, other = 'https://abcdefghijklmnopqrst.supabase.co';
  const jwt = role => ['{"alg":"HS256","typ":"JWT"}', JSON.stringify({ role })].map(s => Buffer.from(s).toString('base64url')).join('.') + '.sig';
  for (const target of ['preview', 'development', 'local'])
    assert.throws(() => guard({ VITE_SUPABASE_URL: live }, target), /names the live database/, target);
  assert.doesNotThrow(() => guard({ VITE_SUPABASE_URL: live }, 'production'));
  for (const target of ['production', 'preview'])
    for (const key of ['sb_secret_0123456789abcdef', jwt('service_role'), ' sb_secret_0123456789abcdef\n'])
      assert.throws(() => guard({ VITE_SUPABASE_URL: other, VITE_SUPABASE_KEY: key }, target), /secret key/, target);
  for (const key of ['sb_publishable_0123456789abcdef', jwt('anon'), '', undefined])
    assert.doesNotThrow(() => guard({ VITE_SUPABASE_URL: other, VITE_SUPABASE_KEY: key }, 'preview'));
});
