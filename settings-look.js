// Settings, with Thread 3 on: the look (theme, accent, cards, density, text size, share cards, app icon), your avatar
// and profile (title, pinned badges, profile accent), the home layout, the feel (haptics, sound, motion, vote counts,
// calm mode, weekend mode, Predict), and notifications. Each is a Settings section (router.js registerSettingsSection);
// this file loads the first time Settings opens.
//
// Everything changes the page at once, with no reload, because it only sets tokens.css names (theme.js applyLook).
// It's kept on this phone (es_look) and, once there's an account, on the account (save_settings), so a new phone
// starts with your look. Everything is earned by playing; nothing is for sale.
import "./rewards.css";
import { el, icon, toast, store } from "./util.js";
import { THEMES, ACCENTS, accentCheck, CARD_STYLES, DENSITIES, TEXT_SIZES, SHARE_STYLES, APP_ICONS, LANDINGS, EXTRAS as HOME_EXTRAS,
  modeOf, shareStyleFor } from "./theme.js";
import { SHAPES, COLORS, EYES, MOUTHS, EXTRAS, LOCKS, partOpen, normalizeAvatar, avatarSvg, pieceOpen } from "./avatar.js";
import { CATEGORIES, normalize as normalizeNotify, CAP_MAX } from "./notify.js";
import { stats } from "./me-rewards.js";
import { metric } from "./metrics.js";
import { flag } from "./flags.js";

import { localLook, setLook, persist } from "./look-sync.js";
export { localLook, setLook };

const seg = (options, value, on, opts = {}) => {
  const w = el("div", "st-seg"); w.setAttribute("role", "group"); if (opts.label) w.setAttribute("aria-label", opts.label);
  for (const [id, name, disabled, why] of options){
    const b = el("button", "", name); b.type = "button"; b.setAttribute("aria-pressed", String(id === value));
    if (disabled){ b.disabled = true; if (why) b.title = why; }
    b.onclick = () => { w.querySelectorAll("button").forEach(x => x.setAttribute("aria-pressed", String(x === b))); on(id); };
    w.append(b);
  }
  return w;
};
const group = (title, ...kids) => { const g = el("div", "st-group"); g.append(el("p", "st-label", title), ...kids.filter(Boolean)); return g; };
const toggle = (title, sub, checked, on, disabled) => {
  const r = el("label", "st-row"), t = el("span"), i = el("input"); i.type = "checkbox"; i.checked = !!checked; i.disabled = !!disabled; i.onchange = () => on(i.checked);
  t.append(el("b", "", title)); if (sub) t.append(el("small", "", sub)); r.append(t, i); return r;
};
const levelOf = s => (s && s.level) || 1;
const badgesOf = s => (s && s.badges || []).filter(b => b.earned).map(b => b.family);

// ---------- Look ----------
export async function renderLook(root, ctx){
  const s = await stats(ctx), level = levelOf(s), badges = badgesOf(s);
  const draw = () => {
    const l = localLook(), box = el("div", "st-group");
    // Themes, with the ones still to earn showing the level that opens them.
    const sw = el("div", "st-swatches");
    for (const [id, t] of Object.entries(THEMES)){
      const locked = t.level && level < t.level, b = el("button", "st-theme"); b.type = "button";
      const prev = el("i"); const tk = t.tokens || {}, base = t.base || {};
      prev.style.background = "linear-gradient(135deg," + (tk.bg || base.bg || "#07101f") + "," + (tk["surface-2"] || base["surface-2"] || "#172a52") + ")";
      b.append(prev, el("span", "", t.name), el("small", "", locked ? "Level " + t.level : t.mode === "light" ? "Light" : "Dark"));
      b.setAttribute("aria-pressed", String(l.theme === id)); b.disabled = !!locked;
      b.setAttribute("aria-label", t.name + (locked ? ", opens at level " + t.level : ""));
      b.onclick = () => { const a = accentCheck(l.accent, id); setLook(ctx, { theme: id }); if (!a.ok) toast(ACCENTS[l.accent].name + " is too hard to read on " + t.name + ", so it's mint for now."); draw2(); };
      sw.append(b);
    }
    // Accents: refused on the themes they can't be read on, with why.
    const dots = el("div", "st-dots");
    for (const [id, a] of Object.entries(ACCENTS)){
      const chk = accentCheck(id, l.theme), locked = a.level && level < a.level;
      const b = el("button", "st-dot"); b.type = "button"; b.style.background = a[modeOf(l.theme)];
      b.setAttribute("aria-pressed", String(l.accent === id)); b.disabled = !chk.ok || !!locked;
      b.setAttribute("aria-label", a.name + (locked ? ", opens at level " + a.level : !chk.ok ? ", " + chk.why.toLowerCase() : ""));
      b.title = locked ? "Level " + a.level : chk.ok ? a.name : chk.why;
      if (l.accent === id) b.innerHTML = icon("check");
      b.onclick = () => { setLook(ctx, { accent: id }); draw2(); };
      dots.append(b);
    }
    const refused = Object.entries(ACCENTS).filter(([id]) => !accentCheck(id, l.theme).ok).map(([, a]) => a.name);
    box.append(group("Theme", sw),
      group("Accent", dots, refused.length ? el("p", "rw-faint", refused.join(", ") + (refused.length === 1 ? " is" : " are") + " too hard to read on " + THEMES[l.theme].name + ".") : null),
      group("Cards", seg(Object.entries(CARD_STYLES).map(([k, v]) => [k, v]), l.card, v => setLook(ctx, { card: v }))),
      group("Density", seg(Object.entries(DENSITIES).map(([k, v]) => [k, v]), l.density, v => setLook(ctx, { density: v }))),
      group("Text size", seg(Object.entries(TEXT_SIZES).map(([k, v]) => [k, v[0]]), l.text, v => setLook(ctx, { text: v }))),
      group("Share cards", seg(Object.entries(SHARE_STYLES).map(([k, v]) => [k, v.level && level < v.level ? v.name + " · Level " + v.level : v.name, !!(v.level && level < v.level), v.level ? "Opens at level " + v.level : ""]), shareStyleFor(l.share, level), v => setLook(ctx, { share: v }))),
      group("App icon", seg(Object.entries(APP_ICONS).map(([k, v]) => [k, v]), l.icon, v => { setLook(ctx, { icon: v }); toast("The tab shows it now. Your home screen shows it the next time you add Verd there."); })));
    return box;
  };
  const draw2 = () => root.replaceChildren(draw());
  draw2();
}

// ---------- Avatar and profile ----------
export async function renderAvatar(root, ctx){
  const s = await stats(ctx), level = levelOf(s), badges = badgesOf(s);
  let settings = null;
  try{ if (ctx.backend.mode === "live" && ctx.backend.signedIn()) settings = await ctx.backend.rpc("my_settings", {}, true); }catch{}
  let av = normalizeAvatar((settings && settings.avatar) || (store.get("profileLook", {}) || {}).avatar || {}, level, badges);
  let account = null; try{ account = await ctx.backend.account(); }catch{}
  const draw = () => {
    const box = el("div", "st-group"), top = el("div", "st-avatar"), f = el("span", "st-face"); f.innerHTML = avatarSvg(av, "Your avatar");
    const save = el("button", "btn btn-primary", "Save avatar"); save.type = "button";
    save.onclick = async () => {
      store.set("profileLook", { ...(store.get("profileLook", {}) || {}), avatar: av });
      if (ctx.backend.mode !== "live"){ toast("Saved on this phone."); return; }
      try{ await ctx.backend.ensureSession(); await ctx.backend.rpc("save_settings", { s: { avatar: av } }, true); toast("Saved. Friends see it next to your name."); }catch(e){ toast("Couldn't save. Try again."); }
    };
    top.append(f, save); box.append(top);
    // Shapes, eyes and mouths: the ones still to earn say the level that opens them.
    const NAMES = { hex: "Hexagon", tongue: "Cheeky", stars: "Starry" };
    const pick = (name, set, key) => group(name, seg(Object.keys(set).map(k => {
      const open = partOpen(key, k, level), nm = NAMES[k] || k[0].toUpperCase() + k.slice(1);
      return [k, open ? nm : nm + " · Level " + LOCKS[key][k], !open, open ? "" : "Opens at level " + LOCKS[key][k]];
    }), av[key], v => { av = { ...av, [key]: v }; draw2(); }));
    box.append(pick("Shape", SHAPES, "shape"), pick("Eyes", EYES, "eyes"), pick("Mouth", MOUTHS, "mouth"));
    const colors = el("div", "st-dots"), CNAMES = ["Mint", "Sky", "Lilac", "Coral", "Sun", "Slate", "Pink", "Lime", "Silver", "Charcoal"];
    COLORS.forEach((c, i) => {
      const open = partOpen("color", String(i), level), b = el("button", "st-dot"); b.type = "button"; b.style.background = c; b.disabled = !open;
      b.setAttribute("aria-label", (CNAMES[i] || "Colour " + (i + 1)) + (open ? "" : ", opens at level " + LOCKS.color[i]));
      b.title = open ? CNAMES[i] || "" : "Level " + LOCKS.color[i];
      b.setAttribute("aria-pressed", String(av.color === i)); if (av.color === i) b.innerHTML = icon("check");
      b.onclick = () => { av = { ...av, color: i }; draw2(); }; colors.append(b);
    });
    box.append(group("Colour", colors));
    box.append(group("Extra", seg(Object.entries(EXTRAS).map(([k, x]) => {
      const open = pieceOpen(k, level, badges);
      return [k, open ? x.name : x.name + " · " + (x.level ? "Level " + x.level : "badge"), !open, x.level ? "Opens at level " + x.level : x.badge ? "Opens with a badge" : ""];
    }), av.extra, v => { av = { ...av, extra: v }; draw2(); })));
    // Profile: title (Thread 1's picker has the ones anyone can pick; earned ones join it here), pinned badges.
    const earned = (settings && settings.titles) || [];
    const titleNames = { regular: "Regular", veteran: "Veteran", sage: "Sage", legend: "Legend", icon: "Icon", contrarian: "The Contrarian", crowd_pleaser: "The Crowd Pleaser",
      wildcard: "The Wildcard", moderate: "The Moderate", oracle: "Oracle", peacemaker: "Peacemaker", advisor: "Advisor", rare_take: "Rare Take",
      first_50: "First 50", top10_author: "Top 10 Author", question_writer: "Question Writer" };
    if (earned.length){
      const cur = account && account.title;
      box.append(group("Earned titles", seg(earned.map(t => [t, titleNames[t] || t]), cur, async v => {
        try{ await ctx.backend.rpc("set_profile", { bio: null, title: v }, true); toast("Your title is " + (titleNames[v] || v) + "."); }catch{ toast("Couldn't set that title. Try again."); }
      }), el("p", "rw-faint", "Earned by playing. The everyday titles are in your profile on Me.")));
    } else box.append(group("Earned titles", el("p", "rw-faint", "Level 4 earns the title Regular; badges and your opinion type earn more.")));
    const owned = (s && s.badges || []).filter(b => b.earned);
    if (owned.length){
      let pins = new Set((settings && settings.pinned) || []);
      const w = el("div", "st-seg");
      for (const b of owned){
        const x = el("button", "", b.name + (b.step > 1 ? " " + b.step : "")); x.type = "button"; x.setAttribute("aria-pressed", String(pins.has(b.id)));
        x.onclick = async () => {
          if (!pins.has(b.id) && pins.size >= 3){ toast("Up to 3 pinned badges."); return; }
          pins.has(b.id) ? pins.delete(b.id) : pins.add(b.id); x.setAttribute("aria-pressed", String(pins.has(b.id)));
          try{ await ctx.backend.rpc("save_settings", { s: { pinned: [...pins] } }, true); store.set("profileLook", { ...(store.get("profileLook", {}) || {}), pinned: [...pins] }); }catch{ toast("Couldn't save. Try again."); }
        };
        w.append(x);
      }
      box.append(group("Pinned badges (up to 3)", w));
    }
    const profAccent = (settings && settings.accent) || "mint";
    box.append(group("Profile accent", seg(Object.entries(ACCENTS).filter(([id, a]) => !a.level || level >= a.level).filter(([id]) => accentCheck(id, "midnight").ok).map(([k, a]) => [k, a.name]), profAccent,
      async v => { try{ await ctx.backend.rpc("save_settings", { s: { accent: v } }, true); }catch{ toast("Couldn't save. Try again."); } })));
    return box;
  };
  const draw2 = () => root.replaceChildren(draw());
  draw2();
}

// ---------- Home layout ----------
export function renderHome(root, ctx){
  const draw = () => {
    const l = localLook(), box = el("div", "st-group");
    const lands = Object.entries(LANDINGS).filter(([k]) => k === "today" || (k === "friends" ? flag("FEATURE_FRIENDS") : flag("FEATURE_DEBATES")));
    box.append(group("Open Verd on", seg(lands, l.landing, v => setLook(ctx, { landing: v }))));
    box.append(group("Results first shown for", seg([["world", "World"], ["country", "Country"], ["state", "State"], ["city", "City"]], l.scope, v => { setLook(ctx, { scope: v }); store.set("scope", v); })));
    // Below today's question: reorder or hide the extras.
    const order = el("div", "st-order"), list = l.extras;
    list.forEach((id, i) => {
      const name = (HOME_EXTRAS.find(e => e[0] === id) || [id, id])[1], hidden = l.hidden.includes(id);
      const row = el("div"), t = el("span", "", name + (hidden ? " (hidden)" : "")), arrows = el("span", "st-arrows");
      const up = el("button", "", "↑"), down = el("button", "", "↓"), hide = el("button", "", hidden ? "Show" : "Hide");
      up.type = down.type = hide.type = "button"; up.setAttribute("aria-label", "Move " + name + " up"); down.setAttribute("aria-label", "Move " + name + " down");
      up.disabled = i === 0; down.disabled = i === list.length - 1;
      const move = d => { const x = list.slice(); [x[i], x[i + d]] = [x[i + d], x[i]]; setLook(ctx, { extras: x }); root.replaceChildren(draw()); };
      up.onclick = () => move(-1); down.onclick = () => move(1);
      hide.onclick = () => { setLook(ctx, { hidden: hidden ? l.hidden.filter(x => x !== id) : [...l.hidden, id] }); root.replaceChildren(draw()); };
      arrows.append(up, down, hide); row.append(t, arrows); order.append(row);
    });
    box.append(group("Below today's question", order, el("p", "rw-faint", "The order of the extras under the verdict. The question and the verdict always come first.")));
    return box;
  };
  root.replaceChildren(draw());
}

// ---------- Feel ----------
export function renderFeel(root, ctx){
  const l = localLook(), box = el("div", "st-group");
  box.append(toggle("Haptics", "A light tick when you answer, a firmer one when the verdict lands.", l.haptics, v => setLook(ctx, { haptics: v })));
  box.append(toggle("Sound", "A soft chime when the verdict lands. Off unless you turn it on.", l.sound, v => setLook(ctx, { sound: v })));
  box.append(toggle("Reduce motion", "No counting up, no sliding. Your phone's own setting turns this on too.", l.motion === "reduced", v => setLook(ctx, { motion: v ? "reduced" : "full" })));
  box.append(toggle("Predict the split", "Guess how everyone answered before the reveal. Close guesses earn XP.", l.predict !== false, v => setLook(ctx, { predict: v })));
  box.append(toggle("Calm mode", "Hides streaks, XP and badges, and keeps notifications to what friends ask you.", l.calm, v => setLook(ctx, { calm: v })));
  box.append(toggle("Weekend mode", "Saturdays and Sundays don't count for your streak: answer weekdays only.", l.weekend, v => setLook(ctx, { weekend: v })));
  root.replaceChildren(box);
}

// ---------- Notifications ----------
const VAPID = (() => { try{ return import.meta.env.VITE_VAPID_PUBLIC_KEY || ""; }catch{ return ""; } })();
export async function renderNotify(root, ctx){
  let n = normalizeNotify(store.get("notify", {}) || {});
  try{ if (ctx.backend.mode === "live" && ctx.backend.signedIn()){ const s = await ctx.backend.rpc("my_settings", {}, true); n = normalizeNotify(s.notify || {}); store.set("notify", n); } }catch{}
  const save = patch => { n = normalizeNotify({ ...n, ...patch }); store.set("notify", n); persist(ctx, { notify: n }); };
  const box = el("div", "st-group");
  const canPush = "serviceWorker" in navigator && "PushManager" in window && !!VAPID;
  box.append(toggle("Push notifications", canPush ? "Off until you turn it on. Even then, never more than you choose below." : "Your phone gets them once Verd's push sender is switched on. Everything still shows in Verd itself.",
    n.push, async v => {
      if (!v){ save({ push: false }); try{ const reg = await navigator.serviceWorker.ready, sub = await reg.pushManager.getSubscription(); if (sub){ await ctx.backend.rpc("push_unsubscribe", { endpoint: sub.endpoint }, true); await sub.unsubscribe(); } }catch{} return; }
      try{
        if ((await Notification.requestPermission()) !== "granted"){ toast("Notifications are blocked for Verd in your browser settings."); return; }
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlKey(VAPID) });
        const j = sub.toJSON();
        await ctx.backend.ensureSession();
        await ctx.backend.rpc("push_subscribe", { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth_key: j.keys.auth }, true);
        save({ push: true }); metric("push_opt_in");
        toast("On. At most " + n.cap + " a day, never in your quiet hours.");
      }catch{ toast("Couldn't turn notifications on here. Try again later."); }
    }, !canPush));
  box.append(group("At most, each day", seg(Array.from({ length: CAP_MAX + 1 }, (_, i) => [i, i === 0 ? "None" : String(i)]), n.cap, v => save({ cap: v }))));
  for (const [id, name, sub] of CATEGORIES) box.append(toggle(name, sub, n.categories[id], v => save({ categories: { ...n.categories, [id]: v } })));
  box.append(toggle("Nudges from friends", "“Maya wants your take”, one a day from each friend at most.", n.nudges, v => save({ nudges: v })));
  const hours = (val, on, label) => { const s = el("select"); s.setAttribute("aria-label", label); for (let h = 0; h < 24; h++){ const o = el("option", "", new Date(2026, 0, 1, h).toLocaleTimeString([], { hour: "numeric" })); o.value = String(h); if (h === val) o.selected = true; s.append(o); } s.onchange = () => on(+s.value); return s; };
  const q = el("div", "st-row"), qt = el("span"); qt.append(el("b", "", "Quiet hours"), el("small", "", "Nothing arrives between these hours."));
  const qs = el("span"); qs.append(hours(n.quiet.from, v => save({ quiet: { ...n.quiet, from: v } }), "Quiet from"), " to ", hours(n.quiet.to, v => save({ quiet: { ...n.quiet, to: v } }), "Quiet until"));
  q.append(qt, qs); box.append(q);
  const d = el("div", "st-row"), dt = el("span"); dt.append(el("b", "", "Daily question at"), el("small", "", "The earliest the daily reminder comes."));
  d.append(dt, hours(n.hour, v => save({ hour: v }), "Daily question hour")); box.append(d);
  box.append(el("p", "rw-faint", "Several things at once arrive as one. If pushes go unopened 3 days running, Verd stops sending until you're back. Muted friends never reach you. Calm mode keeps only what friends ask you."));
  try{ persist(ctx, { tz: Intl.DateTimeFormat().resolvedOptions().timeZone }); }catch{}
  root.replaceChildren(box);
}
function urlKey(b64){
  const pad = "=".repeat((4 - b64.length % 4) % 4), raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
