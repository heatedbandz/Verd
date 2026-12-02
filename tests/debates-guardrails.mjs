// Debates' code keeps to Verd's tokens (tokens.css): no colors, sizes, spacing or timings written out in the
// Debates screens' CSS or inline styles, so the theme, Reduce Motion and Thread 3's density and text-size knobs reach
// every part of them. Allowed: hairline borders and outlines (1 to 3 px), the screen-reader-only 1 px box, @media
// and @container breakpoints (CSS can't use custom properties there), and numbers with no unit (opacity, flex, scale).
// The share pictures (debates/share.js) draw on a fixed 1080 by 1350 canvas, so their font sizes are canvas pixels;
// their colors still come from the tokens.
//
//   node --test tests/debates-guardrails.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const COLOR = /#[0-9a-f]{3,8}\b(?![\w-])|\brgba?\(|\bhsla?\(|\boklch\(|\b(?:white|black)\b(?=[;}\s)])/gi;

test('the Debates CSS uses tokens for every color, size, space and timing', async () => {
  const { CSS } = await import('../debates/style.js');
  const css = CSS.replace(/@media\s*\([^)]*\)/g, '@media').replace(/@container\s+\w+\s*\([^)]*\)/g, '@container');
  const colors = css.match(COLOR) || [];
  assert.deepEqual(colors, [], 'colors written out in debates/style.js');
  const bad = [];
  for (const rule of css.split('}')) {
    for (const decl of rule.split(/[;{]/)) {
      const [prop, ...rest] = decl.split(':'); const value = rest.join(':');
      if (!value) continue;
      for (const m of value.matchAll(/(-?\d*\.?\d+)(px|rem|em|ms|s|vh|vw|pt)\b/g)) {
        const n = Math.abs(Number(m[1])), p = prop.trim();
        if (m[2] === 'px' && n <= 3 && /^(border(-\w+)*|outline(-offset)?)$/.test(p)) continue;       // hairlines
        if (m[2] === 'px' && n === 1 && /\.db-sr\b/.test(rule) && /^(width|height)$/.test(p)) continue; // screen-reader-only box
        bad.push(`${p}: ${value.trim()}`);
      }
    }
  }
  assert.deepEqual(bad, [], 'sizes or timings written out instead of tokens');
  // Every token it uses exists in tokens.css (or is its own, defined in the same CSS).
  const defined = new Set([...read('tokens.css').matchAll(/(--[\w-]+)\s*:/g), ...CSS.matchAll(/(--[\w-]+)\s*:/g)].map(m => m[1]));
  const used = [...new Set([...CSS.matchAll(/var\((--[\w-]+)/g)].map(m => m[1]))];
  assert.deepEqual(used.filter(t => !defined.has(t)), [], 'tokens that do not exist');
});

test('the Debates screens set no written-out colors or sizes inline, and the share pictures take their colors from the tokens', () => {
  const route = read('routes/debates.js');
  const inline = [...route.matchAll(/\.style\.(\w+)\s*=\s*([^;]+)/g)].map(m => [m[1], m[2].trim()])
    .filter(([prop, v]) => !/^["'`]var\(--[\w-]+\)["'`]$/.test(v) && !/^(flexGrow|transform)$/.test(prop) && !/^cb\.style/.test(v));
  assert.deepEqual(inline.filter(([p, v]) => /\d(px|rem|em|ms)|#[0-9a-f]{3}|rgb/i.test(v)), [], 'inline styles with written-out values');
  assert.deepEqual(route.replace(/querySelector\("#\w+"\)/g, '').match(/#[0-9a-f]{6}\b|rgba?\(/gi) || [], [], 'colors in routes/debates.js');
  const share = read('debates/share.js');
  assert.deepEqual(share.match(/#[0-9a-f]{3,8}\b|rgba?\(\s*\d/gi) || [], [], 'colors written out in debates/share.js');
  assert.match(share, /getComputedStyle/, 'share pictures read the tokens');
});
