// Promises Verd makes that hold for every line of shipped code, checked by reading it.
//
//   cd tests && node --test guardrails.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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

test("error reports: the build says which deployment sent them, and nothing about the person goes along", async () => {
  // The live site has a vercel.app address too, so the address can't tell production from a preview.
  assert.doesNotMatch(read('errors.js'), /location\.hostname/, 'errors.js');
  assert.match(read('vite.config.js'), /"import\.meta\.env\.VITE_VERCEL_ENV": JSON\.stringify\(process\.env\.VERCEL_ENV \|\| "local"\)/);
  assert.match(read('app.js'), /startErrors\(CONFIG\.sentryDsn, ENV\.VITE_RELEASE \|\| undefined, ENV\.VITE_VERCEL_ENV \|\| undefined\)/);
  globalThis.location ??= new URL('https://verd-nine.vercel.app/');
  const { scrub } = await import('../errors.js');
  const event = scrub({
    user: { id: 'someone', ip_address: '203.0.113.7' }, breadcrumbs: [{ message: 'tapped Never' }],
    request: { url: 'https://verd-nine.vercel.app/?code=one-time#invite=bob', headers: { Cookie: 'x' } },
    exception: { values: [{ stacktrace: { frames: [{ filename: 'https://verd-nine.vercel.app/assets/index-abc.js?v=1#x' }] } }] }
  });
  assert.equal(event.user, undefined);
  assert.equal(event.breadcrumbs, undefined);
  assert.deepEqual(event.request, { url: 'https://verd-nine.vercel.app/' });
  assert.equal(event.exception.values[0].stacktrace.frames[0].filename, 'https://verd-nine.vercel.app/assets/index-abc.js');
});

test("the page gets Verd's own settings and nothing else the build is told: no GitHub account, branch or commit", () => {
  // Vercel hands every build VITE_VERCEL_ values about itself, and app.js reads its settings as one object, so any
  // VITE_ name a build lets through ends up in the page for anyone to read. This runs the real build with made-up ones.
  const root = fileURLToPath(new URL('..', import.meta.url)), out = mkdtempSync(join(tmpdir(), 'verd-build-'));
  const told = { VITE_VERCEL_GIT_COMMIT_AUTHOR_LOGIN: 'login-who-pushed', VITE_VERCEL_GIT_REPO_OWNER: 'owner-of-the-repo',
    VITE_VERCEL_BRANCH_URL: 'verd-git-main-team-name.vercel.app', VITE_VERCEL_GIT_COMMIT_MESSAGE: 'message-of-the-commit',
    VITE_SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_never_in_the_page', VITE_ANYTHING_ELSE: 'value-nobody-asked-for' };
  const own = { VITE_SITE_URL: 'https://verd.example/', VITE_SENTRY_DSN: 'https://0123456789abcdef@o1.ingest.us.sentry.io/2' };
  try{
    execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'],
      { cwd: root, stdio: 'pipe', env: { ...process.env, ...told, ...own, VERCEL: '1', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_SHA: 'abcdef1234567890' } });
    const files = readdirSync(out, { recursive: true }).filter(f => /\.(js|html|map|webmanifest)$/.test(f));
    const page = files.map(f => readFileSync(join(out, f), 'utf8')).join('\n');
    for (const [name, value] of Object.entries(told)){
      assert.ok(!page.includes(name), name + ' reached the page');
      assert.ok(!page.includes(value), name + "'s value reached the page");
    }
    for (const [name, value] of Object.entries(own)) assert.ok(page.includes(value), name + ' should reach the page');
    assert.ok(page.includes('VITE_VERCEL_ENV:`preview`') && page.includes('VITE_RELEASE:`abcdef123456`'), 'error reports still say which build sent them');
  } finally { rmSync(out, { recursive: true, force: true }); }
});
