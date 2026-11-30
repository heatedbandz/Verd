// The opening, "what's the VERDict": VERD comes down like a judge's stamp, then the page shows. The whole thing
// plays the first time Verd opens each day (Los Angeles time, like the question), a short one after that, and none
// with Reduce Motion on. It never answers for anyone: a tap skips it, and it's gone before the page takes taps.
//
//   cd tests && node --test e2e-intro.mjs     (needs Playwright)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveSite } from './serve.mjs';

const { chromium, devices } = createRequire(import.meta.url)('playwright');
const ROOT = fileURLToPath(new URL('..', import.meta.url));
let server, browser;
const base = 'http://localhost:8098/verd/';

before(async () => { server = await serveSite(8098); browser = await chromium.launch(); });
after(async () => { await browser?.close(); server?.close(); });

// Today in Los Angeles, the way the page saves it.
function today(){
  const p = {};
  new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).forEach(x => { p[x.type] = x.value; });
  return JSON.stringify(p.year + '-' + p.month + '-' + p.day);
}
async function phone(opts = {}){
  const ctx = await browser.newContext({ ...devices['iPhone 14'], locale: 'en-US', timezoneId: 'America/Los_Angeles', serviceWorkers: 'block', ...opts });
  const p = await ctx.newPage(), errors = [];
  p.on('pageerror', e => errors.push(e.message)); p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  return { p, ctx, errors };
}
// Which opening the page picked: intro (the whole one), intro-s (the short one) or none.
const kind = p => p.evaluate(() => [...document.documentElement.classList].filter(c => /^intro/.test(c)).join(' '));
// When the opening came off the page, in ms since the page started loading.
const goneAt = async p => (await p.waitForFunction(() => !document.getElementById('intro') && performance.now(), null, { polling: 'raf', timeout: 5000 })).jsonValue();
const saved = p => p.evaluate(() => JSON.parse(localStorage.getItem('es_myVotes') || '{}'));
const answered = p => p.waitForFunction(() => Object.keys(JSON.parse(localStorage.getItem('es_myVotes') || '{}')).length === 1, null, { timeout: 3000 });

test("the first open of the day stamps the whole \"what's the VERDict\", with VERD bigger and bolder, then the page", async () => {
  const { p, ctx, errors } = await phone();
  await p.goto(base);
  assert.equal(await kind(p), 'intro');
  const look = await p.evaluate(() => {
    const css = s => getComputedStyle(document.querySelector(s)), el = document.getElementById('intro');
    return { text: el.textContent, hidden: el.getAttribute('aria-hidden'), what: parseFloat(css('.iwhat').fontSize), ict: parseFloat(css('.iword span').fontSize),
      verd: parseFloat(css('.iword b').fontSize), weight: +css('.iword b').fontWeight, rest: +css('.iwhat').fontWeight,
      covers: !!document.elementFromPoint(innerWidth / 2, innerHeight / 2).closest('#intro') };
  });
  assert.equal(look.text, 'what’s theVERDict');
  assert.ok(look.verd >= 2.5 * look.what && look.verd >= 2 * look.ict, 'VERD is the big word: ' + JSON.stringify(look));
  assert.ok(look.weight > look.rest && look.weight >= 800, 'VERD is the bold word: ' + JSON.stringify(look));
  assert.equal(look.hidden, 'true', 'screen readers go straight to the question');
  assert.ok(look.covers, 'it covers the page while it plays');
  const gone = await goneAt(p);
  assert.ok(gone > 1400 && gone < 2300, 'about a second and a half: ' + gone);
  assert.doesNotMatch(await kind(p), /intro/);
  assert.equal(await p.evaluate(() => localStorage.getItem('es_intro')), today());
  // Then the page is what a tap reaches.
  await p.click('.slide[data-id=daily] .ans', { timeout: 1000 });
  await answered(p);
  assert.deepEqual(errors, []);

  // Opening Verd again the same day: the short one.
  await p.reload();
  assert.equal(await kind(p), 'intro-s');
  const again = await goneAt(p);
  assert.ok(again > 500 && again < 1400, 'well under a second: ' + again);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a tap skips it, and the tap answers nothing, even a slow one on an answer', async () => {
  // A quick tap, then a finger held down on an answer until the opening is gone (the page is under it by then).
  for (const hold of [0, 450]){
    const { p, ctx, errors } = await phone();
    await p.goto(base);
    assert.equal(await kind(p), 'intro');
    const b = await p.$eval('.slide[data-id=daily] .ans', b => { const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    assert.equal(await p.evaluate(b => !!document.elementFromPoint(b.x, b.y).closest('#intro'), b), true, 'the opening is over the answer');
    const at = await p.evaluate(() => performance.now());
    if (!hold) await p.touchscreen.tap(b.x, b.y);
    else {
      const cdp = await ctx.newCDPSession(p);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x, y: b.y }] });
      await p.waitForTimeout(hold);
      assert.equal(await p.evaluate(() => document.getElementById('intro')), null, 'gone while the finger is still down');
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    const gone = await goneAt(p);
    assert.ok(gone - at < 700, 'it goes at once: ' + Math.round(gone - at) + ' ms');
    await p.waitForTimeout(800);
    assert.deepEqual(await saved(p), {}, 'no answer was given (finger down for ' + hold + ' ms)');
    assert.equal(await p.$$eval('.slide[data-id=daily] .ans', bs => bs.filter(b => !b.disabled).length), 2, "today's question is still open");
    // The next tap is the person's own.
    await p.click('.slide[data-id=daily] .ans', { timeout: 1000 });
    await answered(p);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('with Reduce Motion on there is no opening, and the page takes taps at once', async () => {
  const { p, ctx, errors } = await phone({ reducedMotion: 'reduce' });
  await p.goto(base);
  assert.equal(await kind(p), '');
  assert.equal(await p.$eval('#intro', e => getComputedStyle(e).display), 'none');
  assert.equal(await p.evaluate(() => localStorage.getItem('es_intro')), null, "it doesn't count as seen either");
  await p.click('.slide[data-id=daily] .ans', { timeout: 1000 });
  await answered(p);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("a tab that opens in the background doesn't use up the day's opening", async () => {
  const { p, ctx } = await phone();
  await ctx.addInitScript(() => Object.defineProperty(document, 'visibilityState', { get: () => 'hidden' }));
  await p.goto(base);
  assert.equal(await kind(p), '');
  assert.equal(await p.evaluate(() => localStorage.getItem('es_intro')), null);
  await ctx.close();
});

// Verd reloads once when today's question isn't the one it painted (an editor changed it). The opening carries on
// where it was instead of starting again, or dropping to the short one.
test('a reload in the middle carries on where it was', async () => {
  const { p, ctx, errors } = await phone();
  await ctx.addInitScript(day => {
    if (sessionStorage.getItem('test-reloaded')) return;
    sessionStorage.setItem('test-reloaded', '1');
    localStorage.setItem('es_intro', day);   // the first load of the day already happened...
    sessionStorage.setItem('verdIntro', JSON.stringify({ from: Date.now() - 700, full: true }));   // ...700 ms ago, in this tab
  }, today());
  await p.goto(base);
  assert.equal(await kind(p), 'intro', 'still the whole one');
  const t = await p.evaluate(() => parseFloat(document.documentElement.style.getPropertyValue('--intro-t')));
  assert.ok(t >= 700 && t < 1000, 'picked up 700 ms in: ' + t);
  const gone = await goneAt(p);
  assert.ok(gone < 1500 - 700 + 500, 'only the rest of it plays: ' + gone);
  assert.equal(await p.evaluate(() => sessionStorage.getItem('verdIntro')), null);
  assert.deepEqual(errors, []);
  await ctx.close();
});

// The real build only runs inline scripts its rules name by hash. The opening's script has to be one of them.
test("the real build's rules let the opening run", async () => {
  const out = mkdtempSync(join(tmpdir(), 'verd-intro-'));
  const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
  const site = createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
    const file = join(out, path.endsWith('/') ? path + 'index.html' : path);
    try{ const body = readFileSync(file); res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(body); }
    catch{ res.writeHead(404); res.end('not found'); }
  });
  try{
    execFileSync(process.execPath, [join(ROOT, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'pipe' });
    assert.match(readFileSync(join(out, 'index.html'), 'utf8'), /Content-Security-Policy/);
    await new Promise(r => site.listen(0, '127.0.0.1', r));
    const { p, ctx, errors } = await phone();
    await p.goto('http://127.0.0.1:' + site.address().port + '/');
    assert.equal(await kind(p), 'intro');
    const gone = await goneAt(p);
    assert.ok(gone > 1400 && gone < 2300, 'about a second and a half: ' + gone);
    assert.deepEqual(errors, [], "nothing was refused by the page's rules");
    await ctx.close();
  } finally { site.close(); rmSync(out, { recursive: true, force: true }); }
});
