// Talking to Verd's database. Every screen goes through the backend this file makes, so none of them cares where
// numbers come from.
//
//   backend.rpc(name, args, needAuth)   any database function; resolves to its JSON, throws an Error with .status
//   backend.signedIn()                  a session exists (a guest's anonymous one counts)
//   backend.ensureSession()             makes the guest session if there's none; resolves to the user id
//   backend.user()                      { id, kind: "google" | "anonymous" } or null
//
// Results come back in one shape: { mode: "live" | "device", day, mine, visible, min, world: {n, counts}, country,
// state, city }. counts is null until the database's minimum is met and you may see it. "device" means no database
// (a copy with no settings, the tests): only your own answer is known, and nothing pretends otherwise.
import { store } from "./util.js";
import { createOutbox, idbStore, permanent } from "./outbox.js";

const ENV = (() => { try{ return import.meta.env || {}; }catch{ return {}; } })();
export const CONFIG = {
  supabaseUrl: ENV.VITE_SUPABASE_URL || "",
  supabaseKey: ENV.VITE_SUPABASE_KEY || "",
  siteUrl: ENV.VITE_SITE_URL || "",
  sentryDsn: ENV.VITE_SENTRY_DSN || "",
  gaId: ENV.VITE_GA_ID || "",
  turnstileKey: ENV.VITE_TURNSTILE_SITE_KEY || "",
  sharePages: ENV.VITE_SHARE_PAGES === "1",
  release: ENV.VITE_RELEASE || "",
  env: ENV.VITE_VERCEL_ENV || "local",
  wait: 12000,
  min: { world: 3, country: 30, state: 30, city: 30 }
};
export const LIVE = !!(CONFIG.supabaseUrl && CONFIG.supabaseKey);
// Share and invite links use the address the page was opened at, unless the build names another (VITE_SITE_URL).
export const siteUrl = () => CONFIG.siteUrl || location.origin + "/";

const placeArgs = p => ({ cc: (p && p.country) || "XX", st: (p && p.state) || null, ci: (p && p.city) || null });
const jwt = t => { try{ return JSON.parse(atob(t.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))); }catch{ return {}; } };

export function makeBackend(hooks = {}){
  return LIVE ? supabase(hooks) : device(hooks);
}

// ---------- Supabase, through its REST API (~3 KB instead of the 40 KB SDK) ----------
function supabase(hooks){
  const base = CONFIG.supabaseUrl.replace(/\/+$/, ""), key = CONFIG.supabaseKey;
  const now = () => Math.floor(Date.now() / 1000);
  let session = store.get("sb", null), pending = null, acct = null;
  const subs = new Map();   // day -> { n, place, cbs: Set }
  function keep(s){ session = { at: s.access_token, rt: s.refresh_token, exp: s.expires_at || now() + (s.expires_in || 3600) }; store.set("sb", session); }
  // Every call gives up after a while, so a slow database ends in "Try again" instead of a wait that never ends.
  async function req(url, opts, ms = CONFIG.wait){
    const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
    try{
      const r = await fetch(url, { ...opts, signal: c.signal });
      const body = await r.json().catch(e => { if (c.signal.aborted) throw e; return null; });
      return { ok: r.ok, status: r.status, body };
    } finally { clearTimeout(t); }
  }
  async function auth(path, body){
    const r = await req(base + "/auth/v1/" + path, { method: "POST", headers: { apikey: key, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok || !r.body){ const e = new Error("auth " + r.status); e.status = r.ok ? 0 : r.status; throw e; }
    keep(r.body);
  }
  // noNew: only the session there is (reading never makes an account).
  async function token(noNew){
    if (session && session.exp - 60 > now()) return session.at;
    if (session && session.rt){
      try{ await auth("token?grant_type=refresh_token", { refresh_token: session.rt }); return session.at; }
      catch(e){ if (!e.status || e.status >= 500) throw e; }   // offline or server trouble: keep the session for later
    }
    if (noNew) return null;
    // A guest session: no email, no password, no signup wall. With the bot check on, Cloudflare vouches first.
    const body = { data: {} };
    if (CONFIG.turnstileKey){
      const { captchaToken } = await import("./captcha.js");
      body.gotrue_meta_security = { captcha_token: await captchaToken(CONFIG.turnstileKey, document.getElementById("captcha"), document.getElementById("captchaSlot")) };
    }
    await auth("signup", body);
    if (hooks.onSession) hooks.onSession();
    return session.at;
  }
  const ensure = () => pending ||= token().finally(() => { pending = null; });
  async function rpc(name, args = {}, needAuth = false, retried = false){
    const t = needAuth || session ? await ensure() : null;
    const r = await req(base + "/rest/v1/rpc/" + name, { method: "POST", headers: { apikey: key, ...(t ? { Authorization: "Bearer " + t } : {}), "Content-Type": "application/json" }, body: JSON.stringify(args || {}) });
    if (r.status === 401 && session && !retried){ session = null; store.set("sb", null); return rpc(name, args, needAuth, true); }
    if (!r.ok){ const e = new Error((r.body && r.body.message) || "rpc " + r.status); e.status = r.status; e.code = r.body && r.body.code; throw e; }
    return r.body;
  }
  const shape = r => ({ mode: "live", day: r.day, mine: r.mine, visible: r.visible, min: r.min, world: r.world, country: r.country || null, state: r.state || null, city: r.city || null });
  function emit(day, r){ store.set("res:" + day, r); const s = subs.get(day); if (s) s.cbs.forEach(cb => cb(r)); if (r && r.mine != null) hear(day); }
  async function refresh(day){
    const s = subs.get(day); if (!s) return;
    try{ emit(day, shape(await rpc("get_results", { d: day, n: s.n, ...placeArgs(s.place) }))); }
    catch{ s.cbs.forEach(cb => cb(null)); }   // null: couldn't reach the results
  }

  // The outbox: votes and upvotes made with no signal go when it's back, once each.
  const outbox = createOutbox({
    store: idbStore(),
    async send(item){
      if (item.kind === "vote"){
        const v = item.body;
        // Never counted against a different question than the one tapped (the queue can change a day's question).
        if (v.q && hooks.confirmQuestion && !(await hooks.confirmQuestion(v.d, v.q))){ const e = new Error("the question changed"); e.status = 409; throw e; }
        return shape(await rpc("cast_vote", { d: v.d, c: v.c, n: v.n, ...placeArgs(v.place) }, true));
      }
      if (item.kind === "upvote") return rpc("upvote_question", { qid: item.body.id, up: item.body.up }, true);
      return null;
    },
    onSent(item, r){ if (item.kind === "vote" && r){ store.set("sent", item.body.d); emit(item.body.d, r); } if (hooks.onSent) hooks.onSent(item, r); },
    onDrop(item, e){ if (hooks.onDrop) hooks.onDrop(item, e); }
  });

  // Live counts: once you've answered today, its world totals arrive as people answer, over the private channel
  // results:<day> only that day's voters can join. Updates are batched: the screen hears at most one every 1.5 s.
  let rt = null; const heard = new Set();
  async function hear(day){
    if (heard.has(day) || !session) return;
    heard.add(day);
    try{
      const { RealtimeClient } = await import("./live-lite.js");
      rt ||= new RealtimeClient(base.replace(/^http/, "ws") + "/realtime/v1", { params: { apikey: key }, accessToken: () => session ? token(true).catch(() => session && session.at) : Promise.resolve(null) });
      let last = 0, held = null, timer = 0;
      const apply = p => { const was = store.get("res:" + day, null); if (p && p.day === day && p.world && was && was.world && p.world.n >= was.world.n) emit(day, { ...was, world: p.world }); };
      rt.channel("results:" + day, { config: { private: true } })
        .on("broadcast", { event: "totals" }, m => {
          held = m && m.payload; const wait = last + 1500 - Date.now();
          if (wait <= 0){ last = Date.now(); apply(held); held = null; }
          else if (!timer) timer = setTimeout(() => { timer = 0; last = Date.now(); apply(held); held = null; }, wait);
        })
        .subscribe();
    }catch{ heard.delete(day); }
  }
  const again = () => { outbox.flush(); subs.forEach((_, d) => refresh(d)); };
  addEventListener("online", again);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") again(); });
  setInterval(() => { if (document.visibilityState === "visible") subs.forEach((_, d) => refresh(d)); }, 20000);

  // ---------- Sign in with Google ----------
  // PKCE: Google sends back a one-time code, never a token in the address. A guest who signs in keeps everything:
  // Google is linked to the guest account, so answers, streak and friend code stay as they are.
  const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  async function challenge(){
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
    store.set("pkce", verifier);
    return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  }
  // "away" (gone to Google), "linking off" (manual linking isn't switched on in Supabase), or "failed".
  async function signIn(fresh){
    try{
      const back = location.origin + location.pathname;
      const q = "provider=google&redirect_to=" + encodeURIComponent(back) + "&code_challenge=" + await challenge() + "&code_challenge_method=s256";
      if (!session || fresh){ store.set("signin", "fresh"); location.assign(base + "/auth/v1/authorize?" + q); return "away"; }
      const t = await ensure();
      const r = await req(base + "/auth/v1/user/identities/authorize?" + q + "&skip_http_redirect=true", { headers: { apikey: key, Authorization: "Bearer " + t } });
      if (r.ok && r.body && r.body.url){ store.set("signin", "link"); location.assign(r.body.url); return "away"; }
      return r.body && r.body.error_code === "manual_linking_disabled" ? "linking off" : "failed";
    }catch{ return "failed"; }
  }
  // Back from Google: ?code= becomes a session. "ok", "failed", "away" (signing in again), or null (nothing to finish).
  async function finishSignIn(){
    const u = new URL(location.href), q = u.searchParams, h = new URLSearchParams(u.hash.slice(1));
    const code = q.get("code"), err = q.get("error_code") || h.get("error_code") || q.get("error") || h.get("error");
    if (!code && !err) return null;
    ["code", "error", "error_code", "error_description", "state"].forEach(k => q.delete(k));
    history.replaceState(history.state, "", u.pathname + (q.toString() ? "?" + q : "") + (h.has("error") ? "" : u.hash));
    const verifier = store.get("pkce", ""), how = store.get("signin", ""); store.set("pkce", null); store.set("signin", null);
    // That Google account already has a Verd account (from another phone): sign in to that one instead.
    if (err === "identity_already_exists" && how === "link") return (await signIn(true)) === "away" ? "away" : "failed";
    if (err || !verifier) return "failed";
    try{ await auth("token?grant_type=pkce", { auth_code: code, code_verifier: verifier }); }catch{ return "failed"; }
    acct = null; if (hooks.onSession) hooks.onSession(true);
    return "ok";
  }
  let settings = null;
  async function authSettings(){
    if (!settings) try{ const r = await req(base + "/auth/v1/settings", { headers: { apikey: key } }); settings = r.ok && r.body || {}; }catch{ return {}; }
    return settings;
  }

  const user = () => { if (!session) return null; const c = jwt(session.at); return c.sub ? { id: c.sub, kind: c.is_anonymous === false ? "google" : "anonymous" } : null; };
  return {
    mode: "live", rpc, outbox,
    signedIn: () => !!session,
    async ensureSession(){ await ensure(); const u = user(); return u && u.id; },
    user, signIn, finishSignIn, authSettings,
    async account(force){
      if (!session) return { real: false, moderator: false, editor: false };
      if (!acct || force) acct = await rpc("my_profile", {}, true);
      return acct;
    },
    signOutHere(){ session = null; acct = null; store.set("sb", null); },
    watch(day, n, place, cb){
      let s = subs.get(day); if (!s){ s = { n, place, cbs: new Set() }; subs.set(day, s); }
      s.place = place; s.cbs.add(cb);
      const cached = store.get("res:" + day, null); if (cached) cb({ ...cached, stale: true });
      refresh(day);
      return () => s.cbs.delete(cb);
    },
    refresh: day => refresh(day),
    async vote(day, c, n, place, q){ await outbox.add({ key: "vote:" + day, kind: "vote", body: { d: day, c, n, place, q } }); return outbox.flush(); },
    waiting: async day => outbox.stuck && await outbox.has("vote:" + day),
    async results(day, n, place){ const r = shape(await rpc("get_results", { d: day, n, ...placeArgs(place) })); store.set("res:" + day, r); return r; },
    retry: again,
    question: d => rpc("get_question", d ? { d } : {}),
    archive: (before, lim) => rpc("get_archive", { before: before || null, lim: lim || 20 }),
    myVotes: () => rpc("my_votes", {}, true),
    importVotes: items => rpc("import_votes", { items }, true),
    // The question queue
    queue: {
      list: (lim, cursor) => rpc("queue_list", { lim: lim || 20, after_upvotes: cursor ? cursor.upvotes : null, after_id: cursor ? cursor.id : null }),
      submit: (q, answers, topic) => rpc("submit_question", { q, answers, topic }, true),
      async upvote(id, up){ await outbox.add({ key: "up:" + id, kind: "upvote", body: { id, up } }); return outbox.flush(); },
      mine: () => rpc("my_queue", {}, true),
      withdraw: id => rpc("withdraw_question", { qid: id }, true)
    },
    comments: {
      list: (d, before) => rpc("day_comments", { d, before_id: before || null, lim: 30 }),
      add: (d, body) => rpc("add_day_comment", { d, body }, true),
      remove: id => rpc("delete_day_comment", { cid: id }, true)
    },
    flag: (kind, id, reason) => rpc("flag_item", { kind, iid: id, reason }, true),
    moderation: {
      flagged: () => rpc("flagged_items", {}, true),
      decide: (kind, id, decision, why) => rpc("moderate_item", { kind, iid: id, decision, why: why || null }, true),
      posts: () => rpc("review_queue", {}, true),
      decidePost: (what, iid, decision, why) => rpc("review_item", { what, iid, decision, why: why || null }, true),
      people: () => rpc("reported_people", {}, true),
      blockPerson: (c, days, why) => rpc("ban_person", { c, for_days: days, why }, true)
    },
    editors: {
      list: () => rpc("question_queue", {}, true),
      add: (d, q, answers, topic) => rpc("queue_question", { d, q, answers, topic }, true),
      remove: d => rpc("unqueue_question", { d }, true),
      speed: () => rpc("rum_summary", {}, true)
    },
    posts: place => rpc("get_posts", placeArgs(place)),
    recordEvent: (t, p) => session ? rpc("record_event", { t, p }, true) : Promise.reject(new Error("no session")),
    recordRum: m => session ? rpc("record_rum", { m }, true) : Promise.resolve(),
    // You and your friends (all need the account your first answer makes)
    profile: () => session ? rpc("my_profile", {}, true) : Promise.resolve(null),
    setName: n => rpc("set_my_name", { n }, true),
    setBirth: (y, m) => rpc("set_birth", { y, m }, true),
    usernameCheck: n => rpc("username_check", { n }, true),
    setUsername: n => rpc("set_username", { n }, true),
    setAvatar: a => rpc("set_avatar", { a }, true),
    setPrivacy: (who, inSuggestions) => rpc("set_privacy", { who_sees: who ?? null, in_suggestions: inSuggestions ?? null }, true),
    setProfile: (bio, title) => rpc("set_profile", { bio: bio ?? null, title: title ?? null }, true),
    myInvite: async () => { if (!session) return null; try{ return await rpc("my_invite", {}, true); }catch{ return null; } },
    acceptInvite: tok => rpc("accept_invite", { tok }, true),
    myFriends: () => rpc("my_friends", {}, true),
    findUser: n => rpc("find_user", { n }, true),
    addFriend: c => rpc("add_friend", { c }, true),
    removeFriend: c => rpc("remove_friend", { c }, true),
    declineFriend: c => rpc("decline_friend", { c }, true),
    block: c => rpc("block_user", { c }, true),
    unblock: c => rpc("unblock_user", { c }, true),
    myBlocks: () => rpc("my_blocks", {}, true),
    reportUser: (c, why) => rpc("report_user", { c, why: why || null }, true),
    async deleteAccount(){ await rpc("delete_account", { sure: true }, true); session = null; acct = null; store.set("sb", null); }
  };
}

// ---------- No database: only this phone's own answer is known ----------
function device(hooks){
  const cbs = new Map();
  const result = (day, mine) => ({ mode: "device", day, mine, visible: false, min: CONFIG.min, world: null, country: null, state: null, city: null });
  const none = () => Promise.reject(Object.assign(new Error("Verd's database isn't switched on in this copy."), { status: 503 }));
  const mineOf = day => { const v = store.get("myVotes", {})[day]; return v ? v.choice : null; };
  return {
    mode: "device", rpc: none, outbox: null,
    signedIn: () => false, ensureSession: none, user: () => null,
    signIn: async () => "failed", finishSignIn: async () => null, authSettings: async () => ({}),
    account: async () => ({ real: false, moderator: false, editor: false }),
    signOutHere(){},
    watch(day, n, place, cb){ cbs.set(day, cb); cb(result(day, mineOf(day))); return () => cbs.delete(day); },
    refresh(){},
    async vote(day){ const cb = cbs.get(day); if (cb) cb(result(day, mineOf(day))); return true; },
    waiting: async () => false,
    async results(day){ return result(day, mineOf(day)); },
    retry(){},
    question: none, archive: none, myVotes: none, importVotes: none,
    queue: { list: none, submit: none, upvote: none, mine: none, withdraw: none },
    comments: { list: none, add: none, remove: none },
    flag: none, moderation: {}, editors: {}, posts: none,
    recordEvent: none, recordRum: async () => {},
    profile: async () => null
  };
}

export { permanent };
