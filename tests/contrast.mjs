// WCAG AA contrast for every colour pair Verd draws text or icons with, in light and dark.
// Reads the real values: the slide palette and the tokens, both from index.html.
//   node tests/contrast.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('..', import.meta.url);
const html = readFileSync(new URL('index.html', root), 'utf8');

const rgb = c => {
  const m = c.trim().match(/^#([0-9a-f]{6})$/i);
  if (m) return [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16)).concat(1);
  const r = c.match(/rgba?\(([^)]+)\)/); if (!r) throw new Error('colour? ' + c);
  const v = r[1].split(',').map(Number); return [v[0], v[1], v[2], v[3] ?? 1];
};
const over = (top, under) => { const a = top[3]; return [0, 1, 2].map(i => a * top[i] + (1 - a) * under[i]).concat(1); };  // sRGB blend, like CSS
const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

function tokens(block){ const t = {}; for (const m of block.matchAll(/--([\w-]+):\s*([^;]+);/g)) t[m[1]] = m[2].trim(); return t; }
const light = tokens(html.match(/:root\{([\s\S]*?)\n\}/)[1]);
const dark = { ...light, ...tokens(html.match(/:root\[data-theme="dark"\]\{([\s\S]*?)\}/)[1]) };
const DATA = JSON.parse(html.match(/<script type="application\/json" id="verd-data">([\s\S]*?)<\/script>/)[1]);
// Every slide background: the colours people pick for their posts, and Verd's own two (navy for questions, graphite
// for people), which everything else uses.
const COLORS = [...DATA.colors, ...Object.values(DATA.house)];
const WHITE = rgb('#ffffff');
const AA = 4.5, LARGE = 3, UI = 3;   // normal text, large text (≥ 24px or ≥ 18.7px bold), icons and controls

test('white text on every slide colour, both ends of the gradient, under the sheen', () => {
  const sheen = rgb(light.sheen);
  for (const pair of COLORS) for (const c of pair){
    const r = ratio(WHITE, over(sheen, rgb(c)));
    assert.ok(r >= AA, `${c}: ${r.toFixed(2)}`);
  }
});

test('answer buttons: label on the glass, and percentages on the result bars', () => {
  for (const [c0, c1] of COLORS){
    const mid = over([...rgb(c0).slice(0, 3), 0.5], rgb(c1));
    const glass = over(rgb(light.glass), mid);
    assert.ok(ratio(WHITE, glass) >= AA, `${c0} glass ${ratio(WHITE, glass).toFixed(2)}`);
    for (const f of ['fill', 'fill-mine']){
      const r = ratio(WHITE, over(rgb(light[f]), glass));
      assert.ok(r >= LARGE, `${c0} ${f} ${r.toFixed(2)} (labels are 20px bold, percentages 32px bold)`);
    }
  }
});

test('page text in light and dark', () => {
  for (const [name, t] of [['light', light], ['dark', dark]]){
    const pairs = [['ink', 'bg'], ['ink', 'surface'], ['ink', 'surface-2'], ['muted', 'bg'], ['muted', 'surface'], ['accent-ink', 'bg'], ['accent-ink', 'accent-tint'], ['bg', 'ink']];
    for (const [fg, bg] of pairs){
      const r = ratio(rgb(t[fg]), rgb(t[bg]));
      assert.ok(r >= AA, `${name}: ${fg} on ${bg} is ${r.toFixed(2)}`);
    }
  }
});

test('the floating bar over the feed: icons stay readable even over a white photo', () => {
  const bar = over(rgb(light['nav-glass']), WHITE);   // worst case behind the glass
  assert.ok(ratio(over(rgb(light['nav-icon']), bar), bar) >= UI, 'inactive icon ' + ratio(over(rgb(light['nav-icon']), bar), bar).toFixed(2));
  assert.ok(ratio(WHITE, bar) >= AA, 'active icon');
  const black = over(rgb(light['nav-glass']), rgb('#000000'));
  assert.ok(ratio(over(rgb(light['nav-icon']), black), black) >= UI);
});

test('the bar on pages: icons over the frosted page colour, in light and dark', () => {
  for (const [name, t] of [['light', light], ['dark', dark]]){
    for (const behind of [t.bg, '#17181a', '#ffffff', ...COLORS.map(c => c[0])]){
      const bar = over(rgb(t['paged-glass']), rgb(behind));
      assert.ok(ratio(rgb(t.ink), bar) >= UI, `${name} active over ${behind}`);
      assert.ok(ratio(rgb(t.muted), bar) >= UI, `${name} inactive over ${behind}: ${ratio(rgb(t.muted), bar).toFixed(2)}`);
    }
  }
});

test('the friends screens: the person sheet, the switch and the two-way choice on Me, and the line, chips and bars in the feed', () => {
  // The person sheet: its text, the red actions and the buttons, on its dark colours
  for (const [fg, bg] of [['dark-ink', 'dark'], ['dark-ink', 'dark-2'], ['dark-ink', 'dark-3'], ['dark-muted', 'dark'], ['dark-muted', 'dark-2'],
                          ['bad-ink', 'dark'], ['dark-btn', 'bad-ink'], ['dark-btn', 'dark-ink']]){
    const r = ratio(rgb(light[fg]), rgb(light[bg]));
    assert.ok(r >= AA, `${fg} on ${bg} is ${r.toFixed(2)}`);
  }
  for (const [name, t] of [['light', light], ['dark', dark]]){
    // Show me in suggestions: the knob against its track, off and on, and the track against the card
    for (const track of ['muted', 'accent-ink']){
      assert.ok(ratio(rgb(t.bg), rgb(t[track])) >= UI, `${name}: knob on ${track} is ${ratio(rgb(t.bg), rgb(t[track])).toFixed(2)}`);
      assert.ok(ratio(rgb(t[track]), rgb(t.surface)) >= UI, `${name}: ${track} track on the card`);
    }
    // Who sees your answers: the picked side against the other, and both labels
    assert.ok(ratio(rgb(t.ink), rgb(t['surface-2'])) >= AA, `${name}: picked side, and the other label`);
    assert.ok(ratio(rgb(t.bg), rgb(t.ink)) >= AA, `${name}: the picked label`);
  }
  // A picture without an emoji shows an initial: white on the one colour behind every picture
  for (const [name, t] of [['light', light], ['dark', dark]]) assert.ok(ratio(WHITE, rgb(t.face)) >= AA, `${name}: initial on ${t.face}: ${ratio(WHITE, rgb(t.face)).toFixed(2)}`);
  // In the feed: the friends line and the chips are white on a dark pill, and the bars white on their track
  const bgOf = sel => rgb(html.match(new RegExp('\\n' + sel.replace(/\./g, '\\.') + '\\{[^}]*?background:(rgba\\([^)]+\\))'))[1]);
  for (const sel of ['.fline', '.fchip']) for (const pair of COLORS) for (const c of pair){
    const behind = over(rgb(light.sheen), rgb(c)), r = ratio(WHITE, over(bgOf(sel), behind));
    assert.ok(r >= AA, `${sel} on ${c}: ${r.toFixed(2)}`);
  }
  for (const pair of COLORS) for (const c of pair){
    const r = ratio(WHITE, over(rgb(light.fill), over(rgb(light.sheen), rgb(c))));
    assert.ok(r >= UI, `a friends bar on ${c}: ${r.toFixed(2)}`);
  }
});

test("the opening: VERD's green, \"ict\" and \"what's the\" on its dark cover", () => {
  for (const fg of ['go', 'dark-ink', 'dark-muted']){
    const r = ratio(rgb(light[fg]), rgb(light['feed-bg']));
    assert.ok(r >= AA, `${fg} on feed-bg is ${r.toFixed(2)}`);
  }
});

test('life after the opening: the light behind the answers, the drift, the VERDICT IN stamp and the streak card', () => {
  // The soft light behind the answers: labels on the glass stay readable over it, on every slide colour.
  for (const [c0, c1] of COLORS){
    const mid = over([...rgb(c0).slice(0, 3), 0.5], rgb(c1)), lit = over(rgb(light['glow-ans']), mid);
    const r = ratio(WHITE, over(rgb(light.glass), lit));
    assert.ok(r >= AA, `${c0}: answer label over the glow ${r.toFixed(2)}`);
  }
  // The drift only ever mixes a slide's own two colours, so nothing behind the words gets lighter than the slide already is.
  const drift = html.match(/\n\.slide:not\(\.photo\):not\(\.duo\):not\(\.end\)::after\{[^}]*\}/)[0];
  const used = [...drift.matchAll(/radial-gradient\([^,]+,([^,]+),transparent/g)].map(m => m[1].trim());
  assert.deepEqual(used, ['var(--c0)', 'var(--c1)']);
  assert.doesNotMatch(drift, /#|rgb|white/i);
  // The stamp: dark letters on VERD's green.
  assert.ok(ratio(rgb(light['dark-btn']), rgb(light.go)) >= AA, 'VERDICT IN');
  // The streak card has a little of the accent behind its top corner.
  for (const [name, t] of [['light', light], ['dark', dark]]) for (const fg of ['ink', 'muted']){
    const r = ratio(rgb(t[fg]), rgb(t['accent-tint']));
    assert.ok(r >= AA, `${name}: ${fg} on accent-tint is ${r.toFixed(2)}`);
  }
});
