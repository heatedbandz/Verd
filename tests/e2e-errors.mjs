// Error reports, as the real production build sends them: an error on the page goes to Sentry labelled with the
// build that sent it, and nothing about the person goes along. Not their account, not what they tapped, not the
// code or invite in the address, and Sentry is told not to keep the address the report came from (or its city).
// The report is caught on its way out; nothing reaches Sentry.
//
//   cd tests && node --test e2e-errors.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DSN = 'https://0123456789abcdef@o1.ingest.us.sentry.io/2';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
let out, server, site, browser;

before(async () => {
  out = mkdtempSync(join(tmpdir(), 'verd-errors-'));
  execFileSync(process.execPath, [join(ROOT, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'],
    { cwd: ROOT, stdio: 'pipe', env: { ...process.env, VITE_SENTRY_DSN: DSN, VERCEL: '1', VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_SHA: 'abcdef1234567890' } });
  server = createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
    const file = join(out, path.endsWith('/') ? path + 'index.html' : path);
    try{ const body = readFileSync(file); res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(body); }
    catch{ res.writeHead(404); res.end('not found'); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  site = 'http://127.0.0.1:' + server.address().port + '/';
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  server?.close();
  if (out) rmSync(out, { recursive: true, force: true });
});

test('an error on the page goes to Sentry with the build it came from, and nothing about the person', async () => {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const p = await ctx.newPage(), sent = [], blocked = [];
  p.on('console', m => { if (/Content Security Policy|Refused to/.test(m.text())) blocked.push(m.text()); });
  await ctx.route('https://o1.ingest.us.sentry.io/**', async route => { sent.push(route.request().postData() || ''); await route.fulfill({ status: 200, body: '{}' }); });
  await p.goto(site + '?code=one-time-sign-in-code#f=ABC234&n=Sam');
  await p.waitForFunction(() => performance.getEntriesByType('resource').some(e => /sentry-lite/.test(e.name)), null, { timeout: 15000 });
  await p.evaluate(() => setTimeout(() => { throw new Error('Verd test error report'); }, 0));
  for (let i = 0; i < 60 && !sent.length; i++) await p.waitForTimeout(250);
  await ctx.close();

  assert.equal(sent.length, 1, 'one report');
  assert.deepEqual(blocked, [], "the page's own rules let the report through");
  const [header, , event] = sent[0].split('\n').map(l => JSON.parse(l));
  assert.equal(header.dsn, undefined, 'the envelope goes straight to Sentry, no relay of ours');
  assert.equal(event.exception.values[0].value, 'Verd test error report');
  assert.equal(event.environment, 'production');
  assert.equal(event.release, 'abcdef123456');
  assert.equal(event.user, undefined, 'no user');
  assert.equal(event.breadcrumbs, undefined, 'nothing they tapped or loaded');
  assert.equal(event.request, undefined, 'not even the address it was opened at (errors.js trims it if one ever comes)');
  assert.equal(event.sdk.settings.infer_ip, 'never', 'Sentry is told not to keep the address the report came from');
  assert.doesNotMatch(sent[0], /one-time-sign-in-code|ABC234|Sam\b|ip_address|\{\{auto\}\}/);
});
