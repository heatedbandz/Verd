// The avatar builder: a shape, a colour, an expression and one small accessory, drawn as a tiny SVG.
// No photo is ever needed. Some pieces open with levels or badges (rewards.js); none can be bought.

export const SHAPES = {
  circle:   '<circle cx="32" cy="32" r="30"/>',
  squircle: '<path d="M32 2c22 0 30 8 30 30s-8 30-30 30S2 54 2 32 10 2 32 2z"/>',
  blob:     '<path d="M33 3c15 1 28 11 28 28 0 16-11 30-29 30C15 61 3 49 3 33 3 15 17 2 33 3z"/>',
  hex:      '<path d="M32 2l26 15v30L32 62 6 47V17z"/>'
};
export const COLORS = ["#2bd98a", "#5ab8ff", "#b39dff", "#ff8a7a", "#f5c451", "#7c8db0", "#ff92bd", "#b9e85a", "#c9d6ea", "#3b3b3b"];
export const EYES = {
  dots:  '<circle cx="23" cy="28" r="3.2"/><circle cx="41" cy="28" r="3.2"/>',
  happy: '<path d="M19 29q4-5 8 0M37 29q4-5 8 0" fill="none" stroke-width="3" stroke-linecap="round"/>',
  wink:  '<circle cx="23" cy="28" r="3.2"/><path d="M37 29h8" stroke-width="3" stroke-linecap="round"/>',
  wide:  '<circle cx="23" cy="28" r="4.6"/><circle cx="41" cy="28" r="4.6"/>',
  stars: '<path d="M23 22l1.8 3.9 4.2.5-3.1 2.9.8 4.2-3.7-2.1-3.7 2.1.8-4.2-3.1-2.9 4.2-.5zM41 22l1.8 3.9 4.2.5-3.1 2.9.8 4.2-3.7-2.1-3.7 2.1.8-4.2-3.1-2.9 4.2-.5z"/>',
  hearts: '<path d="M23 33l-5.2-5a3 3 0 0 1 5.2-3.2 3 3 0 0 1 5.2 3.2zM41 33l-5.2-5a3 3 0 0 1 5.2-3.2 3 3 0 0 1 5.2 3.2z"/>'
};
export const MOUTHS = {
  smile: '<path d="M22 40q10 9 20 0" fill="none" stroke-width="3.2" stroke-linecap="round"/>',
  grin:  '<path d="M21 38h22q-1 10-11 10T21 38z"/>',
  calm:  '<path d="M25 42h14" stroke-width="3.2" stroke-linecap="round"/>',
  wow:   '<ellipse cx="32" cy="43" rx="4.5" ry="5.5"/>',
  smirk: '<path d="M24 43q9 2 16-5" fill="none" stroke-width="3.2" stroke-linecap="round"/>',
  tongue: '<path d="M22 40q10 9 20 0" fill="none" stroke-width="3.2" stroke-linecap="round"/><path d="M33 44h6v3a3 3 0 0 1-6 0z"/>'
};
// Accessories, and what opens each (nothing, a level, or a badge).
export const EXTRAS = {
  none:   { name: "None", svg: "" },
  freckles: { name: "Freckles", svg: '<g opacity=".55"><circle cx="18" cy="36" r="1.4"/><circle cx="22" cy="38" r="1.4"/><circle cx="46" cy="36" r="1.4"/><circle cx="42" cy="38" r="1.4"/></g>' },
  shades: { name: "Shades", level: 2, svg: '<path d="M14 24h36v4c0 5-4 7-8 7s-7-3-7-7h-6c0 4-3 7-7 7s-8-2-8-7z"/>' },
  cap:    { name: "Cap", level: 6, svg: '<path d="M10 16q22-18 44 0v4H10z"/><path d="M40 18h18v4H40z"/>' },
  phones: { name: "Headphones", badge: "streak", svg: '<path d="M8 34a24 24 0 0 1 48 0" fill="none" stroke-width="4"/><rect x="4" y="30" width="9" height="14" rx="4"/><rect x="51" y="30" width="9" height="14" rx="4"/>' },
  star:   { name: "Oracle star", badge: "oracle", svg: '<path d="M52 4l3 7 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z"/>' },
  leaf:   { name: "Olive leaf", badge: "peacemaker", svg: '<path d="M6 12c10-4 18 0 20 8-10 3-18 0-20-8z"/>' },
  crown:  { name: "Crown", level: 12, svg: '<path d="M18 14l5-10 9 8 9-8 5 10z"/>' },
  halo:   { name: "Halo", level: 20, svg: '<ellipse cx="32" cy="6" rx="14" ry="3.5" fill="none" stroke-width="3"/>' },
  bow:    { name: "Bow", level: 22, svg: '<path d="M32 10l-12-7v14zM32 10l12-7v14z"/><circle cx="32" cy="10" r="3"/>' },
  antenna:{ name: "Antenna", level: 28, svg: '<path d="M32 3v10" fill="none" stroke-width="2.5"/><circle cx="32" cy="3" r="3"/>' }
};
// The other pieces that open with levels (rewards.js LEVEL_REWARDS): part -> id -> level. Colours go by their index.
export const LOCKS = { shape: { hex: 13, blob: 24 }, eyes: { stars: 16, hearts: 29 }, mouth: { tongue: 21 }, color: { 8: 18, 9: 26 } };
export const partOpen = (part, id, level = 1) => { const L = LOCKS[part] && LOCKS[part][id]; return !L || level >= L; };
export const DEFAULT_AVATAR = { shape: "circle", color: 0, eyes: "dots", mouth: "smile", extra: "none" };

// Whether a piece is open to someone at `level` with these earned badge ids.
export function pieceOpen(extraId, level, badges = []){
  const x = EXTRAS[extraId]; if (!x) return false;
  if (x.level) return level >= x.level;
  if (x.badge) return badges.includes(x.badge);
  return true;
}
export function normalizeAvatar(a = {}, level = 1, badges = []){
  const o = { ...DEFAULT_AVATAR, ...a };
  if (!(o.shape in SHAPES) || !partOpen("shape", o.shape, level)) o.shape = DEFAULT_AVATAR.shape;
  if (!(o.eyes in EYES) || !partOpen("eyes", o.eyes, level)) o.eyes = DEFAULT_AVATAR.eyes;
  if (!(o.mouth in MOUTHS) || !partOpen("mouth", o.mouth, level)) o.mouth = DEFAULT_AVATAR.mouth;
  o.color = Number.isInteger(o.color) && o.color >= 0 && o.color < COLORS.length && partOpen("color", String(o.color), level) ? o.color : 0;
  if (!pieceOpen(o.extra, level, badges)) o.extra = "none";
  return o;
}
// The face colour that reads on the background: dark ink on light colours, white on the dark one.
const inkOn = hex => { const n = parseInt(hex.slice(1), 16), l = (.299 * (n >> 16 & 255) + .587 * (n >> 8 & 255) + .114 * (n & 255)) / 255; return l > .45 ? "#0f100e" : "#ffffff"; };
export function avatarSvg(a, label = ""){
  const o = { ...DEFAULT_AVATAR, ...a }, bg = COLORS[o.color] || COLORS[0], ink = inkOn(bg);
  const x = EXTRAS[o.extra] || EXTRAS.none;
  return '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg"' + (label ? ' role="img" aria-label="' + label.replace(/"/g, "") + '"' : ' aria-hidden="true"') + '>' +
    '<g fill="' + bg + '">' + (SHAPES[o.shape] || SHAPES.circle) + '</g>' +
    '<g fill="' + ink + '" stroke="' + ink + '">' + (EYES[o.eyes] || "") + (MOUTHS[o.mouth] || "") + '</g>' +
    '<g fill="' + ink + '" stroke="' + ink + '">' + x.svg + '</g></svg>';
}
