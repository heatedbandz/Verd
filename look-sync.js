// Your look, kept on this phone (es_look) and on your account (save_settings), so a new phone starts with it. Small on
// purpose: thread3.js loads it at start to put the account's look on the page; Settings (settings-look.js) changes it.
//
// Changing it never reloads anything: applyLook (theme.js) only sets tokens.css names on <html>, and remembers them so
// the next visit's first paint has them (index.html's first script).
import { store, toast } from "./util.js";
import { normalizeLook, applyLook } from "./theme.js";

export const localLook = () => normalizeLook(store.get("look", {}) || {});

let saveTimer = 0, pending = {};
const live = ctx => ctx && ctx.backend && ctx.backend.mode === "live";
// Several changes in a row are sent as one, half a second after the last.
export function persist(ctx, patch){
  Object.assign(pending, patch);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const body = pending; pending = {};
    if (!live(ctx) || !ctx.backend.signedIn()){ store.set("lookUnsynced", true); return; }
    try{ await ctx.backend.rpc("save_settings", { s: body }, true); store.set("lookUnsynced", false); }
    catch{ store.set("lookUnsynced", true); toast("Saved on this phone. It reaches your account next time."); }
  }, 500);
}

// Change the look: on the page at once, on this phone, and on the account.
export function setLook(ctx, patch){
  const look = normalizeLook({ ...localLook(), ...patch });
  store.set("look", look); applyLook(look);
  if ("icon" in patch) applyIcon(look.icon);
  const extra = {};
  for (const k of ["weekend", "landing"]) if (k in patch) extra[k] = look[k];
  persist(ctx, { look, ...extra });
  try{ dispatchEvent(new CustomEvent("verd:look", { detail: look })); }catch{}
  return look;
}

// At start: the account's look wins over this phone's, unless this phone has changes the account hasn't had yet.
export async function syncLook(ctx){
  const here = localLook();
  if (here.icon !== "mint") applyIcon(here.icon);
  if (!live(ctx) || !ctx.backend.signedIn()) return;
  try{
    const s = await ctx.backend.rpc("my_settings", {}, true);
    store.set("profileLook", { pinned: s.pinned || [], accent: s.accent || null, avatar: s.avatar || {} });
    store.set("notify", s.notify || {});
    watchCalm(ctx, s.calm);
    if (store.get("lookUnsynced", false)){ persist(ctx, { look: here, weekend: here.weekend, landing: here.landing }); return; }
    if (s.look && Object.keys(s.look).length){
      const look = normalizeLook({ ...s.look, weekend: s.weekend ?? s.look.weekend });
      if (JSON.stringify(look) !== JSON.stringify(here)){ store.set("look", look); applyLook(look); applyIcon(look.icon); try{ dispatchEvent(new CustomEvent("verd:look", { detail: look })); }catch{} }
    }
  }catch{}
}

// Calm mode is Settings > Display's (es_calm and the calm class on <html>). The account keeps a copy, so notifications
// follow it (only what friends ask you) and a new phone starts calm: watch the class and send changes.
let watching = false;
function watchCalm(ctx, onAccount){
  const h = document.documentElement, now = () => h.classList.contains("calm");
  if (onAccount && !now() && store.get("calm", null) == null){ store.set("calm", true); h.classList.add("calm"); }
  else if (!!onAccount !== now()) persist(ctx, { calm: now() });
  if (watching) return; watching = true;
  let was = now();
  new MutationObserver(() => {
    if (now() === was) return; was = now();
    persist(ctx, { calm: was });
    try{ dispatchEvent(new CustomEvent("verd:look", { detail: { ...localLook(), calm: was } })); }catch{}
  }).observe(h, { attributes: true, attributeFilter: ["class"] });
}

// The alternate app icons. The tab's icon changes now; the home-screen icon is the one in place when Verd is added to
// the home screen (iPhone: apple-touch-icon; Android: the manifest's icons). Drawn by tools/make-icons.mjs.
export const ICON_COLORS = { mint: ["#0b0b0b", "#fbfbf9", "#2bd98a"], white: ["#fbfbf9", "#0b0b0b", "#14a866"], black: ["#000000", "#2bd98a", "#fbfbf9"] };
export function applyIcon(id, doc = globalThis.document){
  if (!doc) return;
  const name = ICON_COLORS[id] ? id : "mint", [bg, ink, dot] = ICON_COLORS[name], suffix = name === "mint" ? "" : "-" + name;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="' + bg + '"/><path d="M8 10l6.2 13h1.6L22 10" fill="none" stroke="' + ink + '" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/><circle cx="25" cy="22" r="2.4" fill="' + dot + '"/></svg>';
  const set = (sel, href) => { const l = doc.querySelector(sel); if (l) l.setAttribute("href", href); };
  set('link[rel="icon"]', "data:image/svg+xml," + encodeURIComponent(svg));
  set('link[rel="apple-touch-icon"]', "icons/apple-touch-icon" + suffix + ".png");
  set('link[rel="manifest"]', "manifest" + suffix + ".webmanifest");
}
