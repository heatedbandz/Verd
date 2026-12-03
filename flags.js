// Feature flags. Each one is off until a build turns it on, so nothing half-built is ever in front of people.
//
//   import { flag } from "./flags.js";
//   if (flag("FEATURE_DEBATES")) ...
//
// A build turns a flag on with the host's environment variable of the same name with VITE_ in front (on Vercel:
// Settings > Environment Variables, per environment): VITE_FEATURE_DEBATES=1. Builds that aren't production also take
// ?flags=debates,friends in the address (kept on that browser; ?flags= with nothing after it clears it), so a preview
// can be tried with a flag on, and ?flags=-friends tries it with one off. The production build ignores that.
// VITE_FEATURE_FRIENDS=0 turns a flag off for a whole build, production too: the switch if one ever has to go dark.
//
// While a flag is off its nav item, its + entries, its desktop rail and its tour card don't show, its route shows the
// not-found screen, and its code is never downloaded (see router.js).

export const FLAGS = Object.freeze({
  FEATURE_DEBATES: true,    // Thread 2: the public arena, ranks, Top 10 (on since its checks passed: CHANGELOG-thread-2.md)
  FEATURE_FRIENDS: true,    // Thread 3: friends, circles, rewards, customization (on since its checks passed: CHANGELOG-thread-3.md)
  // Friends' asks (Approve me, Pick for me, Advice, Rate my take, Guess my pick) and their /f/ links. Off since
  // 2026-12-03 (Heaton: "there should be no ask a friend button, that kills personal opinion"). The database keeps
  // them; turning this on brings the screens back.
  FEATURE_ASKS: false
});

const ENV = (() => { try{ return import.meta.env || {}; }catch{ return {}; } })();
const short = name => name.replace(/^FEATURE_/, "").toLowerCase();   // FEATURE_DEBATES -> debates

// What the address or this browser asked for, outside production only.
function overrides(){
  if (ENV.VITE_VERCEL_ENV === "production") return new Set();
  let list = null;
  try{
    const q = new URLSearchParams(location.search);
    if (q.has("flags")){ list = q.get("flags"); localStorage.setItem("es_flags", JSON.stringify(list)); }
    else list = JSON.parse(localStorage.getItem("es_flags") || "null");
  }catch{}
  return new Set(String(list || "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean));
}
let asked = null;

// Is this flag on? Unknown names are off.
export function flag(name){
  if (!(name in FLAGS)) return false;
  const env = ENV["VITE_" + name];
  if (env === "1" || env === "true") return true;
  if (env === "0" || env === "false") return false;
  asked ||= overrides();
  if (asked.has("-" + short(name))) return false;
  return asked.has(short(name)) || FLAGS[name];
}

// Every flag and whether it's on, for the changelog's checks and the About sheet's build line.
export const allFlags = () => Object.fromEntries(Object.keys(FLAGS).map(k => [k, flag(k)]));
