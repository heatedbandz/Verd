// Small things every screen uses: finding and making elements, this browser's storage, the toast, haptics, motion.

export const $ = id => document.getElementById(id);
export function el(tag, cls, text){ const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

// This browser's own storage. Every key starts with es_ (from Verd's first name, Earth Says). Reads and writes never
// throw: a private window or blocked storage just remembers nothing.
export const store = {
  get(k, d){ try{ const v = localStorage.getItem("es_" + k); return v == null ? d : JSON.parse(v); }catch{ return d; } },
  set(k, v){ try{ if (v === null || v === undefined) localStorage.removeItem("es_" + k); else localStorage.setItem("es_" + k, JSON.stringify(v)); }catch{} }
};

// One line at the top of the screen for a moment. Read out by screen readers (role=status).
export function toast(msg, ms = 2600){
  const t = $("toast"); if (!t) return; toast.at = Date.now();
  t.textContent = msg; t.hidden = false;
  requestAnimationFrame(() => t.classList.add("show"));
  clearTimeout(toast.h); toast.h = setTimeout(() => { t.classList.remove("show"); setTimeout(() => { if (!t.classList.contains("show")) t.hidden = true; }, 260); }, ms);
}

// Reduce Motion: the system's setting, or Verd's own (Settings).
export const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.classList.contains("reduce-motion");
// Let the browser paint the tap first, then do the work (keeps every tap well under 100 ms).
export const afterPaint = fn => requestAnimationFrame(() => setTimeout(fn, 0));
export const idle = (fn, timeout = 2000) => "requestIdleCallback" in window ? requestIdleCallback(fn, { timeout }) : setTimeout(fn, 600);

// Haptics where the phone has them: a light tick on a vote, a firmer one when something lands. Never on scroll.
// iPhone (iOS 18+): a hidden switch toggled from a tap gives Safari's own haptic tick. Android: the Vibration API.
const iosTick = (() => {
  try{
    const l = document.createElement("label"); l.setAttribute("aria-hidden", "true");
    l.style.cssText = "position:fixed;left:-20px;top:0;width:1px;height:1px;opacity:0;overflow:hidden;pointer-events:none";
    const i = document.createElement("input"); i.type = "checkbox"; i.setAttribute("switch", ""); i.tabIndex = -1;
    l.appendChild(i); (document.body || document.documentElement).appendChild(l); return () => l.click();
  }catch{ return () => {}; }
})();
// Off when the look you picked says so (Thread 3's settings: es_look.haptics === false).
const buzz = (ms, ticks) => { try{ if ((store.get("look", null) || {}).haptics === false) return; if (navigator.vibrate) navigator.vibrate(ms); else ticks.forEach(t => t ? setTimeout(iosTick, t) : iosTick()); }catch{} };
export const haptics = { light: () => buzz(10, [0]), success: () => buzz(20, [0, 90]) };

// Counts up with an ease-out and always lands on the real number. No tween with Reduce Motion.
export function countUp(e, to, suffix = "", ms = 560){
  if (calm() || !to){ e.textContent = to + suffix; return; }
  const t0 = performance.now();
  const step = now => { const k = Math.min(1, (now - t0) / ms); e.textContent = (k < 1 ? Math.round(to * (1 - Math.pow(1 - k, 3))) : to) + suffix; if (k < 1) requestAnimationFrame(step); };
  e.textContent = "0" + suffix; requestAnimationFrame(step);
}

// will-change only while something moves, then taken off again.
export function moving(e, ms){ e.style.willChange = "transform, opacity"; setTimeout(() => { e.style.willChange = ""; }, ms + 50); }

export const pluralize = (n, one, many) => n.toLocaleString("en-US") + " " + (n === 1 ? one : many);

// Line icons, one set for everything (24px grid, 1.9 stroke, round caps). No emoji as icons.
const P = {
  today: '<path d="M12 3v2M12 19v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M3 12h2M19 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4"/><circle cx="12" cy="12" r="4"/>',
  debates: '<path d="M4 6h10v7H8l-4 3z"/><path d="M14 9h6v7l-3-2h-5v-2"/>',
  friends: '<circle cx="9" cy="8" r="3.2"/><path d="M3 19c.8-3.4 3.2-5 6-5s5.2 1.6 6 5"/><path d="M15.5 5.2a3 3 0 0 1 0 5.6M17.5 14.3c1.7.6 3 2.2 3.5 4.7"/>',
  me: '<circle cx="12" cy="8" r="4"/><path d="M4 20c1.5-4 4.5-6 8-6s6.5 2 8 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  photo: '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><circle cx="9" cy="10" r="1.8"/><path d="M20.5 15.5l-5-5-8.5 8.5"/>',
  share: '<path d="M12 15V4M8 8l4-4 4 4M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/>',
  comment: '<path d="M5 5h14a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 17h-7l-4.5 3.5V17H5a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 5 5z"/><path d="M8 9.5h8M8 12.8h5"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/>',
  ask: '<path d="M20 12a8 8 0 0 1-11.8 7L4 20l1-4.2A8 8 0 1 1 20 12z"/><path d="M9.5 10a2.5 2.5 0 1 1 3.3 2.4c-.5.2-.8.6-.8 1.1V14M12 16.8v.2"/>',
  more: '<circle cx="5.5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="18.5" cy="12" r="1.4"/>',
  save: '<path d="M12 4v11M8 11l4 4 4-4M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/>',
  flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  flame: '<path d="M12 3c0 4 5 6 5 11a5 5 0 0 1-10 0c0-3 2-4.5 3-6.5.5 2 1.5 3 2.5 3.5C12.5 8.5 11.5 6 12 3z"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.4 3.6 5.2 3.6 8.5s-1.1 6.1-3.6 8.5c-2.5-2.4-3.6-5.2-3.6-8.5S9.5 5.9 12 3.5z"/>',
  pin: '<path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  chevron: '<path d="M6 9l6 6 6-6"/>',
  right: '<path d="M9 6l6 6-6 6"/>',
  left: '<path d="M15 5l-7 7 7 7"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  calendar: '<rect x="4" y="5" width="16" height="15" rx="2.5"/><path d="M4 10h16M9 3v4M15 3v4"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
  archive: '<rect x="3.5" y="4" width="17" height="5" rx="1.5"/><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  qr: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><path d="M14 14h2v2h-2zM18 18h2v2h-2zM14 18v2M18 14h2"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 20c1.5-4 4.5-6 8-6s6.5 2 8 6"/>',
  offline: '<path d="M3 3l18 18M8.5 16.4a5 5 0 0 1 7 0M5 12.9a10 10 0 0 1 4-2.4M19 12.9a10 10 0 0 0-2.6-1.8M1.8 9.4a15 15 0 0 1 4.4-2.8M12 20h.01"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8h.01"/>',
  keyboard: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10h.01M11 10h.01M15 10h.01M7 14h10"/>',
  fix: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M14 6l4 4"/>',
  // Topics, one line icon each
  school: '<path d="M3 9l9-5 9 5-9 5z"/><path d="M7 11.5V16c0 1.5 2.2 3 5 3s5-1.5 5-3v-4.5"/>',
  food: '<path d="M6 3v8a2 2 0 0 0 2 2v8M10 3v8a2 2 0 0 1-2 2M8 3v6M16 21V3c2.2 1.5 3 4 3 7s-1.3 4-3 4"/>',
  style: '<path d="M8 4l4 2 4-2 4 4-3 3v9H7v-9L4 8z"/>',
  dating: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
  sports: '<circle cx="12" cy="12" r="8.5"/><path d="M5.5 6.5c3 1.7 4.5 3.5 6.5 5.5s3.8 3.5 6.5 5.5M18.5 6.5c-3 1.7-4.5 3.5-6.5 5.5"/>',
  music: '<path d="M9 18V6l10-2v12"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="16" r="2"/>',
  money: '<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 9v.01M18 15v.01"/>',
  tech: '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 18h2"/>',
  rather: '<path d="M8 4L4 8l4 4M4 8h11M16 12l4 4-4 4M20 16H9"/>',
  takes: '<path d="M12 3c0 4 5 6 5 11a5 5 0 0 1-10 0c0-3 2-4.5 3-6.5.5 2 1.5 3 2.5 3.5C12.5 8.5 11.5 6 12 3z"/>',
  future: '<path d="M12 3c3 2 5 5.5 5 9.5l-2.5 3h-5L7 12.5C7 8.5 9 5 12 3z"/><circle cx="12" cy="10" r="1.6"/><path d="M9.5 18.5L8 21M14.5 18.5L16 21"/>',
  life: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/>'
};
export const icon = (name, label) => '<svg class="i" viewBox="0 0 24 24"' + (label ? ' role="img" aria-label="' + label + '"' : ' aria-hidden="true"') + '>' + (P[name] || P.info) + '</svg>';
export const iconEl = (name, cls) => { const s = el("span", "ic" + (cls ? " " + cls : "")); s.innerHTML = icon(name); return s; };
export const HAS_ICON = name => name in P;
