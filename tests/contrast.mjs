// WCAG AA contrast for every colour pair Verd draws text or icons with: Verd's own dark navy (in both system
// themes) and the opt-in light theme. Reads the real values from tokens.css, so a token change is checked here.
//   node --test tests/contrast.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../tokens.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rgb = c => {
  const m = c.trim().match(/^#([0-9a-f]{6})$/i);
  if (m) return [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16)).concat(1);
  const r = c.match(/rgba?\(([^)]+)\)/); if (!r) throw new Error('colour? ' + c);
  const v = r[1].split(',').map(Number); return [v[0], v[1], v[2], v[3] ?? 1];
};
const over = (top, under) => { const a = top[3]; return [0, 1, 2].map(i => a * top[i] + (1 - a) * under[i]).concat(1); };   // sRGB blend, like CSS
const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const tokens = block => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]));
const dark = tokens(css.match(/:root\{([\s\S]*?)\n\}/)[1]);
const light = { ...dark, ...tokens(css.match(/:root\[data-theme="light"\]\{([\s\S]*?)\n\}/)[1]) };
const AA = 4.5, UI = 3;   // normal text; icons, control edges and large text

// Where text sits: the page at both ends of its gradient, a card (glass over the page), a raised surface, and the nav.
function grounds(t){
  const bgs = [rgb(t['color-bg']), rgb(t['color-bg-2'])];
  const card = bgs.map(b => over(rgb(t['color-card']), b));
  return { page: bgs, card, surface: [rgb(t['color-surface'])], raised: [rgb(t['color-surface-2'])], nav: bgs.map(b => over(rgb(t['color-nav']), b)) };
}

for (const [name, t] of [['dark (both system themes)', dark], ['light (opt-in)', light]]){
  const g = grounds(t);
  test(name + ': body text, quiet text and links on every ground', () => {
    for (const fg of ['color-ink', 'color-ink-muted', 'color-ink-faint', 'color-accent-ink'])
      for (const [where, list] of Object.entries(g)) for (const bg of list){
        const r = ratio(rgb(t[fg]), bg);
        assert.ok(r >= AA, `${name}: ${fg} on ${where} is ${r.toFixed(2)}`);
      }
  });
  test(name + ': the mint button and its label, and a picked chip', () => {
    assert.ok(ratio(rgb(t['color-on-accent']), rgb(t['color-accent'])) >= AA, 'label on the mint button');
    for (const bg of g.card){ const tint = over(rgb(t['color-accent-tint']), bg); assert.ok(ratio(rgb(t['color-ink']), tint) >= AA, 'text on a picked chip'); }
    for (const bg of g.page) assert.ok(ratio(rgb(t['color-accent']), bg) >= UI, 'the mint button stands out from the page');
  });
  test(name + ': answers: their colour as text and edge, and the label on their tint', () => {
    for (const k of ['a', 'b', 'c', 'd']) for (const bg of g.card){
      const tint = over(rgb(t[`color-answer-${k}-tint`]), bg);
      assert.ok(ratio(rgb(t['color-ink']), tint) >= AA, `${name}: label on answer ${k}`);
      assert.ok(ratio(rgb(t[`color-answer-${k}`]), bg) >= UI, `${name}: answer ${k} colour on a card is ${ratio(rgb(t[`color-answer-${k}`]), bg).toFixed(2)}`);
    }
  });
  test(name + ': warnings and the focus ring', () => {
    for (const bg of g.card) assert.ok(ratio(rgb(t['color-danger']), bg) >= AA, `${name}: danger text on a card`);
    for (const bg of [...g.page, ...g.card]) assert.ok(ratio(rgb(t['color-focus']), bg) >= UI, `${name}: the focus ring`);
  });
}
