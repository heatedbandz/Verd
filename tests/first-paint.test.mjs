// The built page's first paint (vite.config.js firstPaint): the day's question is in the HTML as the h1, the answers
// are real buttons, the styles are inline, and the database gets a preconnect. So the question shows with no script,
// and it is the largest thing on screen (the LCP element) the moment the HTML arrives.
//
//   node --test tests/first-paint.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { firstPaint, routeChunks } from '../vite.config.js';
import { dayAt, dayDate, questionFor } from '../core.js';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const data = JSON.parse(/<script type="application\/json" id="verd-data">([\s\S]*?)<\/script>/.exec(html)[1]);
const rows = Object.fromEntries(data.questions.map((q, i) => [i, q]));
const esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const at = d => Date.parse(d + 'T20:00:00Z');   // midday in Los Angeles

test('every day of the schedule gets its own question in the h1 and its answers as buttons', () => {
  for (const d of ['2026-12-02', '2026-12-25', '2027-02-28', '2027-04-29']){
    const out = firstPaint(html, {}, at(d)), n = dayAt(at(d), data.start), q = questionFor(n, rows);
    assert.equal(dayDate(n, data.start), d);
    const h1 = /<h1 class="q[^"]*" id="qText" data-day="([^"]+)">([^<]*)<\/h1>/.exec(out);
    assert.ok(h1, d + ': an h1 with the day');
    assert.equal(h1[1], d); assert.equal(h1[2], esc(q[0]));
    const buttons = [...out.matchAll(/<button class="ans ans-[abcd]" type="button" data-i="(\d)"[^>]*><span class="ans-fill"><\/span><span class="ans-label">([^<]*)<\/span>/g)];
    assert.deepEqual(buttons.map(b => b[2]), q[1].map(esc), d + ': the answers');
    assert.match(out, new RegExp('Today\'s question · No\\. ' + (n + 1) + '<'));
  }
});

test('a long question gets the smaller size class, so it never pushes the answers off a phone', () => {
  for (let n = 0; n < data.questions.length; n++){
    const q = data.questions[n], d = dayDate(n, data.start), out = firstPaint(html, {}, at(d));
    const cls = /<h1 class="(q[^"]*)" id="qText"/.exec(out)[1];
    assert.equal(cls, 'q' + (q[0].length > 90 ? ' q-long' : q[0].length > 55 ? ' q-mid' : ''), q[0]);
  }
});

test('styles are inline and nothing blocks the first paint', () => {
  const out = firstPaint(html, { VITE_SUPABASE_URL: 'https://example-test.supabase.co' }, at('2026-12-02'));
  assert.doesNotMatch(out, /<link rel="stylesheet"[^>]*data-inline/);
  assert.match(out, /<style>[^<]*--color-bg/);
  assert.match(out, /<link rel="preconnect" href="https:\/\/example-test\.supabase\.co" crossorigin>/);
  assert.doesNotMatch(out, /<script(?![^>]*(type="module"|type="application\/json"))[^>]*\ssrc=/, 'no classic script with a src');
  assert.equal(firstPaint(html, {}, at('2026-12-02')).includes('preconnect" href="http'), false, 'no database, no preconnect');
});

test('a page opened at its own address gets its code and what it needs beyond the app file, and nothing else', () => {
  const bundle = {
    'assets/index-a.js': { type: 'chunk', fileName: 'assets/index-a.js', isEntry: true, imports: ['assets/util-b.js'] },
    'assets/util-b.js': { type: 'chunk', fileName: 'assets/util-b.js', imports: [] },
    'assets/me-c.js': { type: 'chunk', fileName: 'assets/me-c.js', isDynamicEntry: true, facadeModuleId: '/x/routes/me.js', imports: ['assets/util-b.js', 'assets/share-d.js'] },
    'assets/share-d.js': { type: 'chunk', fileName: 'assets/share-d.js', isDynamicEntry: true, facadeModuleId: '/x/share.js', imports: ['assets/util-b.js'] },
    'assets/archive-e.js': { type: 'chunk', fileName: 'assets/archive-e.js', isDynamicEntry: true, facadeModuleId: '/x/routes/archive.js', imports: [] },
    'assets/app.css': { type: 'asset', fileName: 'assets/app.css' }
  };
  assert.deepEqual(routeChunks(bundle), { me: ['/assets/me-c.js', '/assets/share-d.js'], archive: ['/assets/archive-e.js'] });
  assert.deepEqual(routeChunks(undefined), {});
});
