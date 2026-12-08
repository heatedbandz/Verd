// Making Verd yours: themes, accent, card style, density, text size, and the feel settings. (Calm mode and Reduce
// motion live in Settings > Display, Thread 1's.)
// Everything is a design token (a CSS variable on <html>), so a change applies at once with no reload. What you
// pick is kept on this phone (es_look) and, with an account, in the database (save_settings), so it follows you.
// The page's first script (index.html) puts the saved tokens back before anything paints, so nothing flashes.
//
// No screen code here beyond setting tokens and attributes: tests/rewards.test.mjs runs the contrast rules in Node.

// ---------- Contrast (WCAG 2.x) ----------
const lin = c => { c /= 255; return c <= .03928 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; };
export function hexRgb(h){ const m = /^#?([0-9a-f]{6})$/i.exec(h || ""); if (!m) return null; const n = parseInt(m[1], 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; }
export function luminance(h){ const [r, g, b] = hexRgb(h); return .2126 * lin(r) + .7152 * lin(g) + .0722 * lin(b); }
export function contrast(a, b){ const x = luminance(a), y = luminance(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); }
export const AA = 4.5;

// ---------- Themes ----------
// Midnight (shown as "Verd") is the app's own black and white (tokens.css) and sets nothing; its id stays "midnight"
// so saved looks keep working. Navy is the deep navy Verd had before. Light turns on tokens.css's light set.
// The others replace the page colours and the gradient behind everything. Every pair is checked by
// tests/rewards.test.mjs: ink, muted and faint text on the page, the cards and raised surfaces, and the accent.
// All of them are open to everyone (levels were cut on 2026-12-07).
// Keys are tokens.css names without "--color-"; g0 and g1 are the two glows of the page gradient.
export const THEMES = {
  midnight: { name: "Verd", mode: "dark", tokens: {} },
  navy:     { name: "Navy", mode: "dark", tokens: { bg: "#07101f", "bg-2": "#0b1730", surface: "#0f1d3a", "surface-2": "#172a52", ink: "#f3f6fb", "ink-muted": "#b2bfd4", "ink-faint": "#8a98b0", nav: "rgba(10,20,40,.84)", "nav-solid": "#0c1a33", g0: "#15305e", g1: "#0d2147" } },
  aurora:   { name: "Aurora", mode: "dark", tokens: { bg: "#06131a", "bg-2": "#0a2228", surface: "#0e2830", "surface-2": "#15383f", ink: "#ecfaf7", "ink-muted": "#a6c6c1", "ink-faint": "#86a8a3", nav: "rgba(6,24,28,.86)", "nav-solid": "#0a2228", g0: "#0f4f55", g1: "#1d1f55" } },
  sunset:   { name: "Sunset", mode: "dark", tokens: { bg: "#160b16", "bg-2": "#241025", surface: "#2a1529", "surface-2": "#3a1f38", ink: "#fbf1ee", "ink-muted": "#d2b4b6", "ink-faint": "#b0959a", nav: "rgba(28,12,26,.86)", "nav-solid": "#241025", g0: "#6e2534", g1: "#2e1650" } },
  forest:   { name: "Forest", mode: "dark", tokens: { bg: "#08130d", "bg-2": "#0d2016", surface: "#11261b", "surface-2": "#193526", ink: "#eef6f0", "ink-muted": "#a9c2b1", "ink-faint": "#8aa592", nav: "rgba(8,24,15,.86)", "nav-solid": "#0d2016", g0: "#1b4a30", g1: "#0f2e2a" } },
  mono:     { name: "Mono", mode: "dark", tokens: { bg: "#0f0f10", "bg-2": "#18181a", surface: "#1d1d20", "surface-2": "#2a2a2e", ink: "#f2f2f2", "ink-muted": "#b4b4b8", "ink-faint": "#949498", nav: "rgba(18,18,20,.88)", "nav-solid": "#18181a", g0: "#2c2c30", g1: "#1c1c1f" } },
  black:    { name: "Pure Black", mode: "dark", tokens: { bg: "#000000", "bg-2": "#000000", surface: "#0e0e0f", "surface-2": "#1a1a1c", ink: "#f4f4f2", "ink-muted": "#ababa6", "ink-faint": "#8f8f8a", nav: "rgba(0,0,0,.9)", "nav-solid": "#000000", g0: "#000000", g1: "#000000" } },
  light:    { name: "Light", mode: "light", tokens: {}, base: { bg: "#eef2f8", surface: "#ffffff", "surface-2": "#e8edf6", ink: "#0b1630", "ink-muted": "#3e4c66", "ink-faint": "#56627a" } }
};
// What each theme's page actually looks like (its own tokens, or tokens.css's for Midnight and Light), for the checks.
const MIDNIGHT = { bg: "#000000", surface: "#121212", "surface-2": "#1f1f1f", ink: "#f5f5f5", "ink-muted": "#a8a8a8", "ink-faint": "#8c8c8c" };
export const paletteOf = id => { const t = THEMES[id] || THEMES.midnight; return { ...(t.mode === "light" ? t.base : MIDNIGHT), ...t.tokens }; };

// ---------- Accents ----------
// Mint is Verd's own. Each accent has a shade for dark pages and one for light pages; an accent whose shade can't
// reach 4.5:1 as text on the theme's background is refused (the picker shows it as unavailable, with why).
export const ACCENTS = {
  mint:   { name: "Mint",   dark: "#2bd98a", light: "#087443" },
  sky:    { name: "Sky",    dark: "#5ab8ff", light: "#0b5fa5" },
  violet: { name: "Violet", dark: "#b39dff", light: "#5b3df5" },
  coral:  { name: "Coral",  dark: "#ff8a7a", light: "#b4361f" },
  lime:   { name: "Lime",   dark: "#b9e85a", light: "#4d6b06" },
  rose:   { name: "Rose",   dark: "#ff92bd", light: "#a8245c" },
  gold:   { name: "Gold",   dark: "#f5c451", light: "#8a5a00" },
  ice:    { name: "Ice",    dark: "#c9d6ea", light: "#3d4a5c" },
  dusk:   { name: "Dusk",   dark: "#7c8db0", light: "#45536f" },
  ocean:  { name: "Ocean",  dark: "#2f6fd1", light: "#1d4ed8" },   // too dark to read on the dark themes
  sun:    { name: "Sun",    dark: "#ffd84d", light: "#c9a200" }    // too pale to read on Light
};
export const modeOf = themeId => (THEMES[themeId] || THEMES.midnight).mode;
// Whether an accent can be used on a theme: its shade for that mode must pass AA as text on the page, on cards and
// on raised surfaces, and the text on an accent button (near-black or white, whichever is clearer) must pass too.
export function accentCheck(accentId, themeId){
  const a = ACCENTS[accentId]; if (!a) return { ok: false, why: "Unknown colour" };
  const t = THEMES[themeId] || THEMES.midnight, pal = paletteOf(themeId), shade = a[t.mode];
  const ratio = Math.min(contrast(shade, pal.bg), contrast(shade, pal.surface), contrast(shade, pal["surface-2"]));
  const onAccent = contrast(shade, "#04170e") >= contrast(shade, "#ffffff") ? "#04170e" : "#ffffff";
  const ok = ratio >= AA && contrast(shade, onAccent) >= AA;
  return { ok, shade, onAccent, ratio, why: ok ? "" : "Too hard to read on " + t.name };
}

// ---------- The rest of the look ----------
export const CARD_STYLES = { glass: "Glass", solid: "Solid", outline: "Outline" };
export const DENSITIES = { comfy: "Comfy", compact: "Compact" };
// Text size is a share of the phone's own size, so a larger system text size still makes Verd larger.
export const TEXT_SIZES = { small: ["Small", 90], default: ["Default", 100], large: ["Large", 112.5], xl: ["Extra large", 125] };
// Share cards: your theme's colours, or one of two fixed looks (both pass AA for every line).
export const SHARE_STYLES = {
  theme:   { name: "Matches my theme" },
  minimal: { name: "Minimal", colors: { bg: "#ffffff", bg2: "#f2f5fa", ink: "#0b1426", muted: "#4a5872", accent: "#0b7a4b", onAccent: "#ffffff", bar: "#e3e9f2" } },
  bold:    { name: "Bold", colors: { bg: "#04170e", bg2: "#0b3a24", ink: "#ffffff", muted: "#c8f2dc", accent: "#3fe39a", onAccent: "#04170e", bar: "#14502f" } }
};
// A share style someone at `level` can use: theirs if it's open to them, else their theme's.
export const shareStyleFor = (id, level = 1) => SHARE_STYLES[id] && (!SHARE_STYLES[id].level || level >= SHARE_STYLES[id].level) ? id : "theme";
export const APP_ICONS = { mint: "Mint", white: "White", black: "Black" };
export const LANDINGS = { today: "Today", debates: "Debates", friends: "Friends" };
export const EXTRAS = [["yesterday", "Yesterday's verdict"], ["queue", "Tomorrow's queue"], ["archive", "Past questions"]];

export const DEFAULT_LOOK = {
  theme: "midnight", accent: "mint", card: "glass", density: "comfy", text: "default",
  haptics: true, sound: false, weekend: false, predict: true,
  landing: "today", scope: "world", extras: ["yesterday", "queue", "archive"], hidden: [],
  icon: "mint", share: "theme"
};
export function normalizeLook(l = {}){
  const o = { ...DEFAULT_LOOK, ...l };
  const pick = (k, set) => { if (!(o[k] in set)) o[k] = DEFAULT_LOOK[k]; };
  pick("theme", THEMES); pick("accent", ACCENTS); pick("card", CARD_STYLES); pick("density", DENSITIES); pick("text", TEXT_SIZES);
  pick("landing", LANDINGS); pick("icon", APP_ICONS); pick("share", SHARE_STYLES);
  // Since 2026-12-07 there's no card style or density to choose: everyone gets the default, text size stays.
  o.card = DEFAULT_LOOK.card; o.density = DEFAULT_LOOK.density;
  if (!["world", "country", "state", "city"].includes(o.scope)) o.scope = "world";
  const known = EXTRAS.map(e => e[0]);
  o.extras = [...new Set([...(Array.isArray(o.extras) ? o.extras : []).filter(x => known.includes(x)), ...known])];
  o.hidden = (Array.isArray(o.hidden) ? o.hidden : []).filter(x => known.includes(x));
  for (const k of ["haptics", "sound", "weekend", "predict"]) o[k] = !!o[k];
  delete o.calm; delete o.motion; delete o.counts;
  return o;
}

// The CSS variables (and <html> attributes) one look sets, on top of tokens.css.
export const DENSITY_SCALE = { comfy: 1, compact: .84 };
export function tokensFor(look){
  const l = normalizeLook(look), t = THEMES[l.theme], vars = {}, attrs = {}, k = t.tokens;
  for (const [name, v] of Object.entries(k)) if (name !== "g0" && name !== "g1") vars["--color-" + name] = v;
  if (k.surface){
    vars["--color-card"] = hexA(k.surface, .8); vars["--color-line"] = "rgba(255,255,255,.1)";
    vars["--gradient-page"] = "radial-gradient(120% 80% at 0% 0%," + k.g0 + " 0%,transparent 55%),radial-gradient(90% 70% at 100% 100%," + k.g1 + " 0%,transparent 60%),linear-gradient(170deg,var(--color-bg-2),var(--color-bg))";
  }
  attrs["data-theme"] = t.mode === "light" ? "light" : l.theme === "midnight" ? null : "dark";
  attrs["data-look"] = l.theme;
  // The accent, if it passes on this theme; otherwise mint, which every theme is checked with.
  let a = accentCheck(l.accent, l.theme), accent = l.accent;
  if (!a.ok){ a = accentCheck("mint", l.theme); accent = "mint"; }
  if (accent !== "mint" || l.theme !== "midnight"){
    vars["--color-accent"] = a.shade; vars["--color-accent-ink"] = a.shade; vars["--color-on-accent"] = a.onAccent;
    vars["--color-accent-tint"] = hexA(a.shade, t.mode === "light" ? .12 : .14); vars["--color-focus"] = a.shade;
    vars["--color-glow"] = hexA(a.shade, t.mode === "light" ? .12 : .16);
  }
  // Cards: glass (tokens.css), solid (no blur, no see-through) or outline (just the edge).
  if (l.card === "solid"){ vars["--color-card"] = k.surface || (t.mode === "light" ? "#ffffff" : MIDNIGHT.surface); vars["--blur-glass"] = "none"; }
  if (l.card === "outline"){ vars["--color-card"] = "transparent"; vars["--blur-glass"] = "none"; vars["--color-card-edge"] = t.mode === "light" ? "rgba(10,25,55,.28)" : "rgba(255,255,255,.26)"; }
  vars["--density"] = String(DENSITY_SCALE[l.density]);
  vars["--text-scale"] = String(TEXT_SIZES[l.text][1] / 100);
  attrs["data-card"] = l.card; attrs["data-density"] = l.density;
  // Calm mode and Reduce motion are Settings > Display's (Thread 1: es_calm, es_motion and the classes on <html>);
  // a look never turns them on or off.
  return { vars, attrs, classes: {} };
}
function hexA(h, a){ const [r, g, b] = hexRgb(h) || [0, 0, 0]; return `rgba(${r},${g},${b},${a})`; }
function mix(a, b, t){ const x = hexRgb(a), y = hexRgb(b); return "#" + x.map((c, i) => Math.round(c * t + y[i] * (1 - t)).toString(16).padStart(2, "0")).join(""); }

// Puts a look on the page at once, with no reload. Remembers the resulting tokens so the next visit's first paint
// has them (index.html's first script reads es_lookVars before anything shows).
let appliedVars = [];
export function applyLook(look, doc = globalThis.document){
  if (!doc) return;
  const { vars, attrs, classes } = tokensFor(look), h = doc.documentElement;
  for (const k of appliedVars) if (!(k in vars)) h.style.removeProperty(k);
  for (const [k, v] of Object.entries(vars)) h.style.setProperty(k, v);
  appliedVars = Object.keys(vars);
  for (const [k, v] of Object.entries(attrs)) if (v == null) h.removeAttribute(k); else h.setAttribute(k, v);
  for (const [c, on] of Object.entries(classes)) h.classList.toggle(c, on);
  try{
    localStorage.setItem("es_lookVars", JSON.stringify({ vars, attrs, classes }));
  }catch{}
  const meta = doc.querySelector('meta[name="theme-color"]'); if (meta) meta.content = vars["--color-bg"] || (attrs["data-theme"] === "light" ? "#eef2f8" : "#07101f");
}
export const reducedMotion = () => (globalThis.document && document.documentElement.classList.contains("reduce-motion")) ||
  !!(globalThis.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);
