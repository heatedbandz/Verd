// Today, with Thread 3 on: Predict the split before the reveal, the verdict's texture after it (rare take, majority
// glow, an optional sound), and the XP chip in the top bar. Loaded when it's first needed (thread3.js).
//
// Predict: after you tap your answer, before the reveal, you guess what share of everyone picked the same. It's saved
// before your vote reaches the database, can't be changed, and is scored against the day's FINAL split when the day
// closes (so nobody can wait and copy the live number): within 3 points is a Mind reader (+25 XP), within 10 +10.
import { loadCss } from "./load-css.js";
import { el, store, haptics, toast } from "./util.js";
import { verdictFlair, levelFor, levelStart, rewardsBetween, LEVEL_REWARDS } from "./rewards.js";
import { metric } from "./metrics.js";

const look = () => store.get("look", {}) || {};
export const styled = loadCss(new URL("./rewards.css", import.meta.url).href);

// Resolves when set or skipped. Never holds the reveal up for long: Skip is always there, and today.js gives up
// after 15 seconds anyway.
export function runPredict(slot, { day, choice, options }, ctx){
  if (!slot || !ctx || !ctx.backend || ctx.backend.mode !== "live" || look().predict === false) return Promise.resolve();
  if (store.get("predicted", null) === day) return Promise.resolve();
  return styled.then(() => new Promise(resolve => {
    const box = el("div", "pr"), label = options[choice] || "your answer";
    const h = el("p", "pr-h"); h.append("Before the reveal: what share of everyone picked ", el("b", "", label), "?");
    const val = el("output", "pr-val", "50%"), range = el("input", "pr-range");
    range.type = "range"; range.min = "0"; range.max = "100"; range.step = "1"; range.value = "50";
    range.setAttribute("aria-label", "Your guess, in percent"); range.setAttribute("aria-valuetext", "50 percent");
    range.oninput = () => { val.textContent = range.value + "%"; range.setAttribute("aria-valuetext", range.value + " percent"); if (+range.value % 10 === 0) haptics.light(); };
    const row = el("div", "pr-row"), skip = el("button", "btn btn-ghost", "Skip"), lock = el("button", "btn btn-primary", "Lock it in");
    skip.type = lock.type = "button";
    const done = () => { slot.classList.remove("pr-open"); resolve(); };
    skip.onclick = () => { store.set("predicted", day); slot.replaceChildren(); done(); };
    lock.onclick = async () => {
      const g = +range.value; lock.disabled = skip.disabled = true;
      try{ await ctx.backend.ensureSession(); await ctx.backend.rpc("set_prediction", { d: day, g, c: choice }, true); metric("predict_set", { ms: performance.now() }); }
      catch{ toast("Couldn't save your guess. Your answer still counts."); }
      store.set("predicted", day); store.set("prediction", { day, g, choice });
      slot.replaceChildren(lockedLine(g));
      done();
    };
    row.append(skip, lock);
    box.append(h, val, range, el("p", "pr-note", "Scored against the final split at midnight. Within 3 points: Mind reader, +25 XP."), row);
    slot.replaceChildren(box); slot.classList.add("pr-open");
    setTimeout(() => range.focus({ preventScroll: true }), 60);
  }));
}
function lockedLine(g, now){
  const p = el("p", "pr-locked");
  p.append("Your guess: ", el("b", "", g + "%"));
  if (now != null) p.append(" · right now: ", el("b", "", now + "%"));
  p.append(el("span", "", " Scored at midnight."));
  return p;
}

// After the reveal: rare take (under 15%), majority glow (over half), your guess next to the live number, an optional
// sound. Haptics already happen in today.js.
export async function texture({ day, read }){
  if (!read || !read.p) return;
  await styled;
  const m = store.get("myVotes", {})[day]; const choice = m ? m.choice : null;
  if (choice == null) return;
  const counts = read.counts || read.p, f = verdictFlair(counts, choice);
  const btn = document.querySelectorAll("#answers .ans")[choice];
  if (btn){ btn.classList.toggle("ans-majority", f.kind === "majority"); btn.classList.toggle("ans-rare", f.kind === "rare"); }
  const slot = document.getElementById("predictSlot");
  if (slot){
    const pr = store.get("prediction", null), bits = [];
    if (pr && pr.day === day) slot.replaceChildren(lockedLine(pr.g, read.p[choice]));
    if (f.kind === "rare"){ const r = el("p", "pr-rare"); r.append(el("span", "pr-tag", "Rare take"), " Only " + f.share + "% picked this."); bits.push(r); }
    if (bits.length) slot.append(...bits);
  }
  if (look().sound) chime(f.kind === "rare" ? 880 : 660);
}
let audio = null;
function chime(hz){
  try{
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    const o = audio.createOscillator(), g = audio.createGain();
    o.type = "sine"; o.frequency.value = hz; g.gain.setValueAtTime(.0001, audio.currentTime);
    g.gain.exponentialRampToValueAtTime(.08, audio.currentTime + .02); g.gain.exponentialRampToValueAtTime(.0001, audio.currentTime + .35);
    o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + .4);
  }catch{}
}

// ---------- The XP chip (#xpSlot in Today's top bar) ----------
let chipStats = null;
export async function xpChip(ctx, { after } = {}){
  const slot = document.getElementById("xpSlot");
  if (!slot || !ctx || !ctx.backend || ctx.backend.mode !== "live" || !ctx.backend.signedIn()) return;
  let s; try{ s = await ctx.backend.rpc("my_stats", {}, true); }catch{ return; }
  await styled;
  const before = chipStats; chipStats = s;
  const next = LEVEL_REWARDS[s.level + 1];
  store.set("statsLite", { xp: s.xp, level: s.level, next_level: s.next_level, streak: s.streak, freezes: s.freezes, next_reward: next ? next.label : null, t: Date.now() });
  slot.replaceChildren();
  const a = el("a", "xp-chip"); a.href = "/me#level"; a.dataset.route = "";
  a.setAttribute("aria-label", "Level " + s.level + ", " + s.xp + " XP");
  const span = (s.next_level || s.xp + 1) - s.level_start, k = Math.max(0, Math.min(1, (s.xp - s.level_start) / span));
  const ring = el("span", "xp-ring"); ring.style.setProperty("--k", String(k)); ring.append(el("b", "", String(s.level)));
  a.append(ring, el("span", "xp-num", s.xp + " XP"));
  slot.append(a);
  if (after && before && s.xp > before.xp){
    const plus = el("span", "xp-plus", "+" + (s.xp - before.xp)); a.append(plus); setTimeout(() => plus.remove(), 1800);
  }
  if (before && s.level > before.level){
    const got = rewardsBetween(before.level, s.level).map(r => r.label.replace(/^The /, "the ").replace(/^A /, "a ")).join(", ");
    toast("Level " + s.level + "!" + (got ? " You unlocked " + got + "." : ""), 4200);
    haptics.success();
  }
  const fresh = (s.badges || []).filter(b => b.fresh);
  if (fresh.length && before) toast("New badge: " + fresh.map(b => b.name).join(", ") + ". See it on Me.", 4200);
}
export { levelFor, levelStart };
