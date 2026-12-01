import { track, startAnalytics, stopAnalytics, asksFirst } from "./analytics.js";
import { catchEarly, startErrors } from "./errors.js";
import { captchaToken } from "./captcha.js";
import { sum, pct, num, countsOf, shares, leader, dayState, promptLine, verdictMain, lockedLines, pickTeaser, flavor, GUESSES, guessLine, countdown, inDays, FREEZES, NO_STREAK, streakOn, answerOn, streakNote, blockedText, BLOCK_MSG, publicWaitNote, DAY_MS, dayAt, dayDate, dayIndex, nextOpen, questionFor } from "./core.js";

// ---------- Settings ----------
// They come from the build (.env files and the host's environment variables, see .env.example), so each copy of
// the site names its own database: previews the test project, the public site the live one.
// VITE_SUPABASE_URL and VITE_SUPABASE_KEY: the project's URL and publishable key (Settings > API Keys). The key is
// meant to be public. setup.sql locks the database so the key can only call safe functions, and tests/live-rls.mjs
// proves it against the real project. With neither, Verd runs on the phone alone, as it did before launch.
// The extras are switched on by their own settings and load only after today's question is on screen:
// VITE_SENTRY_DSN (error reports), VITE_GA_ID (Google Analytics), VITE_TURNSTILE_SITE_KEY (the bot check).
const ENV = import.meta.env || {};   // only the names vite.config.js lets in (ENV_NAMES); undefined when the file runs unbuilt, as in the tests
const CONFIG = {
  supabaseUrl: ENV.VITE_SUPABASE_URL || "",
  supabaseKey: ENV.VITE_SUPABASE_KEY || "",
  siteUrl: ENV.VITE_SITE_URL || "",   // where share and invite links point; empty means this page's own address
  sentryDsn: ENV.VITE_SENTRY_DSN || "",
  gaId: ENV.VITE_GA_ID || "",
  turnstileKey: ENV.VITE_TURNSTILE_SITE_KEY || "",
  sharePages: ENV.VITE_SHARE_PAGES === "1",   // set by the build on Vercel, where /q/<day> pages exist
  // How long a call to the database may take before Verd stops waiting and offers Try again, in milliseconds.
  // A call carrying photos (~600 KB) gets longer, for slow connections.
  wait: 12000, waitBig: 45000,
  // Minimum votes before a split is shown. The live database has its own copy (app_config);
  // these are only used by the claude.ai preview, which has no database to ask.
  min: { world: 10, country: 30, state: 30, city: 30, friends: 3 }
};
const LIVE = !!(CONFIG.supabaseUrl && CONFIG.supabaseKey);
if (CONFIG.sentryDsn) catchEarly();

// ---------- Questions and colours ----------
// They live in index.html (#verd-data) so the page can paint today's question before this file arrives.
// One question a day from "start", in order, then it loops. Two to four answers each, and a topic id (TOPICS below).
// On the live site the database has the questions: the same list to begin with, then whatever editors queue.
// Each day's question from the database is kept on the phone (q:<day>) and wins over this list.
const DATA = JSON.parse(document.getElementById("verd-data").textContent);
const QUESTIONS = DATA.questions;

const COUNTRIES = {US:"United States",IN:"India",BR:"Brazil",ID:"Indonesia",NG:"Nigeria",PK:"Pakistan",MX:"Mexico",PH:"Philippines",GB:"United Kingdom",DE:"Germany",FR:"France",ES:"Spain",IT:"Italy",CA:"Canada",AU:"Australia",JP:"Japan",KR:"South Korea",CN:"China",RU:"Russia",TR:"Turkey",EG:"Egypt",ZA:"South Africa",KE:"Kenya",GH:"Ghana",AR:"Argentina",CO:"Colombia",PE:"Peru",CL:"Chile",VN:"Vietnam",TH:"Thailand",MY:"Malaysia",BD:"Bangladesh",SA:"Saudi Arabia",AE:"UAE",PL:"Poland",NL:"Netherlands",SE:"Sweden",UA:"Ukraine",NZ:"New Zealand",IE:"Ireland",JM:"Jamaica",XX:"Somewhere else"};

// ---------- Helpers ----------
const $ = id => document.getElementById(id);
const START = Date.parse(DATA.start + "T00:00:00Z");   // Question #1
// Days start at midnight in Los Angeles. On the live site the database's clock wins (serverDay: its day and when
// the next one opens), so every phone is on the same question whatever its own clock says.
const dayNum = () => dayAt(Date.now(), DATA.start, store.get("serverDay", null));
const dayKey = n => dayDate(n, DATA.start);
const builtIn = n => QUESTIONS[((n % QUESTIONS.length) + QUESTIONS.length) % QUESTIONS.length];
// The days that have their own question: the page's list (one a day from "start"), then the ones the database added
// or changed since, as this phone learned them (rows: { "2027-01-12": [text, answers, topic], or 0 for a day that
// turned out to have none }). Any other day reruns an older one, worked out the way the database does.
let ROWS = null;
const rows = () => ROWS ||= (() => { const r = {}; QUESTIONS.forEach((q, i) => { r[i] = q; });
  for (const [k, q] of Object.entries(store.get("rows", {}))){ if (q) r[dayIndex(k, DATA.start)] = q; else delete r[dayIndex(k, DATA.start)]; }
  return r; })();
// A day's question: the database's own copy once this phone has it (q:<day>), else worked out from the rows.
const qFor = n => { const q = store.get("q:" + dayKey(n), null); return q && q.text ? [q.text, q.answers, q.topic] : questionFor(n, rows()) || builtIn(n); };
// Keeps a question the database sent. True if it isn't what this phone had for that day.
function learnQ(q){
  if (!q || !q.day || !q.text) return false;
  const n = dayIndex(q.day, DATA.start), v = [q.text, q.answers, q.topic || "takes"], was = JSON.stringify(qFor(n));
  store.set("q:" + q.day, { text: v[0], answers: v[1], topic: v[2], rerun_of: q.rerun_of || null });
  const own = !q.rerun_of, r = rows(), extra = store.get("rows", {});
  if (own && JSON.stringify(r[n]) !== JSON.stringify(v)){ r[n] = v; extra[q.day] = v; store.set("rows", extra); }
  else if (!own && r[n]){ delete r[n]; extra[q.day] = 0; store.set("rows", extra); }
  return was !== JSON.stringify(v);
}
// Only the last 40 days' questions are kept one by one; the rows stay, they're what every later day is worked out from.
function pruneQ(){
  try{ const old = "es_q:" + dayKey(today - 40);
    for (const k of Object.keys(localStorage)) if (k.startsWith("es_q:") && k < old) localStorage.removeItem(k); }catch{}
}
const flag = cc => cc === "XX" ? "🌍" : String.fromCodePoint(...[...cc].map(c => 127397 + c.charCodeAt(0)));
const store = {
  get(k, d){ try{ const v = localStorage.getItem("es_"+k); return v == null ? d : JSON.parse(v);}catch{ return d; } },
  set(k, v){ try{ localStorage.setItem("es_"+k, JSON.stringify(v)); }catch{} }
};
function toast(msg, lv){ const t=$("toast"); toast.at=Date.now(); t.textContent=msg; t.classList.remove("t1","t2","t3","t4","t5"); if(lv){ t.dataset.medal="BSGDL"[lv-1]; t.classList.add("t"+lv); } else delete t.dataset.medal; t.hidden=false; requestAnimationFrame(()=>t.classList.add("show")); clearTimeout(toast.h); toast.h=setTimeout(()=>{ t.classList.remove("show"); setTimeout(()=>{ if(!t.classList.contains("show")) t.hidden=true; },250); },2400); }
function voterId(){ let id=store.get("id"); if(!id){ id=(crypto.randomUUID?crypto.randomUUID():String(Math.random()).slice(2)+Date.now()); store.set("id",id);} return id; }

// ---------- Backends ----------
// Every backend answers with the same results shape, so the screens never care where numbers came from:
// { mode: "live" | "preview" | "device", mine, visible, min: {world, country, state, city},
//   world: {n, counts}, country, state, city }   counts is null until the minimum is met (and you voted).
// "device" means no database: nothing but your own answer is known, and the app says so.
const backends = {
  // Supabase, through its REST API. ~3 KB instead of the 40 KB SDK.
  supabase(){
    const base = CONFIG.supabaseUrl.replace(/\/+$/, ""), key = CONFIG.supabaseKey;
    const now = () => Math.floor(Date.now() / 1000);
    let session = store.get("sb", null), pending = null, flushing = null, stuck = false;
    const subs = new Map();   // dayKey -> { n, place, cbs: Set }
    function keep(s){ session = { at: s.access_token, rt: s.refresh_token, exp: s.expires_at || now() + (s.expires_in || 3600) }; store.set("sb", session); }
    // Every call to the database gives up after a while, so a slow or sleeping database ends in "Try again"
    // instead of a wait that never ends. The clock covers reading the answer too. A call that ran out of time
    // has no status, so it counts as "no signal": a vote stays in the outbox and is sent again later.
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
    // noNew: only the session there is (live counts never make an account).
    async function token(noNew){
      if (session && session.exp - 60 > now()) return session.at;
      if (session && session.rt){
        try{ await auth("token?grant_type=refresh_token", { refresh_token: session.rt }); return session.at; }
        catch(e){ if (!e.status || e.status >= 500) throw e; }   // offline or server trouble: keep the session for later
      }
      if (noNew) return null;
      // Anonymous sign-in: no email, no password, no signup wall. With the bot check on, Cloudflare vouches first.
      const body = { data: {} };
      if (CONFIG.turnstileKey) body.gotrue_meta_security = { captcha_token: await captchaToken(CONFIG.turnstileKey, $("captcha"), $("captchaSlot")) };
      await auth("signup", body);
      importLocal(); syncFriends();
      return session.at;
    }
    // needAuth: create a session if there is none (voting). Otherwise use it only if it exists.
    // With no session the key goes only in apikey: a publishable key isn't a token, so it never goes in Authorization.
    async function rpc(name, args, needAuth, retried){
      const t = needAuth || session ? await (pending ||= token().finally(() => { pending = null; })) : null;
      const json = JSON.stringify(args);   // a photo post can be ~600 KB, so it gets longer on a slow connection
      const r = await req(base + "/rest/v1/rpc/" + name, { method: "POST", headers: { apikey: key, ...(t ? { Authorization: "Bearer " + t } : {}), "Content-Type": "application/json" }, body: json }, json.length > 100000 ? CONFIG.waitBig : CONFIG.wait);
      const body = r.body;
      if (r.status === 401 && session && !retried){ session = null; store.set("sb", null); return rpc(name, args, needAuth, true); }
      if (!r.ok){ const e = new Error((body && body.message) || "rpc " + r.status); e.status = r.status; throw e; }
      return body;
    }
    const shape = r => ({ mode: "live", mine: r.mine, visible: r.visible, min: r.min, world: r.world, country: r.country || null, state: r.state || null, city: r.city || null });
    const placeArgs = p => ({ cc: p.country, st: p.state || null, ci: p.city || null });
    function emit(dayKey, r){ store.set("res:" + dayKey, r); const s = subs.get(dayKey); if (s) s.cbs.forEach(cb => cb(r)); if (r && r.mine != null) hear(dayKey); }
    async function refresh(dayKey){
      const s = subs.get(dayKey); if (!s) return;
      try{ emit(dayKey, shape(await rpc("get_results", { d: dayKey, n: s.n, ...placeArgs(s.place) }))); }
      catch{ s.cbs.forEach(cb => cb(null)); }   // null = couldn't reach the results
    }
    // Votes go to an outbox first, so a vote made with no signal is never lost.
    function flush(){
      return flushing ||= (async () => {
        try{
          for (let q = store.get("outbox", []); q.length; q = store.get("outbox", [])){
            const v = q[0];
            try{ emit(v.d, shape(await rpc("cast_vote", { d: v.d, c: v.c, n: v.n, ...placeArgs(v.place) }, true))); stuck = false; }
            catch(e){ if (!(e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 408 && e.status !== 429)){ stuck = true; return false; } }   // keep it and retry later; a 4xx means rejected for good
            store.set("outbox", store.get("outbox", []).filter(x => !(x.d === v.d)));
          }
          return true;
        } finally { flushing = null; }
      })();
    }
    // Your friends live in the database, so every phone you sign in on shows the same ones (my_friends). Friends
    // added here before this phone had an account (an invite link opened before your first answer) wait on the
    // phone and go as friend requests once there is one, one add_friend each. That only ever adds, so signing in
    // on a second phone never takes away a friend the first one added. No account is made just for this.
    // A match or request check waits for the last save, so someone just added or accepted counts straight away.
    // One send at a time, each after the last, so the same friend is never sent twice at once.
    let syncing = Promise.resolve();
    function syncFriends(){ if (session) syncing = syncing.then(() => sendQueued(c => rpc("add_friend", { c }, true))).catch(() => {}); syncName(); return syncing; }
    // Your name for your friends, sent once you have an account and again whenever it changes.
    function syncName(){
      const n = store.get("myName", "");
      if (session && n && store.get("nameSent", "") !== n) rpc("set_my_name", { n }, true).then(() => store.set("nameSent", n)).catch(() => {});
    }
    // Answers this phone saved before the database existed, copied once (today's goes through the outbox).
    async function importLocal(){
      if (store.get("imported", false)) return;
      const items = Object.entries(myVotes).filter(([d]) => d !== todayKey).map(([d, v]) => ({ d, c: v.choice, cc: v.country })).slice(-60);
      try{ if (items.length) await rpc("import_votes", { items }, true); store.set("imported", true); }catch{}
    }
    // Live counts: once you've answered a day, its world totals arrive as people answer, over the private Realtime
    // channel results:<day> that only that day's voters can join (supabase/migrations/..._live_counts.sql). Its code
    // loads only then. The refresh every 20 seconds stays, for the other levels and in case the channel drops.
    let rt = null;
    const heard = new Set();
    async function hear(dayKey){
      if (heard.has(dayKey) || !session || dayKey !== todayKey) return;
      heard.add(dayKey);
      try{
        const { RealtimeClient } = await import("./live-lite.js");
        // Realtime asks for the token on connect and on every heartbeat, and rejoins by itself after a dropped connection.
        rt ||= new RealtimeClient(base.replace(/^http/, "ws") + "/realtime/v1", { params: { apikey: key }, accessToken: () => session ? token(true).catch(() => session && session.at) : Promise.resolve(null) });
        rt.channel("results:" + dayKey, { config: { private: true } })
          .on("broadcast", { event: "totals" }, m => {
            const p = m && m.payload, was = store.get("res:" + dayKey, null);
            if (p && p.day === dayKey && p.world && was && was.world && p.world.n >= was.world.n) emit(dayKey, { ...was, world: p.world });
          })
          .subscribe();
      }catch{ heard.delete(dayKey); }   // the code couldn't load (offline): the next update tries again
    }
    addEventListener("online", () => { flush(); subs.forEach((_, d) => refresh(d)); });
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible"){ flush(); subs.forEach((_, d) => refresh(d)); } });
    setInterval(() => { if (document.visibilityState === "visible") subs.forEach((_, d) => refresh(d)); }, 20000);

    // ---------- Sign in with Google, to post ----------
    // PKCE: Google sends back a one-time code, never a token in the address. If you already have an account
    // from answering, Google is linked to it, so your answers, streak and friend code stay as they are.
    let acct = null, settings = null;
    const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    async function challenge(){
      const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
      store.set("pkce", verifier);
      return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
    }
    // "away" (gone to Google), "linking off" (Supabase's manual linking isn't switched on), or "failed".
    async function signIn(fresh){
      try{
        const q = "provider=google&redirect_to=" + encodeURIComponent(location.origin + location.pathname) + "&code_challenge=" + await challenge() + "&code_challenge_method=s256";
        if (!session || fresh){ store.set("signin", "fresh"); location.assign(base + "/auth/v1/authorize?" + q); return "away"; }
        const t = await (pending ||= token().finally(() => { pending = null; }));
        const r = await req(base + "/auth/v1/user/identities/authorize?" + q + "&skip_http_redirect=true", { headers: { apikey: key, Authorization: "Bearer " + t } });
        const b = r.body;
        if (r.ok && b && b.url){ store.set("signin", "link"); location.assign(b.url); return "away"; }
        return b && b.error_code === "manual_linking_disabled" ? "linking off" : "failed";
      }catch{ return "failed"; }
    }
    // Back from Google: ?code= becomes a session. "ok", "failed", "away" (gone to sign in again), or null.
    async function finishSignIn(){
      const u = new URL(location.href), q = u.searchParams, h = new URLSearchParams(u.hash.slice(1));
      const code = q.get("code"), err = q.get("error_code") || h.get("error_code") || q.get("error") || h.get("error");
      if (!code && !err) return null;
      ["code", "error", "error_code", "error_description", "state"].forEach(k => q.delete(k));
      history.replaceState(null, "", u.pathname + (q.toString() ? "?" + q : "") + (h.has("error") ? "" : u.hash));
      const verifier = store.get("pkce", ""), how = store.get("signin", ""); store.set("pkce", null); store.set("signin", null);
      // That Google account already has a Verd account (from another phone): sign in to that one instead.
      // This phone's answers stay counted once, with the account they were sent from.
      if (err === "identity_already_exists" && how === "link") return (await signIn(true)) === "away" ? "away" : "failed";
      if (err || !verifier) return "failed";
      try{ await auth("token?grant_type=pkce", { auth_code: code, code_verifier: verifier }); }catch{ return "failed"; }
      acct = null; store.set("nameSent", ""); importLocal(); syncFriends();
      return "ok";
    }
    // What your account may do. No account is made just to ask.
    async function account(force){
      if (!session) return { real: false, age_given: false, age_ok: false, moderator: false, blocked: false };
      if (!acct || force) acct = await rpc("my_profile", {}, true);
      return acct;
    }
    async function authSettings(){
      if (!settings) try{ const r = await req(base + "/auth/v1/settings", { headers: { apikey: key } }); settings = r.ok && r.body || {}; }catch{ return {}; }
      return settings;
    }

    // ---------- Posts: people's own questions, checked by a moderator first (or afterwards, with auto_approve) ----------
    // Posts and comments come back the way the screens expect them. "@me" stands for you; a mutual friend's
    // posts and comments carry their code; everyone else is nobody in particular.
    function askLive(){
      // missing: get_posts isn't in the database yet (Google switched on before the posting part of setup.sql).
      // One quiet answer of "no such function" is enough: no asking again on a timer, and sign-in stays hidden.
      // reviewFirst: new posts wait for a moderator. False once the database owner sets auto_approve.
      // photosOn: photo posts are on (friends only) unless a moderator paused them. pics: each photo post's photos, once fetched.
      let cb = null, open = false, reviewFirst = true, photosOn = false, loading = null, missing = false;
      const pics = {}, fetching = {};
      const num = id => Number(String(id).slice(1));
      const what = id => String(id)[0] === "c" ? "comment" : "post";
      const asPost = (p, pl) => ({
        id: "p" + p.id, text: p.body, color: p.color, cat: catOf(p.body), scope: p.scope, country: p.country, opts: p.a && p.b ? [p.a, p.b] : null,
        state: p.scope === "state" || p.scope === "city" ? pl.state : "", city: p.scope === "city" ? pl.city : "",
        t: p.t, author: p.mine ? "@me" : p.code || null, yes: p.yes, no: p.no, total: p.total, close: p.close, reports: 0,
        photos: p.photos || 0, imgs: pics["p" + p.id],
        status: p.status || "approved", reason: p.reason || "",
        comments: p.comments.map(c => ({ id: "c" + c.id, post: "p" + p.id, author: c.mine ? "@me" : c.code || null, text: c.body, side: c.side, t: c.t, reports: 0, status: c.status || "approved" }))
      });
      function load(){
        if (missing) return Promise.resolve();
        return loading ||= (async () => {
          try{
            const pl = myPlace(), r = await rpc("get_posts", placeArgs(pl)), mv = {};
            open = !!r.open; reviewFirst = r.review_first !== false; photosOn = r.photos_on === true;
            for (const p of r.posts) if (p.my_vote) mv["p" + p.id] = p.my_vote;
            if (cb) cb(r.posts.map(p => asPost(p, pl)), mv, {});
          }catch(e){ if (e.status === 404) missing = true; } finally { loading = null; }
        })();
      }
      document.addEventListener("visibilitychange", () => { if (cb && document.visibilityState === "visible") load(); });
      setInterval(() => { if (cb && document.visibilityState === "visible") load(); }, 60000);
      return {
        me: "@me", live: true,
        get open(){ return open; },
        get reviewFirst(){ return reviewFirst; },
        get photosOn(){ return photosOn; },
        get missing(){ return missing; },
        watch(f){ cb = f; load(); },
        refresh: load,
        // live: it went up at once (auto_approve), instead of waiting for a moderator.
        // imgs: a photo post's photos, as the composer made them (data URLs). The database keeps the JPEG only.
        async post(item, imgs){
          const shots = (imgs || []).map(u => u.slice(u.indexOf(",") + 1));
          const r = await rpc("create_post", { body: item.text, color: item.color, scope: item.scope, ...placeArgs(myPlace()), ...(item.opts ? { opt_a: item.opts[0], opt_b: item.opts[1] } : {}), ...(shots.length ? { pics: shots } : {}) }, true);
          if (shots.length) pics["p" + r.id] = imgs.slice();
          await load(); return { id: "p" + r.id, live: r.status === "approved" };
        },
        // A photo post's photos, asked for once each, after the feed is up, so the feed never waits for them.
        photos(id){
          if (pics[id]) return Promise.resolve(pics[id]);
          return fetching[id] ||= rpc("get_photos", { pid: num(id) }, true)
            .then(list => pics[id] = list.map(b => "data:image/jpeg;base64," + b)).finally(() => { delete fetching[id]; });
        },
        async comment(item){ const r = await rpc("create_comment", { pid: num(item.post), body: item.text, ...placeArgs(myPlace()) }, true); await load(); return { id: "c" + r.id, live: r.status === "approved" }; },
        vote: (id, v) => rpc("judge_post", { pid: num(id), yes: v > 0, ...placeArgs(myPlace()) }, true),
        report: id => rpc("report_item", { what: what(id), iid: num(id), ...placeArgs(myPlace()) }, true),
        async remove(id){ await rpc("delete_mine", { what: what(id), iid: num(id) }, true); await load(); }
      };
    }

    return {
      mode: "live", label: "Live: everyone's answers, counted by Verd's database.",
      ask: askLive(), account, signIn, finishSignIn, authSettings,
      setBirth: (y, m) => rpc("set_birth", { y, m }, true).then(() => account(true)),
      review: {
        queue: () => rpc("review_queue", {}, true),
        decide: (what, iid, decision, why) => rpc("review_item", { what, iid, decision, why: why || null }, true),
        photos: iid => rpc("get_photos", { pid: iid }, true),
        block: (what, iid, days, why) => rpc("ban_author", { what, iid, for_days: days, why }, true),
        people: () => rpc("reported_people", {}, true),
        blockPerson: (c, days, why) => rpc("ban_person", { c, for_days: days, why }, true)
      },
      watch(dayKey, n, place, cb){
        let s = subs.get(dayKey); if (!s){ s = { n, place, cbs: new Set() }; subs.set(dayKey, s); }
        s.cbs.add(cb); const cached = store.get("res:" + dayKey, null); if (cached) cb({ ...cached, stale: true });
        refresh(dayKey);
      },
      async vote(dayKey, c, n, place){
        store.set("outbox", [...store.get("outbox", []).filter(x => x.d !== dayKey), { d: dayKey, c, n, place }]);
        return flush();
      },
      async results(dayKey, n, place){ const r = shape(await rpc("get_results", { d: dayKey, n, ...placeArgs(place) })); store.set("res:" + dayKey, r); return r; },
      retry(){ flush(); subs.forEach((_, d) => refresh(d)); },
      async profile(){ return session ? rpc("my_profile", {}, true) : null; },   // no account until the first vote
      setFriends: syncFriends,
      hasAccount: () => !!session,
      setName: () => syncName(),
      // Invite links: yours (made once you have an account), and joining from someone else's (makes an account).
      async myInvite(){ if (!session) return null; try{ return await rpc("my_invite", {}, true); }catch{ return null; } },
      acceptInvite: tok => rpc("accept_invite", { tok }, true),
      async board(dayKey, n, place, level){ return rpc("get_board", { d: dayKey, n, cc: level === "country" ? null : place.country, st: level === "city" ? place.state : null }); },
      async suggest(q, answers){ return rpc("suggest_question", { q, answers }, true); },
      // Your @name, picture and who sees your answers (a Google account only, for the @name).
      usernameCheck: n => rpc("username_check", { n }, true),
      setUsername: n => rpc("set_username", { n }, true),
      setAvatar: a => rpc("set_avatar", { a }, true),
      // Who sees your answers ("friends" or "me") and whether you can come up in suggestions. null keeps one as it is.
      setPrivacy: (who, inSuggestions) => rpc("set_privacy", { who_sees: who ?? null, in_suggestions: inSuggestions ?? null }, true),
      // Friends, from the database: the whole list in one call (after any adds still on their way), then one
      // change at a time. All of them need the account your first answer makes.
      async myFriends(){ await syncing; return rpc("my_friends", {}, true); },
      findUser: n => rpc("find_user", { n }, true),
      addFriend: c => rpc("add_friend", { c }, true),
      removeFriend: c => rpc("remove_friend", { c }, true),
      declineFriend: c => rpc("decline_friend", { c }, true),
      block: c => rpc("block_user", { c }, true),
      unblock: c => rpc("unblock_user", { c }, true),
      myBlocks: () => rpc("my_blocks", {}, true),
      reportUser: (c, why) => rpc("report_user", { c, why: why || null }, true),
      // What your friends answered today: who answered, and what, once you have (and only friends who share it).
      friendsVotes: () => rpc("friends_votes", {}, true),
      myVotes: () => rpc("my_votes", {}, true),
      deleteAccount: async () => { await rpc("delete_account", { sure: true }, true); session = null; acct = null; },
      queue: {
        list: () => rpc("question_queue", {}, true),
        add: (d, q, answers, topic) => rpc("queue_question", { d, q, answers, topic }, true),
        remove: d => rpc("unqueue_question", { d }, true)
      },
      // Today's question and the database's clock (no day given), or an earlier day's. No account needed.
      question: d => rpc("get_question", d ? { d } : {}),
      // The last 30 days' questions, newest first.
      archive: () => rpc("get_archive", { before: null, lim: 30 }),
      waiting: d => stuck && store.get("outbox", []).some(x => x.d === d)   // saved, but no connection to send it
    };
  },

  // The claude.ai preview: shared storage between the people the page is shared with.
  claude(db, uid){
    const docs = {}, cbs = new Set(), me = codeFrom(uid);
    db.collection("votes").onSnapshot(snap => {
      for (const k in docs) delete docs[k];
      for (const d of snap.docs) docs[d.id] = d.data() || {};
      cbs.forEach(f => f());
    }, () => {});
    const min = CONFIG.min;
    function compute(dayKey, n, place){
      let mine = null; const world = [], country = [];
      for (const [id, data] of Object.entries(docs)){
        const v = (data.v || {})[dayKey]; if (!v || v[0] >= n) continue;
        if (id === uid) mine = v[0];
        world.push(v[0]); if (v[1] === place.country) country.push(v[0]);
      }
      const visible = dayKey < todayKey || mine !== null;
      const level = (arr, m) => { const counts = Array(n).fill(0); arr.forEach(c => counts[c]++); return { n: arr.length, counts: visible && arr.length >= m ? counts : null }; };
      return { mode: "preview", mine, visible, min, world: level(world, min.world), country: place.country !== "XX" ? level(country, min.country) : null, state: null, city: null };
    }
    return {
      mode: "preview", label: "Preview: shared with the people you send this page to.",
      watch(dayKey, n, place, cb){ const f = () => cb(compute(dayKey, n, place)); cbs.add(f); f(); },
      async results(dayKey, n, place){ return compute(dayKey, n, place); },
      async vote(dayKey, c, n, place){
        const ref = db.doc("votes/" + uid), s = await ref.get();
        const v = (s.exists && (s.data() || {}).v) || {};
        if (!v[dayKey]){ v[dayKey] = [c, place.country]; await ref.set({ v, code: me }); }
        return true;
      },
      async profile(){ return { code: me }; },
      async friendMatch(codes){
        const mineByDay = (docs[uid] || {}).v || {};
        return codes.map(code => {
          const doc = Object.values(docs).find(x => x.code === code); if (!doc) return null;
          const both = Object.keys(doc.v || {}).filter(d => d < todayKey && mineByDay[d]);
          const agree = both.filter(d => doc.v[d][0] === mineByDay[d][0]).length;
          return { code, shared: both.length, agree: both.length >= min.friends ? agree : null };
        }).filter(Boolean);
      },
      async board(){ return []; }
    };
  },

  // No database: only this phone's own answer is known. Nothing pretends otherwise.
  device(){
    const me = codeFrom(voterId());
    const result = dayKey => ({ mode: "device", mine: myVotes[dayKey] ? myVotes[dayKey].choice : null, visible: false, min: CONFIG.min, world: null, country: null, state: null, city: null });
    const cbs = new Map();
    return {
      mode: "device", label: "Not live yet: answers are saved on this phone until Verd's database is switched on.",
      watch(dayKey, n, place, cb){ cbs.set(dayKey, cb); cb(result(dayKey)); },
      async results(dayKey){ return result(dayKey); },
      async vote(dayKey){ const cb = cbs.get(dayKey); if (cb) cb(result(dayKey)); return true; },
      async profile(){ return { code: me }; },
      async friendMatch(){ return null; },   // nothing to compare with until live results are switched on
      async board(){ return []; }
    };
  }
};

async function pickBackend(){
  if (CONFIG.supabaseUrl && CONFIG.supabaseKey) return backends.supabase();
  if (window.claude && window.claude.use){
    try{
      const timeout = new Promise(r => setTimeout(() => r(null), 6000));
      const db = await Promise.race([window.claude.use("db"), timeout]);
      const user = db && await Promise.race([window.claude.use("user"), timeout]);
      const uid = user && await user.id();
      if (db && uid) return Object.assign(backends.claude(db, uid), { ask: askClaude(db, uid) });
    }catch{}
  }
  return Object.assign(backends.device(), { ask: askLocal() });
}

// iPhone (iOS 18+): Safari gives a real haptic tick when a hidden switch toggles from a tap. Android: the Vibration API.
const iosTick = (() => {
  try{
    const l = document.createElement("label"); l.setAttribute("aria-hidden", "true");
    l.style.cssText = "position:fixed;left:-20px;top:0;width:1px;height:1px;opacity:0;overflow:hidden;pointer-events:none";
    const i = document.createElement("input"); i.type = "checkbox"; i.setAttribute("switch", ""); i.tabIndex = -1;
    l.appendChild(i); document.body.appendChild(l); return () => l.click();
  }catch{ return () => {}; }
})();
// The only haptics in the app: four meaningful moments. Never on scroll, never on ordinary taps.
const haptics = (() => {
  const play = (pattern, ticks) => { try{ if (navigator.vibrate) navigator.vibrate(pattern); else ticks.forEach(ms => ms ? setTimeout(iosTick, ms) : iosTick()); }catch{} };
  return {
    vote: () => play(12, [0]),                           // your answer is in
    reveal: () => play([10, 60, 18], [0, 90]),           // the verdict lands
    streak: () => play([8, 40, 8, 40, 16], [0, 80, 160]), // a streak milestone
    badge: () => play([16, 50, 16], [0, 110])            // a new badge
  };
})();
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
// Counts up with an ease-out and always lands exactly on the real number. landed() runs once it's there.
function countUp(el, to, suffix, landed){
  if (calm()){ el.textContent = to + suffix; if (landed) landed(); return; }
  const t0 = performance.now(), dur = 800;
  const step = now => { const k = Math.min(1, (now - t0) / dur); el.textContent = (k < 1 ? Math.round(to * (1 - Math.pow(1 - k, 3))) : to) + suffix; if (k < 1) requestAnimationFrame(step); else if (landed) landed(); };
  el.textContent = "0" + suffix; requestAnimationFrame(step);
}
// The light from a tap: a soft glow blooms out from where the finger landed on the answer you picked (the middle of it,
// for a key or a tap Verd didn't see). It lives over the feed, not in the tile, so it carries on while the slide changes.
let lastPress = null;
document.addEventListener("pointerdown", e => { lastPress = { x: e.clientX, y: e.clientY, t: e.timeStamp, on: e.target instanceof Element ? e.target.closest(".ans,.duo-imgs button") : null }; }, { capture: true, passive: true });
// It's drawn in the next frame, with that frame's own layout, so the tap itself stays as quick as before.
function bloom(btn){
  const stage = btn && btn.isConnected && !calm() && btn.closest(".stage"); if (!stage) return;
  const press = lastPress && lastPress.on === btn && performance.now() - lastPress.t < 1000 ? lastPress : null;
  requestAnimationFrame(() => {
    setTimeout(() => hush(2400), 0);   // after this frame is painted
    const r = btn.getBoundingClientRect(), s = stage.getBoundingClientRect(), size = Math.round(Math.max(r.width, r.height) * 1.6);
    const at = press || { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    const g = document.createElement("i"); g.className = "bloom"; g.setAttribute("aria-hidden", "true");
    g.style.cssText = "width:" + size + "px;height:" + size + "px;left:" + Math.round(at.x - s.left - size / 2) + "px;top:" + Math.round(at.y - s.top - size / 2) + "px";
    for (const o of stage.querySelectorAll(".bloom")) o.remove();
    g.addEventListener("animationend", () => g.remove()); stage.append(g);
  });
}
// Ambient motion only runs on the slides on screen, and stops while Verd is in the background.
const awake = "IntersectionObserver" in window ? new IntersectionObserver(es => { for (const e of es) e.target.classList.toggle("awake", e.isIntersecting); }) : null;
const stillNow = () => document.documentElement.classList.toggle("still", document.visibilityState === "hidden");
document.addEventListener("visibilitychange", stillNow); stillNow();
// The drift also holds still while a vote lands and its verdict comes in, so the tiles have the phone to themselves.
let hushT = 0;
function hush(ms){ const h = document.documentElement; h.classList.add("hush"); clearTimeout(hushT); hushT = setTimeout(() => h.classList.remove("hush"), ms); }
// Let the browser paint the tap first, then do the work (keeps every tap well under 100 ms).
const afterPaint = fn => requestAnimationFrame(() => setTimeout(fn, 0));
const idle = fn => "requestIdleCallback" in window ? requestIdleCallback(fn, { timeout: 2000 }) : setTimeout(fn, 600);
// View Transitions where the browser has them (Safari 18+, Chrome); otherwise the change just happens.
function withTransition(update){
  if (!document.startViewTransition || calm() || document.hidden) return update();
  const root = document.documentElement; root.classList.add("vt");
  document.startViewTransition(update).finished.finally(() => root.classList.remove("vt"));
}

// ---------- Streaks with freezes ----------
// The rules live in core.js (streakOn, answerOn, streakNote). A streak saved under the old, stricter rules
// (a freeze every 7 days in a row) gets the starting freeze too.
function streakState(){
  const s = store.get("streakState", null);
  if (!s) return { ...NO_STREAK };
  return s.v === 2 ? s : { ...s, freezes: Math.max(s.freezes || 0, FREEZES.start) };
}
const streakNow = () => streakOn(streakState(), today);
function bumpStreak(){
  const answered = Object.keys(myVotes).length, { state, used, earned } = answerOn(streakState(), today, answered);
  store.set("streakState", { ...state, v: 2 });
  if (used) toast("Streak freeze used. Your " + state.streak + "-day streak is safe.");
  else if (earned){ toast(answered + " days answered. You earned a streak freeze."); haptics.streak(); }
}

function recapData(){
  const days = []; for (let n = today; n > today-7; n--) if (myVotes[dayKey(n)]) days.push(n);
  if (!days.length) return null;
  const withShare = days.filter(n => typeof myVotes[dayKey(n)].share === "number");
  const maj = withShare.filter(n => myVotes[dayKey(n)].majority).length;
  const rarest = [...withShare].sort((a,b)=>myVotes[dayKey(a)].share - myVotes[dayKey(b)].share)[0];
  return { answered: days.length, known: withShare.length, maj, rarest, s: streakNow().current };
}

const HIDE_AT = 3; // reports needed to hide a post for everyone
function codeFrom(s){ let h=2166136261; for(const c of String(s)){ h^=c.charCodeAt(0); h=Math.imul(h,16777619)>>>0; } const A="ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; let o=""; for(let i=0;i<6;i++){ o+=A[h%32]; h=Math.floor(h/32)^(i*7919); h>>>=0; } return o; }
const norm = s => String(s||"").trim().toLowerCase();
// Topics people can search and browse. A post's topic is guessed from its words.
const TOPICS = [
  ["school", "School", /school|class|teacher|homework|\btests?\b|exam|college|grades?\b|summer break/i, 4],
  ["food", "Food", /food|\beat|pizza|burger|taco|cereal|pineapple|breakfast|lunch|dinner|snack|drink|coffee|fries|ketchup|chicken/i, 6],
  ["style", "Style", /hair|outfit|\bfit\b|shoes|sneaker|socks|sandals|\bwear|style|jacket|nails|drip|tattoo|clothes/i, 5],
  ["dating", "Dating", /\bdate|dating|crush|text(ing)? back|boyfriend|girlfriend|relationship|\bex\b|love|situationship/i, 1],
  ["sports", "Sports", /\bnba\b|\bnfl\b|soccer|football|basketball|baseball|\bteam\b|\bgoat\b|lebron|messi|sport|gym/i, 2],
  ["music", "Music", /song|music|album|rapper|artist|concert|playlist|spotify|\bbeat\b/i, 0],
  ["money", "Money", /money|\$|rich|\bjob\b|\bwork|\bpay|\btip|\bbuy|price|expensive|save|billion|million/i, 7],
  ["tech", "Tech", /phone|iphone|android|\bai\b|\bapps?\b|gaming|video game|tiktok|instagram|internet|online|robot/i, 3],
  ["rather", "Would you rather", /would you rather|\brather\b/i, 4],
  ["takes", "Hot takes", /overrated|underrated|hot take|unpopular|honestly|lowkey|highkey/i, 1],
  ["future", "Space & future", /\bspace\b|\bmars\b|planet|alien|future|time travel|extinct/i, 0],
  ["life", "Everyday life", /\bsleep|shower|\bbed\b|morning|\bnight\b|weekend|routine|chores/i, 2]
];
// Each topic's sign on its tile in Search. The tiles share one colour, so the sign is what tells them apart.
const TOPIC_SIGN = { school: "🏫", food: "🍕", style: "👟", dating: "💬", sports: "🏀", music: "🎧", money: "💸", tech: "📱", rather: "🤔", takes: "🔥", future: "🚀", life: "☀️" };
const catOf = text => { const t = TOPICS.find(([, , re]) => re.test(text || "")); return t ? t[0] : "takes"; };
const topicName = id => (TOPICS.find(t => t[0] === id) || TOPICS.find(t => t[0] === "takes"))[1];
const topicOfDay = n => qFor(n)[2] || catOf(qFor(n)[0]);
// Daily questions that are out (today's and before), newest first. Once the list loops, a question shows once, at its latest day.
function aired(){ const out = [], had = new Set(), cap = Object.keys(rows()).length; for (let n = today; n >= 0 && out.length < cap; n--){ const q = qFor(n)[0]; if (!had.has(q)){ had.add(q); out.push(n); } } return out; }
// Days until the next question that passes test(day), or 0 if none comes up in the next loop.
function daysUntil(test){ for (let k = 1, cap = Object.keys(rows()).length; k <= cap; k++) if (test(today + k)) return k; return 0; }
// Tomorrow's topic: the database's word for it once asked today, else worked out like the question.
const tomorrowTopic = () => { const t = store.get("nextTopic", null); return t && t.day === todayKey ? t.topic : topicOfDay(today + 1); };
const dateLabel = n => n === today ? "Today" : n === today - 1 ? "Yesterday" : new Date(START + n * DAY_MS).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function combinePosts(postDocs, voteDocs, reportDocs, commentDocs, photoDocs){
  const byId = {}, cById = {};
  for (const items of postDocs) for (const p of items) byId[p.id] = {...p, cat: p.cat || catOf(p.text), yes:0, no:0, reports:0, comments:[]};
  for (const items of (commentDocs||[])) for (const c of items) if (byId[c.post]) cById[c.id] = {...c, reports:0};
  for (const v of voteDocs) for (const id in v) if (byId[id]) { v[id] > 0 ? byId[id].yes++ : byId[id].no++; }
  for (const r of reportDocs) for (const id in r) { if (byId[id]) byId[id].reports++; else if (cById[id]) cById[id].reports++; }
  for (const c of Object.values(cById).sort((a,b)=>a.t-b.t)) byId[c.post].comments.push(c);
  for (const m of (photoDocs||[])) for (const id in m) if (byId[id]) byId[id].imgs = m[id];
  return Object.values(byId).sort((a,b) => b.t - a.t);
}

function askClaude(db, uid){
  const me = codeFrom(uid); const state = { posts:{}, votes:{}, reports:{}, comments:{}, photos:{} }; let cb = () => {};
  const emit = () => cb(combinePosts(Object.values(state.posts), Object.values(state.votes), Object.values(state.reports), Object.values(state.comments), Object.values(state.photos)), state.votes[uid] || {}, state.reports[uid] || {});
  const sub = (name, field, key) => db.collection(name).onSnapshot(s => { state[key] = {}; for (const d of s.docs) state[key][d.id] = (d.data()||{})[field] || (field==="items"?[]:{}); emit(); }, () => {});
  sub("posts","items","posts"); sub("pvotes","v","votes"); sub("reports","r","reports"); sub("comments","items","comments"); sub("photos","m","photos");
  async function merge(name, field, fn){ const ref = db.doc(name+"/"+uid); const s = await ref.get(); const cur = (s.exists && (s.data()||{})[field]) || (field==="items"?[]:{}); await ref.set({[field]: fn(cur)}); }
  return {
    me,
    watch(f){ cb = f; emit(); },
    post: item => merge("posts","items", cur => [...cur, item].slice(-50)),
    // photos live in their own document, newest 5 photo posts per person, so the shared data stays small
    photo: (id, imgs) => merge("photos","m", cur => { const keep = Object.keys(cur).slice(-4); const out = {}; for (const k of keep) out[k] = cur[k]; out[id] = imgs; return out; }),
    comment: item => merge("comments","items", cur => [...cur, item].slice(-200)),
    vote: (id, v) => merge("pvotes","v", cur => ({...cur, [id]: v})),
    report: id => merge("reports","r", cur => ({...cur, [id]: 1}))
  };
}

function askLocal(){
  const me = codeFrom(voterId()); let cb = () => {};
  const S = { posts: store.get("askPosts", []), votes: store.get("askVotes", {}), reports: store.get("askReports", {}), comments: store.get("askComments", []), photos: store.get("askPhotos", {}) };
  const emit = () => cb(combinePosts([S.posts],[S.votes],[S.reports],[S.comments],[S.photos]), S.votes, S.reports);
  return {
    me,
    watch(f){ cb = f; emit(); },
    async post(item){ S.posts.push(item); store.set("askPosts", S.posts); emit(); },
    async photo(id, imgs){ const keep = Object.keys(S.photos).slice(-4); const out = {}; for (const k of keep) out[k] = S.photos[k]; out[id] = imgs; S.photos = out; store.set("askPhotos", out); emit(); },
    async comment(item){ S.comments.push(item); store.set("askComments", S.comments); emit(); },
    async vote(id, v){ S.votes[id] = v; store.set("askVotes", S.votes); emit(); },
    async report(id){ S.reports[id] = 1; store.set("askReports", S.reports); emit(); }
  };
}

// "For you" ranking: posts you haven't judged yet, in topics you care about, still fresh, and splitting people close to 50/50.
function rank(list){
  const catVotes = {};
  for (const p of ask.posts) if (ask.api && (ask.myVotes[p.id] || p.author === ask.api.me)) catVotes[p.cat] = (catVotes[p.cat]||0) + 1;
  const now = Date.now();
  const score = p => {
    const total = totalOf(p), hours = (now - p.t) / 3600000;
    const fresh = Math.exp(-hours / 36);                       // fades over a day and a half
    const topic = Math.min(catVotes[p.cat] || 0, 5) * 0.25;   // your interests
    const unseen = ask.myVotes[p.id] || p.author === ask.api.me ? 0 : 1;
    const split = p.yes == null ? (p.close ? 1 : 0) : total >= 3 ? 1 - Math.abs(p.yes - p.no) / total : 0; // close calls are interesting
    const talk = Math.log1p(total + 2 * p.comments.length) * 0.3;
    return unseen * 1.5 + fresh * 2 + topic + split * 0.8 + talk;
  };
  return list.map(p => [score(p), p]).sort((a,b) => b[0]-a[0]).map(x => x[1]);
}

// ---------- App state ----------
let today = dayNum(), todayKey = dayKey(today);
let [question, options] = qFor(today);
let myVotes = store.get("myVotes", {});
let res = null, yres = null;   // today's and yesterday's results (see Backends for the shape)
let backend = null, ready = null, order = [], animate = null, jumpTo = null, sheetPost = null;
// ---------- Today, by the database's clock ----------
// On the live site the database says which day it is, today's question, when the next one opens and tomorrow's
// topic. If it's another day, or another question than this phone painted (an editor queued one), Verd starts again
// on the right one. An answer tapped on the old copy is never sent: it's taken back and the toast says to tap again.
let dayOk; const dayChecked = new Promise(r => { dayOk = r; });
async function checkToday(){
  let q = null;
  try{ q = await Promise.race([backend.question(), new Promise(r => setTimeout(r, 4000))]); }catch{}
  if (!q || !q.today) return true;   // offline or slow: go with what's on screen
  const n = dayIndex(q.today, DATA.start);
  store.set("serverDay", { n, until: q.next_at });
  if (q.next_topic) store.set("nextTopic", { day: q.today, topic: q.next_topic });
  const changed = learnQ(q); pruneQ();
  if (n === today && !changed){ renderEnd(); return true; }
  const mine = myVotes[todayKey];
  if (n === today && mine && store.get("sent") !== todayKey){
    delete myVotes[todayKey]; store.set("myVotes", myVotes);
    store.set("outbox", store.get("outbox", []).filter(x => x.d !== todayKey)); store.set("tapAgain", true);
  }
  const mark = q.today + "|" + q.text;   // once: a phone whose clock is far off doesn't reload forever
  try{ if (sessionStorage.getItem("verdDay") === mark) return true; sessionStorage.setItem("verdDay", mark); }catch{ return true; }
  location.reload(); return false;
}
// The last 30 days' questions, once a day, for yesterday's verdict and search.
async function checkArchive(){
  if (!backend.archive || store.get("archived") === todayKey) return;
  try{ for (const q of await backend.archive()) learnQ(q); store.set("archived", todayKey); }catch{}
}
function guessCountry(){
  const saved = store.get("country"); if (saved) return saved;
  const langs = navigator.languages || [navigator.language || ""];
  for (const l of langs){ const m = /-([A-Z]{2})$/i.exec(l); if (m && COUNTRIES[m[1].toUpperCase()]) return m[1].toUpperCase(); }
  return "XX";
}
// Your place: country for everyone; state and city only once you're known to be 13 or older (see ageOk).
const myPlace = () => { const ok = ageOk(); return { city: ok ? store.get("city", "") : "", state: ok ? store.get("state", "") : "", country: guessCountry() }; };
// ---------- Age: one neutral question before state and city ----------
// A child's city counts as personal information, so state and city are only kept and sent for people 13 and older.
// The question doesn't hint at the cut-off, the answer stays on this phone, and once given it can't be changed here.
const bornAt = () => { const m = /^(\d{4})-(\d{2})$/.exec(store.get("born", "")); return m ? +m[1] * 12 + (+m[2] - 1) : null; };
// The day isn't asked, so the month of the 13th birthday still counts as 12.
function ageOk(){ const b = bornAt(), now = new Date(); return b != null && now.getFullYear() * 12 + now.getMonth() - b > 13 * 12; }
// Someone who said they're under 13: country only, and no suggestions, the one place where words someone writes reach the server.
const under13 = () => bornAt() != null && !ageOk();
const canSuggest = () => !!(backend && backend.suggest) && !under13();
const friends = () => store.get("friends", []);
// First names from invite links. They're kept on this phone only.
// The name a friend gave themselves (from the database, once you're friends), else the one you typed for them.
const nick = c => store.get("names", {})[c] || store.get("nicks", {})[c] || "";
const keepNames = rows => { const add = Object.fromEntries((rows || []).filter(r => r && r.code && r.name).map(r => [r.code, r.name]));
  if (Object.keys(add).length) store.set("names", { ...store.get("names", {}), ...add }); };
// On the live site the database has your friends. fr: what my_friends last said (kept on this phone, so Me shows it at
// once). fv: what your friends answered today (friends_votes). Both null until there's an account (see loadFriends).
let fr = store.get("fr", null), fv = null;
// Where each friend was added: "live" (the database has it), "queued" (added on this phone, waiting to be sent,
// see sendQueued), "bad" (the database has nobody with that code), or "device" and "preview" for a stand-in code
// from before Verd went live. A stand-in doesn't exist in the database, so that friend is asked for a new link,
// and the stand-in is never sent there.
function addedIn(c){ return store.get("addedIn", {})[c] || "device"; }
function setAddedIn(c, how){ const a = store.get("addedIn", {}); if (how) a[c] = how; else delete a[c]; store.set("addedIn", a); }
// An invite can open before the backend is picked, but whether Verd is live is known from the start.
const modeNow = () => backend ? backend.mode : LIVE ? "live" : "device";
function liveFriends(){ return friends().filter(c => addedIn(c) === "live"); }
// Every change to the list on this phone counts up, so a list read from the database while it changed is read again.
let frEdits = 0;
// Adds a friend on this phone. On the live site that's a friend request (or a yes to theirs), sent once this phone
// has an account: the promise settles once it has been tried. how: where it was added, if not the usual.
function addFriend(c, how){
  frEdits++;
  setAddedIn(c, how || (modeNow() === "live" ? "queued" : modeNow()));
  store.set("friends", [...friends().filter(x => x !== c), c]);
  return backend && backend.setFriends ? backend.setFriends() : Promise.resolve();
}
function dropFriend(c){
  frEdits++;
  const nicks = store.get("nicks", {}); delete nicks[c]; store.set("nicks", nicks); setAddedIn(c, null);
  store.set("friends", friends().filter(x => x !== c));
}
// Friends added here wait as "queued" until this phone has an account, then go to the database one at a time.
// sentNow: what the database said for each (friends now, or a request sent). qErr: why one is still waiting.
const sentNow = {}, qErr = {};
async function sendQueued(add){
  for (const c of friends().filter(x => addedIn(x) === "queued")){
    try{
      const r = await add(c); delete qErr[c]; sentNow[c] = r; keepNames([r]);
      if (addedIn(c) === "queued") setAddedIn(c, "live");
    }catch(e){
      const m = (e && e.message) || "";
      qErr[c] = /no such person/.test(m) ? "none" : /list is full/.test(m) ? "full" : /enough friend requests/.test(m) ? "limit" : /paused/.test(m) ? "paused" : "offline";
      if (qErr[c] === "none" && addedIn(c) === "queued") setAddedIn(c, "bad");
      if (qErr[c] === "offline") return;   // no connection: the rest wait for the next try too
    }
  }
}
// Your friend code. Codes from the database and stand-in codes from before it existed are kept apart,
// so an invite never carries a code that won't work.
const myCode = () => store.get("myCode:" + (backend ? backend.mode : ""), "");
const ownCode = c => c === codeFrom(voterId()) || ["live", "preview"].some(m => store.get("myCode:" + m, "") === c);
const SCOPES = [["world","World"],["country","Country"],["state","State"],["city","City"],["friends","Friends"]];
// Under 13 there's no state or city, so those tabs and audiences aren't offered.
// Signed in with Google, Friends comes first: friends' posts are what that person opened Verd for.
const scopes = () => { const l = under13() ? SCOPES.filter(([k]) => k !== "state" && k !== "city") : SCOPES;
  return signedInReal ? [l[l.length - 1], ...l.slice(0, -1)] : l; };
// Slide colours: violet, crimson, green, ink, blue, pink, rust, teal. Each is dark enough that white text passes
// WCAG AA (4.5:1) on both ends of its gradient, under the sheen. tests/contrast.mjs checks every pair (#verd-data).
// People's own posts: the colour each writer picks (a post keeps its number, so this list only ever grows).
const COLORS = DATA.colors;
// A new post starts on ink (number 3), not a random colour: colour is for people who choose one (Heaton, 2026-11-30).
const POST_START_COLOR = 3;
// Verd's own slides use a few calm colours (Heaton, 2026-11-30): navy for the daily question, yesterday's and every
// past one, graphite for people and places. Green stays the accent.
const HOUSE = DATA.house;
const hue = (e, c) => { e.style.setProperty("--c0", c[0]); e.style.setProperty("--c1", c[1]); return e; };
const hash = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
const ask = { api: null, posts: [], myVotes: {}, myReports: {}, flipped: {}, scope: "world" };
const signOf = p => p.yes > p.no ? 1 : p.yes < p.no ? -1 : 0;
// How many judged a post. The live database sends the split only once you've judged (or it's yours).
const totalOf = p => p.total ?? (p.yes + p.no);
// Posting on the live site opens once Verd has a moderator and Google sign-in is switched on.
let signInReady = false;
// Signed in with Google (not just the anonymous account every answer makes), and whether you've picked a tab yourself.
let signedInReal = false, pickedScope = false;
// Signed in with friends' posts to see: open on Friends, with today's question one tab over. Signed out,
// or with nothing from friends yet, Verd opens on today's question as always. Never once you've picked a tab.
function friendsFirst(){
  if (!signedInReal || pickedScope || ask.scope !== "world" || !ask.api || !friends().length || $("feed").scrollTop > 40) return;
  if (!ask.posts.some(p => p.scope === "friends" && p.author !== ask.api.me && visible(p, true))) return;
  ask.scope = "friends"; order = []; renderTop(); renderFeed(); $("feed").scrollTop = 0;
}
const postingOpen = () => !!ask.api && (!ask.api.live || (ask.api.open && signInReady));
const ICON = {
  comment: '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 0 1-11.800 7L4 20l1-4.200A8 8 0 1 1 20 12z"/></svg>',
  share: '<svg viewBox="0 0 24 24"><path d="M12 15V4M8 8l4-4 4 4M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/></svg>',
  save: '<svg viewBox="0 0 24 24"><path d="M12 4v11M8 11l4 4 4-4M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/></svg>',
  flag: '<svg viewBox="0 0 24 24"><path d="M5 21V4M5 4h11l-2 4 2 4H5"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 7V4h4v3M6 7l1 13h10l1-13"/></svg>'
};
function el(tag, cls, text){ const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function iact(icon, label, text, fn){ const b = el("button", "iact"); b.innerHTML = ICON[icon]; b.setAttribute("aria-label", label); if (text) b.append(el("span", "", text)); b.onclick = fn; return b; }
function ago(t){ const m = Math.max(1, Math.round((Date.now() - t) / 60000)); return m < 60 ? m + "m" : m < 1440 ? Math.round(m / 60) + "h" : Math.round(m / 1440) + "d"; }
function sizeClass(text){ return text.length > 105 ? " s" : text.length > 55 ? " m" : ""; }
// Safari only shows :active (the press squish) if a touchstart listener exists.
document.addEventListener("touchstart", () => {}, { passive: true });

// ---------- Feed ----------
function visible(p, anyScope){
  const pl = myPlace(), mine = p.author === ask.api.me;
  if ((p.reports >= HIDE_AT && !mine) || ask.myReports[p.id] || (!anyScope && p.scope !== ask.scope)) return false;
  if (p.scope === "friends") return mine || friends().includes(p.author);
  if (p.scope === "city") return p.country === pl.country && norm(p.city) === norm(pl.city) && norm(p.state) === norm(pl.state);
  if (p.scope === "state") return p.country === pl.country && norm(p.state) === norm(pl.state);
  if (p.scope === "country") return p.country === pl.country;
  return true;
}
function placeLabel(p){
  return p.scope === "friends" ? "Friends" : p.scope === "city" ? p.city : p.scope === "state" ? p.state : p.scope === "country" ? COUNTRIES[p.country] : "World";
}
// The order is frozen while you browse, so posts never jump under your thumb. New posts join at the end.
function syncOrder(){
  const vis = ask.api ? ask.posts.filter(p => visible(p)) : [];
  const ids = new Set(vis.map(p => p.id));
  order = order.filter(id => ids.has(id));
  if (jumpTo && ids.has(jumpTo) && !order.includes(jumpTo)) order.unshift(jumpTo);
  order.push(...rank(vis.filter(p => !order.includes(p.id))).map(p => p.id));
  order = order.slice(0, 40);
}
function currentId(){ const f = $("feed"); if (!f.children.length || !f.clientHeight) return null; const s = f.children[Math.round(f.scrollTop / f.clientHeight)]; return s ? s.dataset.id : null; }

function shell(id, color){ const s = hue(el("section", "slide"), color); s.dataset.id = id; return s; }
function answers(id, labels, results, mineIdx, onTap, anim, landed){
  const box = el("div", "answers" + (labels.length > 2 ? " stack" : ""));
  labels.forEach((label, i) => {
    const b = el("button", "ans" + (mineIdx === i ? " mine" : ""));
    const fill = el("i", "fill"); b.append(fill, el("span", "alabel", label));
    if (anim && mineIdx === i) b.classList.add("pop");
    if (results){
      const p = el("span", "apct"); b.append(p); b.disabled = true;
      const set = () => { fill.style.transform = (labels.length > 2 ? "scaleX(" : "scaleY(") + results[i] / 100 + ")"; };   // transform only: no layout per frame
      if (anim){ countUp(p, results[i], "%", () => { p.classList.add("land"); if (landed) landed(b, i); }); requestAnimationFrame(() => requestAnimationFrame(set)); }
      else { p.textContent = results[i] + "%"; set(); }
    } else if (mineIdx >= 0) b.disabled = true;   // answered: locked in while the count comes
    else b.onclick = () => onTap(i, b);
    box.append(b);
  });
  return box;
}

// Where today's question stands (see dayState in core.js). Every line below only says what is known.
function todayState(){
  const mine = myVotes[todayKey];
  if (mine && !backend) return "loading";
  return dayState({ mine: mine ? mine.choice : null, mode: backend && backend.mode, res, failed: netDown, waiting: !!(backend && backend.waiting && backend.waiting(todayKey)) });
}
const placeNames = () => { const p = myPlace(); return { city: p.city, state: p.state, country: COUNTRIES[p.country] }; };
function verdict(state, mine){
  if (state === "device") return ["Your answer is saved.", "Live results aren't switched on yet, so there's no verdict to show."];
  if (state === "offline") return ["Your answer is saved.", "It counts as soon as you're back online."];
  if (state === "loading" || state === "counting") return ["Your answer is in.", "Counting the votes…"];
  if (state === "error") return ["Your answer is in.", "Couldn't load the count right now."];
  if (state === "locked"){ const [a, b] = lockedLines(res); return [a, b + (mine.guess ? " Your guess is saved." : "")]; }
  const counts = countsOf(res.world), teaser = pickTeaser(res, mine.choice, placeNames());
  if (mine.guess) return [guessLine(mine.guess, shares(counts)[mine.choice]), teaser || flavor(counts, mine.choice)];
  return [verdictMain(counts, mine.choice), teaser];
}
// Remember how your answer did once the real count is in (for badges, your week and your opinion type).
function noteShare(key, r){
  const mine = myVotes[key], c = countsOf(r && r.world); if (!mine || !c || !r.visible) return;
  const share = shares(c)[mine.choice], majority = c[mine.choice] === Math.max(...c);
  if (mine.share === share && mine.majority === majority) return;
  mine.share = share; mine.majority = majority; store.set("myVotes", myVotes); checkBadges();
}
const nextIn = () => countdown(nextOpen(today, DATA.start, store.get("serverDay", null)) - Date.now());

// The line at the bottom of today's slide. null means the count is on its way: a placeholder bar shows instead.
function dailyFoot(){
  const mine = myVotes[todayKey];
  if (!mine){
    const counted = backend ? backend.mode !== "device" : LIVE || !!(window.claude && window.claude.use);
    if (counted && !res && !netDown) return null;
    const line = promptLine(res, backend && backend.mode);
    return line === "Tap your answer." ? "No account needed. Tap your answer." : line;
  }
  return guessing(mine) ? "Your answer is saved." : "Next question in " + nextIn();
}
const guessing = mine => !!(mine && backend && backend.mode !== "device" && mine.guess == null && !mine.seen);
// Today's slide moves through: open → (tap) guess → (tap) reveal. With no database there's no guess,
// because there will be nothing to check it against.
// What today's slide shows, as plain data. Two models with the same key look identical on screen.
function dailyModel(){
  const mine = myVotes[todayKey], state = todayState(), g = guessing(mine);
  const counts = state === "revealed" && !g ? countsOf(res.world) : null;
  const n = res && res.world ? res.world.n : 0, min = (res && res.min && res.min.world) || CONFIG.min.world;
  return {
    choice: mine ? mine.choice : -1, guessing: g, share: !!mine && !g, foot: dailyFoot(),
    lines: g ? ["Quick guess before the reveal.", "How many people picked " + options[mine.choice] + "?"] : mine ? verdict(state, mine) : null,
    results: counts ? shares(counts) : null,
    // Under the verdict: how many answered, counted live. Before the minimum: how far along the count is.
    // "Live" only while the numbers really are coming in: not offline, and not from this phone's saved copy.
    live: counts ? { n: num(n) + (n === 1 ? " answer" : " answers"), on: !!backend && backend.mode === "live" && !netDown && !res.stale && navigator.onLine } : null,
    meter: !g && state === "locked" ? { n: Math.min(n, min), min } : null,
    wait: !g && (state === "loading" || state === "counting"),   // the count is on its way
    retry: state === "error",
    reveal: !!counts && !mine.seen,   // the first time you see this verdict
    friends: friendsLine(mine, g)     // which friends answered, and once you have, who picked what (see friendsSlide)
  };
}
const modelKey = m => JSON.stringify({ ...m, reveal: 0, foot: 0 });   // the footer line is updated on its own
const setFoot = (e, text) => { if (!e) return; const was = e.classList.contains("sk"); e.classList.toggle("sk", text == null); e.textContent = text == null ? "Loading" : text;
  if (text == null) e.classList.remove("settle"); else if (was) settle(e); };
// A placeholder becoming its words cross-fades (.settle in index.html): the bar fades out as the words fade in.
function settle(e){ if (calm()) return; const t = document.createElement("span"); t.textContent = e.textContent; e.replaceChildren(t); e.classList.add("settle"); }
function dailySlide(m = dailyModel()){
  const s = shell("daily", HOUSE.question), body = el("div", "sbody"), mine = myVotes[todayKey];
  s.dataset.key = modelKey(m);
  const card = cardUp(); if (card) lift(s, card);
  if (m.guessing) s.classList.add("guessing");   // its second line is the guess's own question, kept at every size
  body.append(el("div", "kicker", "Today's question · No. " + (today + 1)), el("h2", "stext" + sizeClass(question), question));
  if (m.lines){ body.append(el("p", "sverdict", m.lines[0])); if (m.lines[1]) body.append(el("p", "ssub", m.lines[1])); }
  if (m.live){
    const l = el("p", "live"); if (m.live.on){ const dot = el("i"); dot.setAttribute("aria-hidden", "true"); l.append(dot); }
    l.append(el("span", "", (m.live.on ? "Live · " : "") + m.live.n)); body.append(l);
  }
  if (m.friends) body.append(friendsLineEl(m.friends));
  if (m.retry){ const b = el("button", "cta ghost", "Try again"); b.onclick = retryNow; body.append(b); }
  const foot = el("div", "sfoot"), info = el("span", "sinfo"); setFoot(info, m.foot);
  foot.append(info); const acts = el("div", "sacts");
  if (m.share) acts.append(iact("share", "Share", "Share", shareDaily), iact("save", "Save card", "", saveDaily));
  foot.append(acts);
  // VERDICT IN: stamped beside your percentage as the day's verdict lands, once a day (never after a reload or on a
  // later visit). The rest of this visit it stays on your tile.
  const stampNow = !!m.reveal && !!m.results && store.get("stampDay", "") !== todayKey;
  if (stampNow){ store.set("stampDay", todayKey); stampedOn = todayKey; }
  const box = m.guessing ? guessRow() : answers("daily", options, m.results, m.choice, vote, m.reveal, stampNow ? (b, i) => { if (i === m.choice) b.classList.add("stamp"); } : null);
  if (!stampNow && m.results && stampedOn === todayKey && box.children[m.choice]) box.children[m.choice].classList.add("stamped");
  if (m.wait) box.classList.add("wait");
  if (m.results) box.classList.add("counted");
  s.append(body, box);
  if (m.meter){
    const mt = el("div", "meter"), segs = el("div", "segs"); segs.setAttribute("aria-hidden", "true");
    for (let i = 0; i < m.meter.min; i++) segs.append(el("i", i < m.meter.n ? "on" : ""));
    mt.append(segs, el("b", "", m.meter.n + " of " + m.meter.min + " answers")); s.append(mt);
  }
  s.append(foot);
  if (!m.guessing && m.choice >= 0 && !m.wait) maybeNudge(m.reveal ? 1700 : 900);
  if (m.reveal){
    s.classList.add("reveal"); s.append(el("div", "hint", "Swipe up for more"));
    mine.seen = true; store.set("myVotes", myVotes); revealing = Date.now() + 1400; haptics.reveal();
    setTimeout(() => renderChip(true), calm() ? 0 : 700);   // the streak chip pops in with the verdict's last line
    track("results_viewed", { question: today + 1, state: "revealed" });
  }
  if (m.share) setTimeout(() => idle(prepareCard), m.reveal ? 3000 : 2500);   // drawn while you read, never during the reveal
  return s;
}
function guessRow(){
  const box = el("div", "answers guess");
  for (const [k, label] of GUESSES){ const b = el("button", "ans"); b.dataset.guess = k; b.append(el("span", "alabel", label)); b.onclick = () => guess(k, b); box.append(b); }
  return box;
}
// Re-draw only today's slide, not the whole feed, and keep the slide itself: its full-screen gradient
// stays painted and only what changed inside it is drawn again. This keeps a vote or a new count cheap.
let revealing = 0, later = null, stampedOn = null;
// If nothing visible changed (say, a new count arrives while you're choosing a guess), nothing is redrawn,
// so a button is never swapped out from under your finger.
function renderDaily(){
  const old = $("feed").querySelector('.slide[data-id="daily"]');
  if (!old) return renderFeed();
  patchDaily(old, dailyModel()); fitAll([old]);
}
// The question itself never changes during the day, so it is never taken out of the page: it stays painted
// (it is the page's first and largest paint, from index.html) and only what's around it is swapped.
function patchDaily(old, m){
  if (old.dataset.key === modelKey(m)) return setFoot(old.querySelector(".sinfo"), m.foot);
  // The footer's placeholder bar cross-fades into its words, even when the line itself is a new one.
  const fresh = dailySlide(m), ob = old.querySelector(".sbody"), fb = fresh.querySelector(".sbody"), fi = fresh.querySelector(".sinfo");
  if (old.querySelector(".sinfo.sk") && fi && !fi.classList.contains("sk")) settle(fi);
  const oq = ob && ob.querySelector(".stext"), fq = fb.querySelector(".stext");
  old.className = fresh.className + (old.classList.contains("in") ? " in" : ""); old.dataset.key = fresh.dataset.key;
  if (!oq || oq.className !== fq.className || oq.textContent !== fq.textContent) return old.replaceChildren(...fresh.childNodes);
  const kids = [...fb.childNodes], at = kids.indexOf(fq);
  for (const c of [...ob.childNodes]) if (c !== oq) c.remove();
  oq.before(...kids.slice(0, at)); oq.after(...kids.slice(at + 1));
  for (const c of [...old.childNodes]) if (c !== ob) c.remove();
  old.append(...[...fresh.childNodes].filter(c => c !== fb));
}
// A new count while the reveal is still playing waits for it to finish.
function onToday(r){
  if (r){ res = r; noteShare(todayKey, r); if (!r.stale) netDown = false; if (!r.stale && r.mine != null){ boardSoon(); friendsSoon(); } } else netDown = true;
  renderNet(); clearTimeout(later); const wait = revealing - Date.now();
  if (wait > 0) later = setTimeout(renderDaily, wait); else renderDaily();
}
// The headline for a finished day: how your answer did, or what came out on top.
function finalLine(c, o, mine){
  if (mine) return "You said " + o[mine.choice] + ". " + verdictMain(c, mine.choice);
  const lead = leader(c); return lead < 0 ? "It ended in a tie." : shares(c)[lead] > 50 ? "Most people said " + o[lead] + "." : o[lead] + " came out on top.";
}
// ---------- Today's board ----------
// Countries, and cities in your state, with enough answers today (30 each, set in the database), and how many in
// each picked your answer. Live only, once the database has your answer. Below the minimum it says so.
let board = null, boardAt = 0;
function boardSoon(){
  if (!backend || backend.mode !== "live" || !myVotes[todayKey] || Date.now() - boardAt < 60000) return;
  boardAt = Date.now();
  const place = myPlace(), n = options.length;
  Promise.all([backend.board(todayKey, n, place, "country"), place.state ? backend.board(todayKey, n, place, "city") : null])
    .then(([countries, cities]) => {
      const next = { countries: countries || [], cities }; if (JSON.stringify(next) === JSON.stringify(board)) return;
      board = next; setTimeout(() => idle(renderFeed), Math.max(0, revealing - Date.now()));   // never during the reveal
    })
    .catch(() => { boardAt = 0; });
}
const placeKey = s => String(s || "").trim().replace(/\s+/g, " ").toLowerCase();
const titleCase = s => String(s).replace(/(^|[\s-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
function boardSlide(){
  const mine = myVotes[todayKey].choice, pl = myPlace(), min = k => (res && res.min && res.min[k]) || CONFIG.min[k];
  const s = shell("board", HOUSE.people), body = el("div", "sbody"), list = el("div", "board");
  body.append(el("div", "kicker", "Today's board"), el("h2", "stext m", "Who said " + options[mine] + "?"));
  // The biggest places, plus yours if it made the board lower down.
  const rows = (all, isMe, label) => {
    const show = all.slice(0, 5), me = all.find(isMe); if (me && !show.includes(me)) show.push(me);
    for (const r of show){
      const p = shares(r.counts)[mine], d = el("div", "brow" + (isMe(r) ? " you" : "")), bar = el("i");
      bar.style.setProperty("--p", p / 100); bar.setAttribute("aria-hidden", "true");
      d.append(el("span", "", label(r)), el("b", "", p + "%"), bar); list.append(d);
    }
  };
  const notes = [], { countries, cities } = board;
  if (countries.length){
    rows(countries, r => r.place === pl.country, r => flag(r.place) + " " + (COUNTRIES[r.place] || r.place));
    if (pl.country !== "XX" && !countries.some(r => r.place === pl.country)) notes.push(COUNTRIES[pl.country] + " shows up at " + min("country") + " answers.");
  } else notes.push("No country has " + min("country") + " answers yet. Share today's question to put yours on the board.");
  if (cities && cities.length){
    list.append(el("p", "blabel", "Cities in " + titleCase(pl.state)));
    rows(cities, r => r.place === placeKey(pl.city), r => titleCase(r.place));
  } else if (cities) notes.push("No city in " + titleCase(pl.state) + " has " + min("city") + " answers yet.");
  if (list.children.length) body.append(list);
  for (const t of notes) body.append(el("p", "ssub", t));
  const foot = el("div", "sfoot"), acts = el("div", "sacts");
  acts.append(iact("share", "Share", "Share", shareDaily), iact("save", "Save card", "", saveDaily));
  foot.append(el("span", "sinfo", "Places show at " + min("country") + " answers."), acts);
  s.append(body, foot); return s;
}
function yesterdaySlide(){
  const [yq, yo] = qFor(today - 1), s = shell("yday", HOUSE.question), body = el("div", "sbody"), mine = myVotes[dayKey(today - 1)];
  const yc = countsOf(yres.world), yt = sum(yc);
  body.append(el("div", "kicker", "Yesterday's final verdict"), el("h2", "stext" + sizeClass(yq), yq), el("p", "sverdict", finalLine(yc, yo, mine)));
  const foot = el("div", "sfoot"); foot.append(el("span", "", num(yt) + (yt === 1 ? " answer" : " answers"))); foot.append(el("div", "sacts"));
  s.append(body, answers("yday", yo, shares(yc), mine ? mine.choice : -1, () => {}, false), foot);
  return s;
}
// Where your own post stands on the live site: waiting for a moderator, turned down, removed, or up.
const standing = p => p.status === "pending" ? "Waiting for review" : p.status === "rejected" ? "Not approved" + (p.reason ? ": " + p.reason : "")
  : p.status === "removed" ? "Removed" + (p.reason ? ": " + p.reason : "") : "Your post";
function postSlide(p){
  // On the live site the split arrives once you've judged (or it's yours). Before that: how many judged, and whether it's close.
  const mine = p.author === ask.api.me, my = ask.myVotes[p.id], total = totalOf(p), show = mine || !!my, yes = p.yes == null ? null : pct(p.yes, total);
  const published = !p.status || p.status === "approved";
  const s = shell(p.id, COLORS[(typeof p.color === "number" ? p.color : hash(p.id)) % COLORS.length]), body = el("div", "sbody");
  body.append(el("div", "kicker", [placeLabel(p), ago(p.t), mine ? standing(p) : "", ask.flipped[p.id] ? "Flipped since you voted" : ""].filter(Boolean).join(" · ")));
  // On the live site a photo post's photos come a moment after the post: until then their places stay empty.
  const waitPics = !p.imgs && p.photos > 0 && !!ask.api.photos;
  const imgs = p.imgs || (waitPics ? Array(p.photos).fill("") : []), duo = imgs.length === 2, labels = sideLabels(p);
  if (waitPics) fillPics(p);
  const tap = (i, b) => { if (mine) return toast("You can't vote on your own post."); bloom(b); votePost(p.id, i === 0 ? 1 : -1); };
  if (imgs.length === 1){ s.classList.add("photo"); const im = el("img", "pbg"); if (imgs[0]) im.src = imgs[0]; im.alt = ""; s.append(im); }
  if (duo){ s.classList.add("duo"); const g = el("div", "duo-imgs");
    imgs.forEach((src, i) => { const b = el("button", my && (my > 0 ? 0 : 1) === i ? "mine" : ""); if (src){ const im = el("img"); im.src = src; im.alt = labels[i]; b.append(im); } b.setAttribute("aria-label", labels[i]); if (show) b.disabled = true; else b.onclick = () => tap(i, b); g.append(b); });
    s.append(g); }
  body.append(el("h2", "stext" + (imgs.length ? " s" : sizeClass(p.text)), p.text));
  const close = p.close ?? (total >= 4 && Math.abs(yes - 50) <= 10);
  if (!published) body.append(el("p", "sverdict", p.status === "pending" ? "Only you can see this until a moderator approves it." : "Only you can see this."));
  else if (show && yes != null){ const v = !total ? "Waiting for the first verdict." : close ? "Split " + yes + "/" + (100 - yes) + ". Could go either way." : total >= 3 && yes >= 75 ? (duo ? "This one is winning." : "People are into it.") : total >= 3 && yes <= 25 ? (duo ? "That one is winning." : "People say no.") : ""; if (v) body.append(el("p", "sverdict", v)); }
  const foot = el("div", "sfoot");
  foot.append(el("span", "", show ? total + (total === 1 ? " vote" : " votes") : !total ? "Be the first to judge." : close ? "This one is splitting people. Tap to see." : total + (total === 1 ? " person" : " people") + " voted. Tap to see the verdict."));
  const live = liveComments(p), nC = live.length, acts = el("div", "sacts");
  if (show && nC){ const last = live[live.length - 1], pk = el("button", "peek"); pk.append(el("b", "", whoSaid(last)), el("span", "", last.text)); pk.onclick = () => openSheet(p.id); pk.setAttribute("aria-label", "Open comments"); body.append(pk); }
  if (published) acts.append(iact("comment", "Comments", nC ? String(nC) : "", () => openSheet(p.id)));
  // Share: a picture of the post for a group chat. Yours goes with your invite link, anyone else's with just its link.
  // Save card: just the picture, for a story.
  if (published){ acts.append(iact("share", "Share", "Share", () => sharePost(p, s)), iact("save", "Save card", "", () => savePost(p, s))); if (mine) idle(warmInvite); }
  if (!mine) acts.append(iact("flag", "Report", "", () => report(p.id)));
  if (mine && ask.api.remove) acts.append(iact("trash", "Delete your post", "", () => removeMine(p.id)));
  foot.append(acts);
  s.append(body, answers(p.id, labels, show && total && yes != null ? [yes, 100 - yes] : null, my ? (my > 0 ? 0 : 1) : -1, tap, animate === p.id), foot);
  return s;
}
// Fetches a live photo post's photos and swaps its slide for one with them, where it is.
function fillPics(p){
  ask.api.photos(p.id).then(list => {
    const old = $("feed").querySelector('.slide[data-id="' + p.id + '"]'); if (!old || !list.length) return;
    const fresh = postSlide({ ...p, imgs: list }); old.replaceWith(fresh); fitAll([fresh]); if (seen) seen.observe(fresh); if (awake) awake.observe(fresh);
  }).catch(() => {});
}
const dropLine = () => "Tomorrow's question drops in " + nextIn() + ".";
function endSlide(){
  const s = el("section", "slide end"); s.dataset.id = "end"; const body = el("div", "sbody"), pl = myPlace();
  let h = "You're caught up.", sub = null, cta = null;
  if ((ask.scope === "city" && (!pl.city || !pl.state)) || (ask.scope === "state" && !pl.state)){ h = "Where are you?"; sub = "Add your city and state to see what people near you really think."; cta = ["Set my place", () => showPage("settings")]; }
  else if (ask.scope === "friends" && !friends().length){ h = "No friends here yet."; sub = "Swap codes with a friend and judge each other's posts."; cta = ["Add a friend", () => showPage("me")]; }
  else if (!order.length && ask.scope !== "world"){ h = "Nothing here yet."; sub = postingOpen() ? "Be the first one to ask." : "Posts from people show up here."; cta = postingOpen() ? ["Post something", openCompose] : null; }
  if (sub){ const art = el("div", "eart"); art.setAttribute("aria-hidden", "true"); art.append(el("i"), el("i"), el("i")); body.append(art); }
  body.append(el("h2", "stext m", h));
  if (sub) body.append(el("p", "ssub", sub));
  else {
    // The real end of the feed: when the next question drops, and a sneak peek of what it's about.
    const next = el("p", "ssub", dropLine()), peek = el("p", "peekline"); next.dataset.tick = "drop";
    peek.append(el("span", "", "Tomorrow's topic"), el("b", "", topicName(tomorrowTopic())));
    body.append(next, peek);
    cta = !myVotes[todayKey] ? ["Answer today's question", () => openPost("daily")] : postingOpen() ? ["Post something", openCompose] : null;
  }
  if (cta){ const b = el("button", "cta", cta[0]); b.onclick = cta[1]; body.append(b); }
  s.append(body); return s;
}
// The end slide changes once you've answered (no more "Answer today's question").
function renderEnd(){ const old = $("feed").querySelector('.slide[data-id="end"]'); if (old) old.replaceChildren(...endSlide().childNodes); }
// ---------- Fitting a slide to a short screen ----------
// Safari's bars on a small iPhone, or a card above the nav, can leave a slide less room than its words need. Then the
// slide steps down a size at a time (fit1 to fit4 in index.html) until nothing runs into the logo or the answers.
// Each step is measured for every slide at once, so a whole feed costs at most five layouts.
const FITS = ["fit1", "fit2", "fit3", "fit4"];
function fits(s){
  const b = s.querySelector(".sbody"), k = b ? [...b.children].filter(e => e.offsetParent) : [];
  if (!k.length) return true;
  const o = k[0].offsetParent === b ? 0 : b.offsetTop, last = k[k.length - 1];
  return k[0].offsetTop >= o - 1 && last.offsetTop + last.offsetHeight <= o + b.clientHeight + 1;
}
function fitAll(slides){
  slides = slides.filter(s => s && s.isConnected && s.classList.contains("slide"));
  for (const s of slides){ s.classList.add("fitting"); s.classList.remove(...FITS); }
  let left = slides;
  for (const f of FITS){ left = left.filter(s => !fits(s)); if (!left.length) break; for (const s of left) s.classList.add(f); }
  for (const s of slides) s.classList.remove("fitting");
}
let fitT = 0;
addEventListener("resize", () => { cancelAnimationFrame(fitT); fitT = requestAnimationFrame(() => fitAll([...$("feed").children, ...$("dayslot").children])); });
function renderFeed(){
  const feed = $("feed"), cur = jumpTo || currentId();
  syncOrder();
  // Today's slide is patched where it is (see patchDaily); everything else is rebuilt.
  const old = feed.querySelector('.slide[data-id="daily"]'), daily = ask.scope !== "world" ? null : old ? (patchDaily(old, dailyModel()), old) : dailySlide();
  for (const c of [...feed.children]) if (c !== daily) c.remove();
  if (daily){ if (!daily.isConnected) feed.prepend(daily); if (friendsReady()) feed.append(friendsSlide()); if (board && myVotes[todayKey]) feed.append(boardSlide()); if (countsOf(yres && yres.world)) feed.append(yesterdaySlide()); }
  const byId = Object.fromEntries(ask.posts.map(p => [p.id, p]));
  for (const id of order) feed.append(postSlide(byId[id]));
  feed.append(endSlide());
  fitAll([...feed.children]);
  const keep = cur && [...feed.children].find(s => s.dataset.id === cur);
  feed.scrollTop = keep ? keep.offsetTop : 0;
  if (keep && jumpTo === cur) jumpTo = null;
  if (seen) { seen.disconnect(); for (const sl of feed.children) seen.observe(sl); }
  if (awake) { awake.disconnect(); for (const sl of feed.children) awake.observe(sl); }
  animate = null;
}
// Text eases in the first time each post comes into view. Posts are fully visible without it.
const shown = new Set();
const seen = "IntersectionObserver" in window ? new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting && e.intersectionRatio > .6 && !shown.has(e.target.dataset.id)){ shown.add(e.target.dataset.id); if (shown.size > 1) e.target.classList.add("in"); } }, { threshold: .6 }) : null;
// The tabs only filter people's posts. With no posts to filter they would be dead controls, so they don't show
// and the feed is simply today's question.
function renderTop(){
  const box = $("scopes"), show = !!ask.api && ask.posts.some(p => visible(p, true));
  if (!show) ask.scope = "world";
  box.hidden = !show; box.innerHTML = ""; if (!show) return;
  scopes().forEach(([k, l]) => { const b = el("button", "scope" + (k === ask.scope ? " on" : ""), l); b.setAttribute("role", "tab"); b.setAttribute("aria-selected", k === ask.scope);
    b.onclick = () => { pickedScope = true; ask.scope = k; order = []; renderTop(); renderFeed(); $("feed").scrollTop = 0; }; box.append(b); });
}

// ---------- Connection ----------
// A small pill in the top bar when Verd can't be reached. Answers are never lost: they wait in the outbox.
let netDown = false;   // the last try to load today's count failed
function renderNet(){
  const b = $("net"), counted = !!backend && backend.mode !== "device", off = !navigator.onLine;
  const stuck = !!(backend && backend.waiting && backend.waiting(todayKey));
  b.hidden = !counted || !(off || netDown || stuck);
  $("netText").textContent = off ? "Offline" : "Can't connect · Retry";
}
function retryNow(){ netDown = false; renderNet(); renderDaily(); if (backend && backend.retry) backend.retry(); }
$("net").onclick = () => navigator.onLine ? retryNow() : toast("You're offline. Answers are saved and sent when you're back.");
const netChanged = () => { renderNet(); if (dailyEl()) renderDaily(); };
addEventListener("online", netChanged); addEventListener("offline", netChanged);

// ---------- Actions ----------
// The tap itself only marks your answer and ticks (under 16 ms). Saving and drawing happen after that frame.
let voting = false;
function vote(i, btn, quiet){
  if (myVotes[todayKey] || voting) return; voting = true;
  if (btn){ btn.classList.add("mine"); if (!quiet){ btn.classList.add("pop"); bloom(btn); } for (const b of btn.parentNode.children) b.disabled = true; }
  if (!quiet) haptics.vote();
  afterPaint(() => commitVote(i));
}
async function commitVote(i){
  const place = myPlace(); myVotes[todayKey] = { choice: i, country: place.country, q: question }; store.set("myVotes", myVotes); bumpStreak();
  if (res) res = { ...res, mine: i };
  withTransition(() => { renderDaily(); renderEnd(); }); checkBadges();
  track("vote_cast", { question: today + 1, answers: options.length });
  if (!guessing(myVotes[todayKey])) setTimeout(() => renderChip(true), calm() ? 0 : 700);
  if (!backend) await ready;
  // On the live site an answer goes once the database has said what today's question is (see checkToday).
  if (!(await dayChecked) || !myVotes[todayKey] || myVotes[todayKey].choice !== i){ voting = false; return; }
  let ok = false;
  try{ ok = await backend.vote(todayKey, i, options.length, place); }catch{}
  voting = false;
  if (ok){ store.set("sent", todayKey); showCode(); refreshStreak(); }
  else { toast("Saved. It will count when you're back online."); renderDaily(); }
  renderNet();
  setTimeout(statsAsk, 2500);
}
function guess(k, btn){
  const mine = myVotes[todayKey]; if (!mine || mine.guess) return;
  bloom(btn);
  mine.guess = k; store.set("myVotes", myVotes);
  withTransition(renderDaily);
  if (todayState() !== "revealed") setTimeout(() => renderChip(true), calm() ? 0 : 700);
}
async function votePost(id, v){
  ask.myVotes = { ...ask.myVotes, [id]: v }; const p = ask.posts.find(x => x.id === id);
  const sign = () => { const signs = store.get("askSigns", {}); signs[id] = signOf(p) || v; store.set("askSigns", signs); };
  if (p && p.yes != null){ v > 0 ? p.yes++ : p.no++; if (p.total != null) p.total++; sign(); }
  else if (p) p.total = (p.total || 0) + 1;   // live: the split comes back with your answer
  haptics.vote(); animate = id; renderFeed();
  try{
    const r = await ask.api.vote(id, v);
    if (p && r && typeof r.yes === "number"){ p.yes = r.yes; p.no = r.no; p.total = r.yes + r.no; sign(); animate = id; renderFeed(); }
  }catch{ toast("Couldn't save your vote. Try again."); }
}
// Deleting your own post or comment: tap, then tap again within 4 seconds.
let armed = null;
async function removeMine(id){
  if (armed !== id){ armed = id; toast(id[0] === "c" ? "Tap Delete again to delete your comment." : "Tap the bin again to delete your post."); setTimeout(() => { if (armed === id) armed = null; }, 4000); return; }
  armed = null;
  try{ await ask.api.remove(id); toast("Deleted."); }catch{ toast("Couldn't delete it. Try again."); }
}
async function report(id){ ask.myReports = { ...ask.myReports, [id]: 1 }; toast("Reported. It's hidden for you."); renderFeed(); if (sheetPost) renderSheet(); try{ await ask.api.report(id); }catch{} }
function checkFlips(){ const signs = store.get("askSigns", {}); for (const p of ask.posts) if (ask.myVotes[p.id] && signs[p.id] && p.yes + p.no >= 4){ const s = signOf(p); if (s && s !== signs[p.id]) ask.flipped[p.id] = true; } }
async function copyOrShow(text, okMsg){
  try{ await navigator.clipboard.writeText(text); toast(okMsg); }
  catch{ sheetPost = null; $("stitle").textContent = "Copy this"; $("clist").hidden = true; $("cform").hidden = true; const b = $("shareBox"); b.hidden = false; b.value = text; $("sheet").hidden = false; b.focus(); b.select(); }
}
// ---------- Share: a result card image, through the share sheet ----------
// The card says how big your side is, never which side won, so friends still have to answer to find out.
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
// Share and invite links use the address the page was opened at, so they always work, unless the build names
// another one (VITE_SITE_URL).
const siteUrl = () => CONFIG.siteUrl || location.origin + location.pathname.replace(/[^/]*$/, "");
function shareLines(){
  const mine = myVotes[todayKey], counts = todayState() === "revealed" ? countsOf(res.world) : null;
  if (counts) return ["I'm with " + shares(counts)[mine.choice] + "% of " + num(sum(counts)) + " people.", "Which side are you on?"];
  return ["I answered. The verdict isn't in yet.", "What's your Verd?"];
}
function wrapText(g, text, width){
  const lines = []; let line = "";
  for (const w of text.split(" ")){ const t = line ? line + " " + w : w; if (line && g.measureText(t).width > width){ lines.push(line); line = w; } else line = t; }
  return line ? [...lines, line] : lines;
}
function drawCard(){
  const W = 1080, H = 1350, P = 88, cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const g = cv.getContext("2d"), [c0, c1] = HOUSE.question;
  let gr = g.createLinearGradient(W * .37, 0, W * .63, H); gr.addColorStop(0, c0); gr.addColorStop(1, c1); g.fillStyle = gr; g.fillRect(0, 0, W, H);
  gr = g.createRadialGradient(0, 0, 0, 0, 0, W * 1.2); gr.addColorStop(0, "rgba(255,255,255,.1)"); gr.addColorStop(.6, "rgba(255,255,255,0)"); g.fillStyle = gr; g.fillRect(0, 0, W, H);
  g.fillStyle = "#fff"; g.textBaseline = "alphabetic";
  g.font = "800 54px " + FONT; g.fillText("What's the Verd?", P, 160);
  g.font = "600 36px " + FONT; g.textAlign = "right"; g.fillText("No. " + (today + 1), W - P, 158); g.textAlign = "left";
  let size = 124, lines;   // the question, as big as fits
  do { size -= 6; g.font = "800 " + size + "px " + FONT; lines = wrapText(g, question, W - 2 * P); } while ((lines.length > 5 || lines.length * size * 1.04 > 500) && size > 56);
  const [l1, l2] = shareLines(); g.font = "700 50px " + FONT; const l1s = wrapText(g, l1, W - 2 * P);
  const n = options.length, gap = 24, pw = (W - 2 * P - gap * (n - 1)) / n, ph = 120, py = H - 330;
  const block = lines.length * size * 1.04 + 40 + l1s.length * 62 + 42;   // centre the words between the header and the answers
  let y = 200 + Math.max(40, (py - 200 - block) / 2) + size * .8;
  g.font = "800 " + size + "px " + FONT; for (const l of lines){ g.fillText(l, P, y); y += size * 1.04; }
  y += 40; g.font = "700 50px " + FONT; for (const l of l1s){ g.fillText(l, P, y); y += 62; }
  g.font = "500 42px " + FONT; g.fillText(l2, P, y);
  // the answers, without numbers
  options.forEach((o, i) => {
    const x = P + i * (pw + gap); g.beginPath(); g.roundRect ? g.roundRect(x, py, pw, ph, 28) : g.rect(x, py, pw, ph);
    g.fillStyle = "rgba(255,255,255,.16)"; g.fill(); g.strokeStyle = "rgba(255,255,255,.28)"; g.lineWidth = 2; g.stroke();
    let fs = 44; do { g.font = "700 " + fs + "px " + FONT; fs -= 2; } while (g.measureText(o).width > pw - 40 && fs > 22);
    g.fillStyle = "#fff"; g.textAlign = "center"; g.fillText(o, x + pw / 2, py + ph / 2 + fs * .36); g.textAlign = "left";
  });
  const code = myCode();
  g.font = "600 34px " + FONT; g.fillText("Answer at " + siteUrl().replace(/^https?:\/\//, "").replace(/\/$/, ""), P, code ? H - 140 : H - 100);
  if (code){ g.font = "500 34px " + FONT; g.fillText("Add me on Verd: " + code, P, H - 88); }
  return cv;
}
const cardName = () => "verd-" + (today + 1) + ".png";
function fileFromCanvas(cv, name){
  const bin = atob(cv.toDataURL("image/png").split(",")[1]), u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return new File([u8], name || cardName(), { type: "image/png" });
}
// The card is drawn ahead of time, in idle moments, so tapping Share opens the sheet straight away.
let card = null;
const cardKey = () => todayState() + "|" + shareLines()[0] + "|" + myCode();
function prepareCard(){
  if (!myVotes[todayKey]) return;
  const key = cardKey(); if (card && card.key === key) return;
  try{ drawCard().toBlob(b => { if (b) card = { key, file: new File([b], cardName(), { type: "image/png" }) }; }, "image/png"); }catch{}
}
function saveFile(file){
  try{ const a = el("a"); a.href = URL.createObjectURL(file); a.download = file.name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }catch{}
}
// One link, one picture (Heaton, 2026-12-01). Where links have their own preview picture (the share pages on
// Vercel: /q/<day> and /p/<id>, drawn by api/og.js), the share sheet gets the words and the link and no picture of
// its own: chat apps showed the attached picture and the link's picture, two of them. Copied instead (no share
// sheet), the link goes alone on the last line, where every chat app finds it.
async function shareLink(text, url){
  try{ if (navigator.share){ await navigator.share({ title: "What's the Verd?", text, url }); return; } }catch(e){ if (e && e.name === "AbortError") return; }
  copyOrShow(text + "\n" + url, "Copied. Paste it in your group chat.");
}
// Save card: just the picture, for places a link can't go, like an Instagram or TikTok story. A phone's share sheet
// gets the picture alone (Save Image is in it too); a computer saves it.
async function saveCard(file, saved){
  track("share_clicked", { what: "save_card" });
  if (!file){ toast("Couldn't make the picture. Try again."); return; }
  try{ if (navigator.canShare && navigator.canShare({ files: [file] })){ await navigator.share({ files: [file] }); return; } }catch(e){ if (e && e.name === "AbortError") return; }
  saveFile(file); toast(saved);
}
const todaysCard = () => { let file = card && card.key === cardKey() ? card.file : null; if (!file){ try{ file = fileFromCanvas(drawCard()); }catch{} } return file; };
function saveDaily(){ if (myVotes[todayKey]) saveCard(todaysCard(), "Card saved."); }
async function shareDaily(){
  if (!myVotes[todayKey]) return;
  track("share_clicked", { what: "daily", day: today + 1 });
  const [l1, l2] = shareLines(), url = inviteUrl(null, dayLink(today));
  const text = "Verd No. " + (today + 1) + ": " + question + "\n" + l1 + " " + l2 + " (No peeking before you answer.)";
  if (CONFIG.sharePages) return shareLink(text, url);
  let file = card && card.key === cardKey() ? card.file : null;
  if (!file){ try{ file = fileFromCanvas(drawCard()); }catch{} }
  try{
    if (file && navigator.canShare && navigator.canShare({ files: [file] })){ await navigator.share({ files: [file], text: text + "\n" + url }); return; }
    if (navigator.share){ await navigator.share({ title: "What's the Verd?", text, url }); return; }
  }catch(e){ if (e && e.name === "AbortError") return; }
  if (file) saveFile(file);   // no share sheet here (most computers): save the card and copy the text
  copyOrShow(text + "\n" + url, file ? "Card saved. The text is copied too." : "Copied. Paste it in your group chat.");
}

// ---------- Share a post: its own picture, through the share sheet ----------
// Anyone can share any post that's up, a friend's photos included (Heaton, 2026-12-01). Your own post goes with your
// invite link and your friend code on the picture; anyone else's goes with just a link to that post. The picture is
// the post's colour, its place, its question and its answers, on its photos if it has them. Never the votes, and
// never who wrote it.
// A post's own link. Where the site has share pages (on Vercel) it's /p/<id>, which chat apps show as a plain
// "Vote on Verd" with a picture: a World post's question and answers, and the same plain card for any other post
// (ids are easy to guess, and friends' posts are theirs; api/og.js). Elsewhere ?p=<id>.
const postLink = p => { const m = /^p(\d+)$/.exec(p.id); return !m ? siteUrl() : CONFIG.sharePages ? siteUrl() + "p/" + m[1] : siteUrl() + "?p=" + m[1]; };
// Your invite link's token, asked for ahead of time: the share sheet has to open in the same tap, with no waiting.
// Without one (not fetched yet, or no database), your own post's link carries your friend code instead.
let invTok = null, invAsking = false;
function warmInvite(){
  if (!backend || !backend.myInvite || invAsking || (invTok && Date.now() - invTok.at < 36e5)) return;
  invAsking = true;
  backend.myInvite().then(t => { if (/^[0-9a-f]{32}$/.test(t || "")) invTok = { t, at: Date.now() }; }).catch(() => {}).finally(() => { invAsking = false; });
}
const inviteTok = () => invTok && Date.now() - invTok.at < 6 * 864e5 ? invTok.t : null;
function drawPostCard(p, mine, imgs){
  const W = 1080, H = 1350, P = 88, cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const g = cv.getContext("2d"), [c0, c1] = COLORS[(typeof p.color === "number" ? p.color : hash(p.id)) % COLORS.length];
  const box = (x, y, w, h, r) => { g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h); };
  const cover = (im, x, y, w, h, r) => { g.save(); box(x, y, w, h, r); g.clip(); const k = Math.max(w / im.naturalWidth, h / im.naturalHeight), iw = im.naturalWidth * k, ih = im.naturalHeight * k; g.drawImage(im, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih); g.restore(); };
  const fade = (y0, y1, a0, a1) => { const f = g.createLinearGradient(0, y0, 0, y1); f.addColorStop(0, "rgba(0,0,0," + a0 + ")"); f.addColorStop(1, "rgba(0,0,0," + a1 + ")"); g.fillStyle = f; g.fillRect(0, y0, W, y1 - y0); };
  let gr = g.createLinearGradient(W * .37, 0, W * .63, H); gr.addColorStop(0, c0); gr.addColorStop(1, c1); g.fillStyle = gr; g.fillRect(0, 0, W, H);
  gr = g.createRadialGradient(0, 0, 0, 0, 0, W * 1.2); gr.addColorStop(0, "rgba(255,255,255,.1)"); gr.addColorStop(.6, "rgba(255,255,255,0)"); g.fillStyle = gr; g.fillRect(0, 0, W, H);
  const duo = imgs.length === 2, solo = imgs.length === 1, labels = sideLabels(p);
  // One photo fills the picture, as it fills the post, darker at the top and bottom so the words read.
  if (solo){ cover(imgs[0], 0, 0, W, H, 0); fade(0, 360, .72, 0); fade(H - 720, H, 0, .86); }
  g.fillStyle = "#fff"; g.textBaseline = "alphabetic";
  g.font = "800 54px " + FONT; g.fillText("What's the Verd?", P, 160);
  // Where it was posted (Friends, a place, or World), made to fit beside the title.
  const room = W - 2 * P - g.measureText("What's the Verd?").width - 40;
  let place = placeLabel(p) || "", ps = 38; do { ps -= 2; g.font = "600 " + ps + "px " + FONT; } while (g.measureText(place).width > room && ps > 22);
  while (place.length > 1 && g.measureText(place).width > room) place = place.slice(0, -2).trimEnd() + "…";   // a very long city
  g.textAlign = "right"; g.fillText(place, W - P, 158); g.textAlign = "left";
  // The question, as big as fits its space.
  const fit = (max, most, height) => { let size = max + 6, ls; do { size -= 6; g.font = "800 " + size + "px " + FONT; ls = wrapText(g, p.text, W - 2 * P); } while ((ls.length > most || ls.length * size * 1.04 > height) && size > 44); return { size, ls }; };
  const words = (ls, size, y) => { g.fillStyle = "#fff"; g.font = "800 " + size + "px " + FONT; for (const l of ls){ g.fillText(l, P, y); y += size * 1.04; } return y; };
  const pills = (py, ph) => { const gap = 24, pw = (W - 2 * P - gap) / 2;
    labels.forEach((o, i) => { const x = P + i * (pw + gap); box(x, py, pw, ph, 28);
      g.fillStyle = "rgba(255,255,255,.16)"; g.fill(); g.strokeStyle = "rgba(255,255,255,.28)"; g.lineWidth = 2; g.stroke();
      let fs = 44; do { g.font = "700 " + fs + "px " + FONT; fs -= 2; } while (g.measureText(o).width > pw - 40 && fs > 22);
      g.fillStyle = "#fff"; g.textAlign = "center"; g.fillText(o, x + pw / 2, py + ph / 2 + fs * .36); g.textAlign = "left"; }); };
  if (duo){
    // Two photos side by side under the question, each with its answer on it.
    const { size, ls } = fit(84, 3, 230), top = words(ls, size, 204 + size * .8) - size * .8 + 32, gap = 24, pw = (W - 2 * P - gap) / 2, ph = H - 236 - top - 36;
    imgs.forEach((im, i) => { const x = P + i * (pw + gap); cover(im, x, top, pw, ph, 28);
      g.font = "700 40px " + FONT; const tw = g.measureText(labels[i]).width + 56; box(x + 20, top + ph - 92, tw, 72, 36); g.fillStyle = "rgba(0,0,0,.6)"; g.fill();
      g.fillStyle = "#fff"; g.fillText(labels[i], x + 48, top + ph - 42); });
  } else if (solo){
    const { size, ls } = fit(96, 3, 300); words(ls, size, H - 374 - (ls.length - 1) * size * 1.04);
    pills(H - 322, 104);
  } else {
    // Words only: like today's card, the question in the middle and the answers below it.
    const py = H - 330, { size, ls } = fit(124, 5, 500);
    const y = words(ls, size, 200 + Math.max(40, (py - 200 - (ls.length * size * 1.04 + 40 + 42)) / 2) + size * .8) + 40;
    g.font = "500 42px " + FONT; g.fillText("Vote, then see how everyone split.", P, y);
    pills(py, 120);
  }
  const code = mine && /^[A-Z2-9]{6}$/.test(myCode()) ? myCode() : "", site = siteUrl().replace(/^https?:\/\//, "").replace(/\/$/, "");
  g.fillStyle = "#fff"; g.font = "600 34px " + FONT; g.fillText((duo ? "Pick one" : "Vote") + " at " + site, P, code ? H - 140 : H - 100);
  if (code){ g.font = "500 34px " + FONT; g.fillText("Add me on Verd: " + code, P, H - 88); }
  return cv;
}
// A post's photos as they are on screen, so nothing is waited for and the share sheet opens in this same tap.
const shownPhotos = (p, slide) => p.photos ? [...slide.querySelectorAll("img.pbg, .duo-imgs img")].filter(im => im.complete && im.naturalWidth) : [];
function savePost(p, slide){
  const imgs = shownPhotos(p, slide);
  if (imgs.length < (p.photos || 0)){ toast("The photos are still loading. Try again in a second."); return; }
  let file = null; try{ file = fileFromCanvas(drawPostCard(p, p.author === ask.api.me, imgs), "verd-post.png"); }catch{}
  saveCard(file, "Picture saved.");
}
async function sharePost(p, slide){
  const mine = p.author === ask.api.me, n = p.photos || 0;
  // The photos come from the post on screen, so nothing is waited for and the share sheet opens in this same tap.
  // (A link with its own picture needs none of them.)
  const imgs = shownPhotos(p, slide);
  if (imgs.length < n && !CONFIG.sharePages){ toast("The photos are still loading. Try again in a second."); return; }
  track("share_clicked", { what: mine ? "own_post" : "post" });
  const invite = mine && /^[A-Z2-9]{6}$/.test(myCode());
  const url = invite ? inviteUrl(inviteTok(), postLink(p)) : postLink(p);
  const text = p.text.trim() + "\n" + (n === 2 ? "This one or that one? " : "") + (invite ? "Vote on Verd and add me while you're there" : "Vote on Verd");
  if (CONFIG.sharePages) return shareLink(text, url);
  let file = null; try{ file = fileFromCanvas(drawPostCard(p, mine, imgs), "verd-post.png"); }catch{}
  try{
    if (file && navigator.canShare && navigator.canShare({ files: [file] })){ await navigator.share({ files: [file], text: text + "\n" + url }); return; }
    if (navigator.share){ await navigator.share({ title: "What's the Verd?", text, url }); return; }
  }catch(e){ if (e && e.name === "AbortError") return; }
  if (file) saveFile(file);   // no share sheet here (most computers): save the picture and copy the text
  copyOrShow(text + "\n" + url, file ? "Picture saved. The text is copied too." : "Copied. Paste it in your group chat.");
}

// ---------- Comments ----------
const liveComments = p => p.comments.filter(c => (c.reports < HIDE_AT || c.author === ask.api.me) && !ask.myReports[c.id]);
const whoSaid = c => c.author === ask.api.me ? "You" : friends().includes(c.author) ? friendName(c.author) : "Someone";
// A post's answers: its own two (like Lamborghini or Ferrari), This one or That one for two photos, else Yes or No.
const sideLabels = p => (p.imgs ? p.imgs.length : ask.api && ask.api.photos ? p.photos : 0) === 2 ? ["This one", "That one"] : p.opts && p.opts.length === 2 ? p.opts : ["Yes", "No"];
function openSheet(id){ sheetPost = id; $("stitle").textContent = "Comments"; $("clist").hidden = false; $("cform").hidden = false; $("shareBox").hidden = true; renderSheet(); $("sheet").hidden = false; }
function closeSheet(){ $("sheet").hidden = true; sheetPost = null; }
function renderSheet(){
  const p = ask.posts.find(x => x.id === sheetPost), box = $("clist"); if (!p) return; box.innerHTML = "";
  const list = liveComments(p), lab = sideLabels(p), my = ask.myVotes[p.id], total = p.yes + p.no;
  $("stitle").textContent = list.length ? list.length + (list.length === 1 ? " comment" : " comments") : "Comments";
  $("ssubt").textContent = (my || p.author === ask.api.me) && total ? lab[0] + " " + pct(p.yes, total) + "% · " + lab[1] + " " + (100 - pct(p.yes, total)) + "%" : "Vote first, then say why.";
  $("cinput").placeholder = my ? "Why did you pick " + lab[my > 0 ? 0 : 1] + "?" : p.author === ask.api.me ? "Add to the debate" : "Vote to join the debate";
  if (!list.length) box.append(el("p", "note", "No comments yet. Start the debate."));
  for (const c of list){ const row = el("div", "cmt"), head = el("div", "chead");
    head.append(el("b", "", whoSaid(c)));
    if (c.side === 0 || c.side === 1) head.append(el("i", c.side === 0 ? "a" : "", lab[c.side]));
    if (c.t) head.append(el("span", "", ago(c.t)));
    if (c.status && c.status !== "approved") head.append(el("span", "", c.status === "pending" ? "Waiting for review" : "Not approved"));
    if (c.author !== ask.api.me){ const r = el("button", "lnk", "Report"); r.onclick = () => report(c.id); head.append(r); }
    else if (ask.api.remove){ const r = el("button", "lnk", "Delete"); r.onclick = () => removeMine(c.id); head.append(r); }
    row.append(head, el("p", "", c.text)); box.append(row); }
}
$("sclose").onclick = closeSheet;
$("sheet").onclick = e => { if (e.target === $("sheet")) closeSheet(); };
$("cform").onsubmit = async e => {
  e.preventDefault(); const text = $("cinput").value.trim(); if (text.length < 2 || !sheetPost) return;
  if (blockedText(text)){ toast(BLOCK_MSG); return; }
  const pp = ask.posts.find(x => x.id === sheetPost), my = ask.myVotes[sheetPost];
  if (!my && !(pp && pp.author === ask.api.me)){ toast("Vote first, then say why."); return; }
  if (ask.api.live){
    if (!postingOpen()){ toast("Comments open soon."); return; }
    const post = sheetPost; if (!(await gate("comment:" + post))) return;
    $("csend").disabled = true;
    try{ const r = await ask.api.comment({ post, text }); $("cinput").value = ""; store.set("commented", true); bump("nComments"); checkBadges(); toast(r.live ? "Posted. Others can see it now." : "Sent. Others see it once a moderator approves it."); }
    catch(err){ const m = writeError(err); if (m) toast(m); else gate("comment:" + post); }
    $("csend").disabled = false; return;
  }
  const item = { id: "c-" + ask.api.me + "-" + Date.now().toString(36), post: sheetPost, author: ask.api.me, text, t: Date.now() };
  if (my) item.side = my > 0 ? 0 : 1;
  const p = ask.posts.find(x => x.id === sheetPost); if (p) p.comments.push({ ...item, reports: 0 });
  $("cinput").value = ""; renderSheet(); renderFeed();
  try{ await ask.api.comment(item); store.set("commented", true); bump("nComments"); checkBadges(); }catch{ toast("Couldn't send your comment. Try again."); }
};

// ---------- New post ----------
let cColor = 0, cScope = "world", cPhotos = [], cWait = null;
// Shrinks a photo in the browser so it loads fast and stays small (960 pixels on the live site, 640 on the phone).
// Drawing it again keeps only the picture: where and when it was taken and the camera are left behind.
// The database cuts those out too, whatever app sends the photo.
function shrink(file, max){
  return new Promise((ok, fail) => { const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => { const k = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      let q = .7, out = c.toDataURL("image/jpeg", q);
      while (out.length > 300000 && q > .3){ q -= .15; out = c.toDataURL("image/jpeg", q); }   // about 220 KB at most
      ok(out); };
    img.onerror = () => { URL.revokeObjectURL(url); fail(); }; img.src = url; });
}
$("pfile").onchange = async e => {
  for (const f of [...e.target.files].slice(0, 2 - cPhotos.length)){ try{ cPhotos.push(await shrink(f, ask.api.live ? 960 : 640)); }catch{ toast("That photo couldn't be opened."); } }
  e.target.value = ""; if (cPhotos.length) cScope = "friends"; drawCompose();
};
async function openCompose(prefill){
  if (!postingOpen()){ toast("Posting opens soon."); return; }
  if (ask.api.live && !(await gate("post"))) return;
  // How long until your next public post (the database counts it from your answer streak). The account was just
  // fetched by the gate. Missing on a database that's older than the waits: then nothing is said.
  cWait = null;
  if (ask.api.live) try{ const w = (await backend.account()).public_wait; if (w) cWait = { ...w, until: Date.now() + w.next * 1000 }; }catch{}
  cColor = POST_START_COLOR; cScope = ask.scope; cPhotos = []; drawCompose(); $("compose").hidden = false; paintStatusBar();
  if (typeof prefill === "string") $("ptext").value = prefill; $("ptext").focus();
}
function drawCompose(){
  hue($("compose"), COLORS[cColor]);
  const sw = $("swatches"); sw.innerHTML = "";
  COLORS.forEach((c, i) => { const b = el("button", "sw" + (i === cColor ? " on" : "")); b.style.background = c[0]; b.setAttribute("aria-label", "Color " + (i + 1)); b.onclick = () => { cColor = i; drawCompose(); }; sw.append(b); });
  const au = $("aud"); au.innerHTML = "";
  scopes().forEach(([k, l]) => { const b = el("button", k === cScope ? "on" : "", l); b.disabled = cPhotos.length > 0 && k !== "friends"; b.onclick = () => { cScope = k; drawCompose(); }; au.append(b); });
  const th = $("thumbs"); th.innerHTML = "";
  cPhotos.forEach((src, i) => { const t = el("div", "thumb"), im = el("img"); im.src = src; im.alt = "Photo " + (i + 1); const x = el("button"); x.append(el("span", "", "×")); x.setAttribute("aria-label", "Remove photo"); x.onclick = () => { cPhotos.splice(i, 1); drawCompose(); }; t.append(im, x); th.append(t); });
  if (cPhotos.length < 2){ const a = el("button", "addp"); a.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>'; a.setAttribute("aria-label", "Add a photo"); a.onclick = () => $("pfile").click(); th.append(a); }
  $("compose").classList.toggle("haspic", cPhotos.length > 0); $("colorRow").hidden = cPhotos.length > 0;
  // Photos are on for everyone who can post (a moderator can pause them). Nothing can check a photo the way words are
  // checked, so they go to friends only, and only friends who are signed in and 13 or older see them.
  $("photoRow").hidden = !!ask.api.live && !ask.api.photosOn;
  $("ptext").placeholder = cPhotos.length === 2 ? "Which one?" : cPhotos.length === 1 ? "Yes or no?" : "What do you want a verdict on?";
  const who = ask.api.live ? " Only friends who are signed in and 13 or older see it, and one report hides it until the moderator looks."
    : " Photo posts go to friends only for now.";
  $("cnote").textContent = cPhotos.length === 2 ? "Friends pick This one or That one." + who
    : cPhotos.length === 1 ? "Friends answer Yes or No." + who
    : "People pick one of your two answers. No names, phone numbers or anything mean about a real person.";
  $("optRow").hidden = cPhotos.length > 0;
  const pub = cWait && cScope !== "friends" && !cPhotos.length; $("awhen").hidden = !pub;
  if (pub) $("awhen").textContent = publicWaitNote(cWait, Math.ceil((cWait.until - Date.now()) / 60000));
  if (backend && backend.mode === "device") $("cnote").textContent = "Only you can see your posts until Verd goes live. " + $("cnote").textContent;
  if (ask.api.live) $("cnote").textContent = (ask.api.reviewFirst ? "A moderator checks every post before anyone else sees it, and your name is never shown. "
    : "Posts go live straight away, and your name is never shown. ") + $("cnote").textContent;
}
function closeCompose(){ $("compose").hidden = true; paintStatusBar(); }
$("cclose").onclick = closeCompose;
$("psend").onclick = async () => {
  let text = $("ptext").value.trim().replace(/\s+/g, " "); const pl = myPlace(), imgs = cPhotos.slice();
  if (imgs.length && !text) text = imgs.length === 2 ? "Which one?" : "Yes or no?";
  if (imgs.length && !friends().length){ toast("Add a friend on your profile first. Photo posts go to friends."); return; }
  if (text.length < 4){ toast("Write a little more."); return; }
  if (blockedText(text)){ toast(BLOCK_MSG); return; }
  // Your own answers, or Yes and No when both are left empty.
  const oa = $("opta").value.trim().replace(/\s+/g, " "), ob = $("optb").value.trim().replace(/\s+/g, " "), opts = !imgs.length && (oa || ob) ? [oa, ob] : null;
  if (opts && (!oa || !ob)){ toast("Fill in both answers, or leave both empty for Yes and No."); return; }
  if (opts && oa.toLowerCase() === ob.toLowerCase()){ toast("Make the two answers different."); return; }
  if (opts && (blockedText(oa) || blockedText(ob))){ toast(BLOCK_MSG); return; }
  if ((cScope === "city" && (!pl.city || !pl.state)) || (cScope === "state" && !pl.state)){ toast("Add your city and state in Settings first."); return; }
  const item = { id: ask.api.me + "-" + Date.now().toString(36), author: ask.api.me, text, color: cColor, photos: imgs.length, opts, cat: catOf(text), scope: imgs.length ? "friends" : cScope, city: pl.city, state: pl.state, country: pl.country, t: Date.now() };
  $("psend").disabled = true;
  if (ask.api.live){
    try{
      const r = await ask.api.post(item, imgs); store.set("posted", true); bump("nPosts");
      if (ask.scope !== item.scope){ ask.scope = item.scope; order = []; renderTop(); }
      jumpTo = r.id; $("ptext").value = $("opta").value = $("optb").value = ""; cPhotos = []; closeCompose(); showPage("feed"); renderFeed();
      toast(r.live ? (imgs.length ? "Posted. Your friends can see it now." : "Posted. Others can see it now.") : "Sent for review. Others see it once a moderator approves it."); checkBadges();
    }catch(err){ const m = writeError(err); if (m) toast(m); else { closeCompose(); gate("post"); } }
    $("psend").disabled = false; return;
  }
  try{
    if (ask.scope !== item.scope){ ask.scope = item.scope; order = []; renderTop(); }
    jumpTo = item.id; if (imgs.length) await ask.api.photo(item.id, imgs); await ask.api.post(item); store.set("posted", true); bump("nPosts");
    $("ptext").value = $("opta").value = $("optb").value = ""; closeCompose(); showPage("feed"); renderFeed(); toast("Posted."); checkBadges();
  }catch{ jumpTo = null; toast("Couldn't post. Check your connection and try again."); }
  $("psend").disabled = false;
};

// ---------- Accounts, for posting on the live site ----------
// Writing needs the month and year you were born (asked before signing in, so nobody under 13 hands over an
// email), a real account (Google), 13 or older, and no block. Reading, judging and reporting need none of it.
// then: what to do once that's all done ("post", "comment:<post id>" or "me"), kept through the trip to Google.
async function gate(then){
  if (under13()){ openAcct("young"); return false; }
  let a;
  try{ a = await backend.account(true); }catch{ toast("Couldn't check your account. Check your connection."); return false; }
  const born = /^(\d{4})-(\d{2})$/.exec(store.get("born", ""));
  if (!a.real){ openAcct(born ? "signin" : "age", then); return false; }
  if (!a.age_given){
    if (!born){ openAcct("age", then); return false; }
    try{ a = await backend.setBirth(+born[1], +born[2]); }catch{ toast("Couldn't save that. Check your connection."); return false; }
  }
  if (!a.age_ok){ openAcct("young"); return false; }
  if (a.blocked){ toast("Posting is blocked for this account right now."); return false; }
  return true;
}
function openAcct(mode, then){
  if (mode === "delete"){
    $("atitle").textContent = "Delete your account?";
    $("anote").textContent = "Your answers, streak, @name, friends and posts are removed for good, on every phone. This can't be undone.";
    $("aage").hidden = $("aname").hidden = true;
    const go = $("ago"); go.hidden = false; go.disabled = false; go.textContent = "Delete for good"; go.onclick = () => deleteAccount(go);
    $("acct").hidden = false; return;
  }
  const inv = then === "invite" && store.get("invite", null), who = inv && (inv.name || "A friend");
  $("atitle").textContent = inv && mode !== "age" ? who + " invited you" : { signin: "Sign in to post", age: "One question first", young: "Posting is for 13 and older" }[mode];
  $("anote").textContent = inv && mode === "signin" ? "Sign in with Google and you're friends right away. Your name is never shown to anyone."
    : inv && mode === "join" ? "Tap Join and you're friends right away. No sign-in needed."
    : mode === "signin" ? "Posts and comments come from real accounts, so the rules stick. Your name is never shown, and your birth month and year are kept with the account."
    : mode === "age" ? (inv ? "To join " + who + ", pick the month and year you were born." : "Pick the month and year you were born.")
    : "That goes for comments too. You can still answer every day, judge posts and report anything that looks wrong.";
  $("aage").hidden = mode !== "age"; $("amonth").value = $("ayear").value = "";
  // Joining from an invite asks your name too: it's what your new friend sees.
  const askName = !!inv && (mode === "signin" || mode === "join"); $("aname").hidden = !askName; if (askName) $("aname").value = store.get("myName", "");
  const go = $("ago"); go.hidden = mode === "young"; go.disabled = false;
  go.textContent = mode === "signin" ? "Continue with Google" : mode === "join" ? "Join" : "Continue";
  const named = fn => () => { if (askName){ if (blockedText($("aname").value)){ toast(BLOCK_MSG); return; } const n = cleanName($("aname").value); if (!n){ toast("Type your name first. It's what your friend sees."); $("aname").focus(); return; }
      store.set("myName", n); $("myname").value = $("addMyName").value = n; if (backend.setName) backend.setName(); } fn(); };
  go.onclick = mode === "signin" ? named(() => startSignIn(then, go)) : mode === "join" ? named(() => { go.disabled = true; acceptInvite(); }) : async () => {
    const y = $("ayear").value, m = $("amonth").value;
    if (!y || !m){ toast("Pick a month and a year."); return; }
    saveBorn(y + "-" + m); closeAcct();
    if (then === "invite") return joinInvite();
    if (await gate(then)) resume(then);
  };
  $("acct").hidden = false;
}
function closeAcct(){ $("acct").hidden = true; }
$("aclose").onclick = closeAcct;
$("acct").onclick = e => { if (e.target === $("acct")) closeAcct(); };
async function startSignIn(then, b){
  store.set("afterSignIn", then || "me");
  store.set("draft", then === "post" ? $("ptext").value : then && then.startsWith("comment:") ? $("cinput").value : "");
  b.disabled = true;
  const r = await backend.signIn();
  if (r === "away") return;
  b.disabled = false;
  toast(r === "linking off" ? "Signing in isn't fully switched on yet. Try again later." : "Couldn't start signing in. Check your connection.");
}
// Back on this page from Google with the Back button: the buttons work again.
addEventListener("pageshow", e => { if (e.persisted) for (const id of ["ago", "acctBtn"]) $(id).disabled = false; });
function resume(then){
  const d = store.get("draft", ""); store.set("draft", null);
  if (then === "post") openCompose(d || undefined);
  else if (then && then.startsWith("comment:")){ openSheet(then.slice(8)); if (d) $("cinput").value = d; }
  else if (then === "me") showPage("settings");
}
// The database's refusals, in plain words. null: the gate deals with it (signing in, age).
function writeError(e){
  const m = (e && e.message) || "";
  return /blocked words/.test(m) ? BLOCK_MSG
    : /enough posts/.test(m) ? "That's the limit for today. You can post again tomorrow."
    : /enough photo posts/.test(m) ? "That's the limit for photo posts today. Posts without photos can still go."
    : /next public post in \d+/.test(m) ? publicWaitNote(null, +/next public post in (\d+)/.exec(m)[1])
    : /enough comments/.test(m) ? "That's the limit for today. You can comment again tomorrow."
    : /give two different answers/.test(m) ? "Make the two answers different."
    : /answers are 1 to 30/.test(m) ? "Keep each answer to 30 letters."
    : /photos are off/.test(m) ? "Photo posts are switched off right now."
    : /bad photo/.test(m) ? "That photo couldn't be sent. Try a different one."
    : /at most 2 photos/.test(m) ? "Two photos at most."
    : /photo posts/.test(m) ? "Photo posts go to friends, answered Yes or No."
    : /create_post|PGRST202|function/i.test(m) ? "Your own answers need one more setup step. Leave them empty for Yes and No for now."
    : /wait a moment/.test(m) ? "Wait a moment before the next one."
    : /are \d+ to 200 characters/.test(m) ? m[0].toUpperCase() + m.slice(1) + "."
    : /set your place/.test(m) ? "Add your city and state in Settings first."
    : /closed/.test(m) ? "Posting is paused right now."
    : /judge it first/.test(m) ? "Vote first, then say why."
    : /no such post/.test(m) ? "That post isn't up anymore."
    : /blocked for you/.test(m) ? "Posting is blocked for this account right now."
    : /sign in|age needed|13 and older/.test(m) ? null
    : "Couldn't send it. Check your connection and try again.";
}
// Me: your @name and picture once you have them, the way to get them, and the review queue for moderators.
async function renderAccount(){
  const sec = $("account");
  $("delAcct").hidden = !(backend && backend.deleteAccount && backend.hasAccount());
  if (!backend || !backend.signIn || !signInReady || under13()){ sec.hidden = true; $("review").hidden = true; $("queue").hidden = true; return; }
  sec.hidden = false;
  let a = null; try{ a = await backend.account(); }catch{}
  const real = !!(a && a.real), named = real && !!a.username, b = $("acctBtn");
  if (real) keepMe(a);
  $("ident").hidden = !named;
  if (named){
    $("meName").textContent = "@" + a.username; face($("meFace"), a.avatar);
    $("meWho").textContent = a.who_sees === "me" ? "Only you see your answers" : "Friends see your answers";
    $("meEdit").onclick = () => openSignup("name", "me", a);
  }
  $("acctNote").textContent = named ? "Signed in with Google. Your name and email are never shown on Verd."
    : real ? "Signed in with Google. Pick your @name so friends can find you."
    : "Keep your streak on any phone, and let friends find you by @name. Your name and email are never shown on Verd.";
  b.hidden = named; b.disabled = false; b.textContent = real ? "Pick my @name" : "Get my @name";
  b.onclick = () => openSignup(real ? "name" : null, "me", a);
  renderReview(a); renderQueue(a);
}
// What this phone keeps of your account: your @name and picture, for the nav bar and the sign-up sheet.
function keepMe(a){
  if (!a || !a.real) return;
  store.set("me", { username: a.username || null, avatar: a.avatar || null, who: a.who_sees || "friends" });
  keepStreak(a.streak);
  renderNavFace(); renderChip();
}
// A round picture: your emoji on one calm colour, or the outline of a person.
const PERSON = '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 20c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg>';
function face(e, emoji){ if (emoji) e.textContent = emoji; else e.innerHTML = PERSON; return e; }
function renderNavFace(){
  // Offline the account can't be asked, so this phone's own copy of your picture stands in (it only exists for an @name).
  const me = store.get("me", null), f = $("navFace"), on = !!((signedInReal || (!signInReady && !navigator.onLine)) && me && me.avatar);
  f.hidden = !on; $("navMe").classList.toggle("faced", on); if (on) face(f, me.avatar);
}

// ---------- Your streak: the chip in the top bar ----------
// With an account the database counts it (the same on every phone); without one this phone does, by the same rules.
// The database's streak once there's an account. Asked before today's answer reached it, it counts up to yesterday,
// so today's answer adds one.
const streakShown = () => { const d = store.get("dbStreak", null);
  return d && d.day === todayKey && myVotes[todayKey] ? Math.max(d.n + (d.today ? 0 : 1), 1) : streakNow().current; };
const keepStreak = n => { if (typeof n === "number") store.set("dbStreak", { day: todayKey, n, today: store.get("sent", "") === todayKey }); };
function renderChip(pop){
  const c = $("chip"), n = streakShown(), on = !!myVotes[todayKey] && n > 0 && !guessing(myVotes[todayKey]);
  c.hidden = !on; if (!on) return;
  $("chipN").textContent = n; c.setAttribute("aria-label", n + "-day streak");
  // A streak that just grew gets a ring and a pop of its number, when the chip pops in. A smaller number (a missed day)
  // gets nothing at all. chipLast is the number last celebrated; a quiet redraw only ever lowers it.
  const last = store.get("chipLast", 0), grew = n > 1 && n > last;
  if (pop || n < last) store.set("chipLast", n);
  if (pop && !calm()){ c.classList.remove("pop", "up"); void c.offsetWidth; c.classList.add("pop"); if (grew) c.classList.add("up"); }
}
// After an answer the database's count moves on: ask for it once the answer is in.
async function refreshStreak(){
  if (!backend || backend.mode !== "live" || !backend.hasAccount()) return;
  const old = store.get("dbStreak", null), had = !!(old && old.day === todayKey && old.today);
  let a; try{ a = await backend.account(true); keepStreak(a.streak); if (a.real) keepMe(a); }catch{ return; }
  renderChip();
  // Today's answer just reached the database and carried a streak on from yesterday.
  if (!had && store.get("sent", "") === todayKey && a.streak > 1) track("streak_extended", { streak: a.streak });
}

// ---------- Keep your streak: an @name in three steps ----------
// After today's verdict a card offers to keep your streak on any phone. Signing up asks for your birth month and year
// first (nobody under 13 gives an email), then Google, then your @name, picture and who sees your answers.
// None of it is needed to answer. The card shows at most once a day, and "Not now" puts it away for 3 days.
// The 40 pictures, the same as the database's list (verd_private.avatars).
const AVATARS = [["😀","Grinning face"],["😎","Sunglasses"],["🤠","Cowboy"],["🥳","Party face"],["😺","Cat face"],["🐶","Dog"],["🦊","Fox"],["🐼","Panda"],["🐸","Frog"],["🐵","Monkey"],
  ["🦁","Lion"],["🐯","Tiger"],["🐨","Koala"],["🐙","Octopus"],["🦄","Unicorn"],["🐝","Bee"],["🦋","Butterfly"],["🐢","Turtle"],["🐬","Dolphin"],["🌵","Cactus"],
  ["🌻","Sunflower"],["🌈","Rainbow"],["⭐","Star"],["🔥","Fire"],["⚡","Lightning"],["🌙","Moon"],["🌞","Sun"],["🍕","Pizza"],["🍩","Doughnut"],["🍉","Watermelon"],
  ["🥑","Avocado"],["🎧","Headphones"],["🎮","Game controller"],["🏀","Basketball"],["⚽","Soccer ball"],["🛹","Skateboard"],["🎸","Guitar"],["🚀","Rocket"],["💎","Gem"],["🎨","Paint palette"]];
const FLAME = '<svg viewBox="0 0 24 24"><path d="M12 3c0 4 5 6 5 11a5 5 0 0 1-10 0c0-3 2-4.5 3-6.5.5 2 1.5 3 2.5 3.5C12.5 8.5 11.5 6 12 3z"/></svg>';
const TICK = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>', CROSS = '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg>';
const dailyEl = () => $("feed").querySelector('.slide[data-id="daily"]');
// A card above the nav (the Day 1 card or the stats question) lifts today's slide by exactly its own height.
function cardUp(){ return [$("nudge"), $("stats")].find(c => !c.hidden) || null; }
function lift(s, card){ s.classList.toggle("nudged", !!card); if (card) s.style.setProperty("--cardh", card.offsetHeight + "px"); }
function liftDaily(){ const d = dailyEl(); if (d){ lift(d, cardUp()); fitAll([d]); } }
// Shows a card and lifts today's slide clear of it. A phone too short for the card and today's verdict together
// doesn't get the card (Me has the same choices), and nothing was shown: false.
function showCard(c){
  c.hidden = false; liftDaily(); const d = dailyEl();
  if (!d || fits(d)) return true;
  c.hidden = true; liftDaily(); return false;
}
const nudgeOk = () => modeNow() === "live" && signInReady && !signedInReal && !under13() && !!myVotes[todayKey] && !guessing(myVotes[todayKey])
  && store.get("nudged", "") !== todayKey && !(store.get("nudgeOff", -1) > today) && ask.scope === "world" && $("feed").scrollTop < 40
  && [$("signup"), $("acct"), $("me"), $("search"), $("dayview"), $("compose"), $("sheet"), $("stats")].every(e => e.hidden);
let nudgeT = 0;
function maybeNudge(delay){
  clearTimeout(nudgeT);
  nudgeT = setTimeout(() => {
    if (!nudgeOk()) return;
    const n = streakShown();
    $("nudgeTitle").textContent = n > 1 ? "Day " + n + ". Keep it going." : "Day 1. Your streak starts now.";
    if (showCard($("nudge"))) store.set("nudged", todayKey);
  }, calm() ? 300 : delay);
}
function hideNudge(){ $("nudge").hidden = true; liftDaily();
  if (statsLater){ statsLater = false; setTimeout(statsAsk, 400); } }
$("nudgeNo").onclick = () => { store.set("nudgeOff", today + 3); hideNudge(); };
$("nudgeGo").onclick = () => { hideNudge(); openSignup(null, "nudge"); };
$("feed").addEventListener("scroll", () => { if (!$("nudge").hidden && $("feed").scrollTop > 40) hideNudge(); }, { passive: true });

// su: where the sheet is. step: age, young, google or name. from: where it was opened ("nudge" or "me").
let su = null, suCheck = 0, suCall = 0;
function openSignup(step, from, a){
  const born = /^(\d{4})-(\d{2})$/.exec(store.get("born", "")), me = store.get("me", null) || {};
  if (!step) step = under13() ? "young" : born ? (ageOk() ? "google" : "young") : "age";
  su = { step, from: from || "me", name: (a && a.username) || me.username || "", status: "idle", why: "", suggestions: [],
    avatar: (a && a.avatar) || me.avatar || null, who: (a && a.who_sees) || me.who || "friends", busy: false, had: (a && a.username) || me.username || "" };
  if (su.name) su.status = "free";
  if (step !== "young") track("signup_started", { from: su.from });
  drawSignup(); $("signup").hidden = false;
  setTimeout(() => { const f = $("suBody").querySelector("select, input, .big"); if (f) f.focus({ preventScroll: true }); }, 60);
}
function closeSignup(){ $("signup").hidden = true; su = null; clearTimeout(suCheck); }
$("suClose").onclick = closeSignup;
$("signup").onclick = e => { if (e.target === $("signup")) closeSignup(); };
function drawSignup(){
  if (!su) return;
  const at = { age: 1, young: 1, google: 2, name: 3 }[su.step];
  $("signup").querySelectorAll(".prog i").forEach((e, i) => e.classList.toggle("on", i < at));
  $("suOf").textContent = at + " of 3";
  const step = el("div", "step"), hd = el("div", "hd"), h = el("h2", "", ""); h.id = "suTitle"; hd.append(h);
  const big = (text, fn, off) => { const b = el("button", "big", text); b.type = "button"; b.disabled = !!off; b.onclick = fn; return b; };
  if (su.step === "age"){
    h.textContent = "One question first"; hd.append(el("p", "", "Pick the month and year you were born. It's never shown to anyone."));
    const two = el("div", "two"), m = el("select"), y = el("select"); m.id = "suMonth"; y.id = "suYear"; ageOptions(m, y);
    const lm = el("label", "f", "Month"), ly = el("label", "f", "Year"); lm.append(m); ly.append(y); two.append(lm, ly);
    const go = big("Continue", () => { saveBorn(y.value + "-" + m.value); su.step = ageOk() ? "google" : "young"; drawSignup(); }, true); go.id = "suNext";
    m.onchange = y.onchange = () => { go.disabled = !(m.value && y.value); };
    step.append(hd, two, go);
  } else if (su.step === "young"){
    h.textContent = "Accounts are for 13 and up"; hd.append(el("p", "", "You can still answer every day and see every verdict. Your streak stays on this phone."));
    step.append(hd, big("Got it", closeSignup));
  } else if (su.step === "google"){
    h.textContent = "Keep your streak"; hd.append(el("p", "", "Sign in and these come with you to any phone. Your name and email are never shown on Verd."));
    const keep = el("div", "keep"), row = (icon, text) => { const r = el("div"), i = el("span", "tick"); i.innerHTML = icon; i.setAttribute("aria-hidden", "true"); r.append(i, el("span", "", text)); keep.append(r); };
    const answered = Object.keys(myVotes).length, n = streakShown();
    if (myVotes[todayKey]) row(TICK, answered > 1 ? "Your " + answered + " answers, with today's to No. " + (today + 1) : "Your answer to No. " + (today + 1));
    else if (answered) row(TICK, "Your " + answered + (answered === 1 ? " answer" : " answers"));
    row(FLAME, n ? "Your " + n + "-day streak" : "Your streak, from your first answer");
    const go = big("Continue with Google", async () => { go.textContent = "Opening Google…"; await startSignIn(su.from === "me" ? "name:me" : "name", go); if (su && !go.disabled) go.textContent = "Continue with Google"; }); go.id = "suGo";
    step.append(hd, keep, go, el("p", "small", "Next, you pick your @name."));
  } else {
    h.textContent = su.had ? "Your @name" : "Pick your @name";
    const who = el("div", "who"), f = face(el("span", "face"), su.avatar), id = el("div"), atl = el("span", "at" + (su.name ? "" : " empty"), su.name ? "@" + su.name : "@yourname");
    f.setAttribute("aria-hidden", "true"); id.append(atl, el("p", "", "How friends find and add you.")); who.append(f, id);
    const g1 = el("div", "grp"), lab = el("label", "lab", "Username"), box = el("div", "uname"), input = el("input"), ok = el("span", "ok");
    lab.htmlFor = input.id = "suName"; Object.assign(input, { type: "text", value: su.name, maxLength: 20, placeholder: "yourname", autocomplete: "off", spellcheck: false, enterKeyHint: "done" });
    input.setAttribute("autocapitalize", "none"); input.setAttribute("autocorrect", "off"); input.setAttribute("aria-describedby", "suStatus");
    ok.setAttribute("aria-hidden", "true"); box.append(el("span", "", "@"), input, ok);
    const status = el("p", "status"); status.id = "suStatus"; status.setAttribute("aria-live", "polite");
    const chips = el("div", "chips");
    g1.append(lab, box, status, chips);
    const g2 = el("div", "grp"), row = el("div", "emojis"); g2.append(el("span", "lab", "Picture"), row);
    for (const [ch, label] of AVATARS){ const b = el("button", "", ch); b.type = "button"; b.setAttribute("aria-label", label); b.setAttribute("aria-pressed", String(su.avatar === ch));
      b.onclick = () => { su.avatar = su.avatar === ch ? null : ch; for (const x of row.children) x.setAttribute("aria-pressed", String(x.textContent === su.avatar)); face(f, su.avatar); }; row.append(b); }
    const g3 = el("div", "grp"), seg = el("div", "seg"), help = el("p", "");
    const drawWho = () => { for (const b of seg.children) b.setAttribute("aria-pressed", String(b.dataset.k === su.who));
      help.textContent = su.who === "friends" ? "Friends see what you picked. Everyone else only sees totals." : "Nobody sees what you picked. You still count in the totals."; };
    for (const [k, label] of [["friends", "Friends"], ["me", "Only me"]]){ const b = el("button", "", label); b.type = "button"; b.dataset.k = k; b.onclick = () => { su.who = k; drawWho(); }; seg.append(b); }
    drawWho(); g3.append(el("span", "lab", "Who sees your answers"), seg, help);
    const done = big("Done", finishName, su.status !== "free"); done.id = "suDone";
    const show = () => {
      atl.textContent = su.name ? "@" + su.name : "@yourname"; atl.classList.toggle("empty", !su.name);
      const st = su.status; status.className = "status" + (st === "free" ? " free" : /bad|taken|blocked/.test(st) ? " bad" : "");
      status.textContent = st === "idle" ? "3 to 20 letters, numbers or _." : st === "checking" ? "Checking…" : st === "free" ? "@" + su.name + (su.name === su.had ? " is yours." : " is free.")
        : st === "bad" ? "Use 3 to 20 letters, numbers or _, with at least one letter." : st === "blocked" ? "That one isn't allowed. Try another."
        : st === "taken" ? "@" + su.name + " isn't available." + (su.suggestions.length ? " Try one of these:" : "") : "Couldn't check that. Check your connection.";
      ok.innerHTML = st === "free" ? TICK : /bad|taken|blocked/.test(st) ? CROSS : ""; ok.classList.toggle("bad", st !== "free");
      chips.replaceChildren(...(st === "taken" ? su.suggestions : []).map(n => { const c = el("button", "", "@" + n); c.type = "button"; c.onclick = () => { su.name = input.value = n; su.status = "free"; show(); }; return c; }));
      done.disabled = st !== "free" || su.busy;
    };
    input.oninput = () => {
      const n = input.value.toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 20); if (input.value !== n) input.value = n;
      su.name = n; su.suggestions = []; clearTimeout(suCheck); const call = ++suCall;
      if (!n){ su.status = "idle"; return show(); }
      if (n.length < 3 || !/[a-z]/.test(n)){ su.status = "bad"; return show(); }
      if (n === su.had){ su.status = "free"; return show(); }
      su.status = "checking"; show();
      suCheck = setTimeout(async () => {
        let r = null; try{ r = await backend.usernameCheck(n); }catch{}
        if (!su || call !== suCall) return;
        su.status = !r ? "error" : r.ok ? "free" : r.why === "bad username" ? "bad" : r.why === "blocked words" ? "blocked" : "taken";
        su.suggestions = r && r.suggestions ? r.suggestions : []; show();
      }, 350);
    };
    input.onkeydown = e => { if (e.key === "Enter" && !done.disabled){ e.preventDefault(); finishName(); } };
    show(); step.append(hd, who, g1, g2, g3, done);
  }
  $("suBody").replaceChildren(step);
}
// Done: the @name first (it can still be taken in the meantime), then the picture and who sees your answers.
async function finishName(){
  if (!su || su.busy || su.status !== "free") return;
  su.busy = true; const done = $("suDone"); if (done) done.disabled = true;
  const name = su.name, first = !su.had;
  try{
    if (name !== su.had) await backend.setUsername(name);
    await backend.setAvatar(su.avatar);
    await backend.setPrivacy(su.who);
  }catch(e){
    su.busy = false; const m = (e && e.message) || "";
    if (/taken|not allowed/.test(m)){ su.status = "taken"; su.suggestions = []; drawSignup(); return; }
    if (/blocked words/.test(m)){ su.status = "blocked"; drawSignup(); return; }
    if (done) done.disabled = false; toast("Couldn't save that. Check your connection and try again."); return;
  }
  const from = su.from; closeSignup(); haptics.badge();
  toast(first ? "You're @" + name + ". Your streak is saved." : "Saved.");
  if (first) track("signup_completed", { from });
  try{ keepMe(await backend.account(true)); }catch{}
  if (!$("me").hidden) renderMe(); else if (!$("settings").hidden) renderSettings();
}
// Back from Google on the way to an @name. The age from the first step goes with the account; an account that
// already has an @name (from another phone) is done, and its answers come to this phone.
async function finishSignup(from){
  let a;
  try{ a = await backend.account(true); }catch{ toast("Couldn't check your account. Check your connection."); return; }
  const born = /^(\d{4})-(\d{2})$/.exec(store.get("born", ""));
  if (a.real && !a.age_given && born) try{ a = await backend.setBirth(+born[1], +born[2]); }catch{}
  signedInReal = !!a.real; keepMe(a); renderTop();
  if (!a.real){ toast("Signing in didn't finish. Try again."); return; }
  pullVotes();
  if (a.age_given && !a.age_ok){ openSignup("young", from); return; }
  if (a.username){ toast("You're @" + a.username + ". Your streak is saved."); if (!$("me").hidden) renderMe(); return; }
  openSignup("name", from, a);
}
// Back from Google after joining from an invite: the month and year asked before Google go with the account, as
// they do on the way to an @name, so the database knows you're 13 or older (friends' photo posts need that).
async function birthToAccount(){
  const born = /^(\d{4})-(\d{2})$/.exec(store.get("born", ""));
  if (!born || !backend.setBirth) return;
  try{ const a = await backend.account(true); if (a.real && !a.age_given) await backend.setBirth(+born[1], +born[2]); }catch{}
}
// Your answers from the account, for a phone that doesn't have them yet (signing in on a new phone).
async function pullVotes(){
  if (!backend.myVotes) return;
  try{
    let added = 0;
    for (const v of await backend.myVotes()) if (v && v.d && !myVotes[v.d] && typeof v.c === "number"){ myVotes[v.d] = { choice: v.c, country: guessCountry() }; added++; if (v.d === todayKey) store.set("sent", todayKey); }
    if (added){ store.set("myVotes", myVotes); checkBadges(); renderFeed(); if (!$("me").hidden) renderMe(); }
  }catch{}
}

// ---------- Anonymous stats (Google Analytics) ----------
// Only with a measurement ID in the build, and never for someone who said they're under 13 (see analytics.js).
// In the EU, the UK and Switzerland a one-line choice comes after the first answer, and nothing is sent before a yes.
function statsStart(){
  if (!CONFIG.gaId) return;
  if (under13() || store.get("stats", "") === "no") return stopAnalytics();
  if (!asksFirst(guessCountry()) || store.get("stats", "") === "yes") startAnalytics(CONFIG.gaId);
}
// One card at a time: while the streak card is up, the question waits for it to go.
let statsLater = false;
function statsAsk(){
  if (!CONFIG.gaId || under13() || store.get("stats", "") || !asksFirst(guessCountry())) return;
  if (!$("nudge").hidden){ statsLater = true; return; }
  const bar = $("stats"); if (!showCard(bar)) return;
  const pick = yes => { setStats(yes); bar.hidden = true; liftDaily(); maybeNudge(600); };
  $("statsYes").onclick = () => pick(true); $("statsNo").onclick = () => pick(false);
}
function setStats(yes){ store.set("stats", yes ? "yes" : "no"); if (yes) startAnalytics(CONFIG.gaId); else stopAnalytics(); renderStatsSet(); }
const statsOn = () => store.get("stats", "") === "yes" || (store.get("stats", "") !== "no" && !asksFirst(guessCountry()));
// On Me: the same choice, any time.
function renderStatsSet(){
  const b = $("statsSet"); b.hidden = !CONFIG.gaId || under13();
  b.textContent = statsOn() ? "Anonymous stats are on. Turn off" : "Anonymous stats are off. Turn on";
}
$("statsSet").onclick = () => { const on = !statsOn(); setStats(on); toast(on ? "Thanks. Anonymous stats are on." : "Anonymous stats are off."); };

// ---------- Deleting your account ----------
// Everything goes, on every phone: answers, streak, @name, friends, posts. The sheet asks first, then this phone
// forgets everything too and starts fresh.
$("delAcct").onclick = () => openAcct("delete");
async function deleteAccount(b){
  b.disabled = true;
  try{ await backend.deleteAccount(); }catch{ b.disabled = false; toast("Couldn't delete it. Check your connection and try again."); return; }
  try{ for (const k of Object.keys(localStorage)) if (k.startsWith("es_")) localStorage.removeItem(k); }catch{}
  store.set("deleted", true); location.replace(location.pathname);
}

// ---------- The question queue, for editors ----------
// Editors (and moderators) put questions on days still to come, or replace what's there. Today and earlier never
// change: people's answers point at them. The database checks every question with the same word filter as posts.
async function renderQueue(a){
  const sec = $("queue"); sec.hidden = !(a && a.editor && backend.queue); if (sec.hidden) return;
  let q; try{ q = await backend.queue.list(); }catch{ $("queueNote").textContent = "Couldn't load the queue. Check your connection."; return; }
  drawQueue(q);
}
// The list shows the next 14 days, or all of them (the bank runs months ahead). A day just queued always shows.
const QUEUE_SHORT = 14;
let queueAll = false;
function drawQueue(q, added){
  const ready = q.days_ready, gap = q.first_gap;
  if (added && q.queue.findIndex(x => x.day === added) >= QUEUE_SHORT) queueAll = true;
  $("queueNote").textContent = (ready ? ready + (ready === 1 ? " day is" : " days are") + " ready from tomorrow. " : "Nothing is queued for tomorrow yet. ")
    + "The first open day is " + new Date(gap + "T00:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })
    + ". A day nobody fills reruns an older question.";
  const list = $("queueList"), more = $("queueMore"); list.replaceChildren();
  more.hidden = q.queue.length <= QUEUE_SHORT;
  more.textContent = queueAll ? "Show the next " + QUEUE_SHORT + " days" : "Show all " + q.queue.length + " days";
  more.onclick = () => { queueAll = !queueAll; drawQueue(q); };
  for (const x of queueAll ? q.queue : q.queue.slice(0, QUEUE_SHORT)){
    const row = el("div", "qrow"), txt = el("div"), del = el("button", "lnk", "Remove");
    txt.append(el("b", "", new Date(x.day + "T00:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })),
      el("p", "", x.text), el("small", "", x.answers.join(" · ") + " · " + topicName(x.topic)));
    let armedQ = false;
    del.onclick = async () => {
      if (!armedQ){ armedQ = true; del.textContent = "Tap to remove"; setTimeout(() => { armedQ = false; del.textContent = "Remove"; }, 4000); return; }
      del.disabled = true; try{ drawQueue(await backend.queue.remove(x.day)); toast("Removed. That day reruns an older question unless you add one."); }catch{ del.disabled = false; toast("Couldn't remove it. Try again."); }
    };
    row.append(txt, del); list.append(row);
  }
  const day = $("qday"); day.min = dayKey(today + 1); if (!day.value || day.value < day.min) day.value = gap;
}
(function setupQueue(){
  const t = $("qtopic"); for (const [id, name] of TOPICS) t.add(new Option(name, id)); t.value = "takes";
  $("qform").onsubmit = async e => {
    e.preventDefault(); const err = $("qerr"), say = m => { err.textContent = m; err.hidden = !m; };
    const d = $("qday").value, text = $("qtext").value.trim().replace(/\s+/g, " "), answers = $("qanswers").value.split(",").map(x => x.trim()).filter(Boolean);
    if (!d || d <= todayKey) return say("Pick a day from tomorrow on.");
    if (text.length < 5) return say("Write the question first.");
    if (answers.length < 2 || answers.length > 4) return say("Give 2 to 4 answers, separated by commas.");
    if (answers.some(x => x.length > 30)) return say("Keep each answer to 30 letters.");
    if (new Set(answers.map(x => x.toLowerCase())).size !== answers.length) return say("Make the answers different.");
    if (blockedText(text + " " + answers.join(" "))) return say(BLOCK_MSG);
    say(""); $("qadd").disabled = true;
    try{ drawQueue(await backend.queue.add(d, text, answers, t.value), d); $("qtext").value = $("qanswers").value = ""; toast("Queued for " + new Date(d + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) + "."); }
    catch(x){ const m = (x && x.message) || ""; say(/blocked words/.test(m) ? BLOCK_MSG : /only days still to come/.test(m) ? "Pick a day from tomorrow on." : /a year ahead/.test(m) ? "At most a year ahead." : /bad question/.test(m) ? "Check the question and its answers." : "Couldn't add it. Check your connection."); }
    $("qadd").disabled = false;
  };
})();
const REASONS = ["Personal info", "Mean or unsafe", "Not a yes or no question", "Spam"];
async function renderReview(a){
  const sec = $("review"); sec.hidden = !(a && a.moderator); if (sec.hidden) return;
  // People reported from a friend's sheet come too. If only they can't be read, the posts still show.
  let q, ppl;
  try{ [q, ppl] = await Promise.all([backend.review.queue(), backend.review.people ? backend.review.people().catch(() => []) : []]); }
  catch{ $("reviewNote").textContent = "Couldn't load what's waiting. Check your connection."; $("reviewList").replaceChildren(); return; }
  const people = ppl.length ? [el("div", "clabel rhead", "Reported people"), ...ppl.map(personRow)] : [];
  const who = ppl.length ? ppl.length + (ppl.length === 1 ? " person was" : " people were") + " reported in the last 30 days." : "";
  // With auto_approve on, nothing needs a moderator: posts go live at once and slurs are refused before they're saved.
  // Only what people reported is listed, and Review stays hidden when nothing was reported.
  const first = q.review_first !== false;
  if (!first){
    if (!q.reported.length && !ppl.length){ sec.hidden = true; return; }
    $("reviewNote").textContent = [q.reported.length ? q.reported.length + (q.reported.length === 1 ? " was" : " were") + " reported." : "", who,
      "Everything else goes live by itself, and slurs are blocked."].filter(Boolean).join(" ");
    $("reviewList").replaceChildren(...q.reported.map(x => reviewRow(x, "reported")), ...people); return;
  }
  const parts = [q.waiting.length ? q.waiting.length + " waiting" : "", q.reported.length ? q.reported.length + " reported" : ""].filter(Boolean);
  $("reviewNote").textContent = (!parts.length ? "Nothing waiting. New posts and comments show up here before anyone else sees them."
    : parts.join(" and ") + ". Nothing new shows to others until you approve it.") + (who ? " " + who : "");
  $("reviewList").replaceChildren(...q.waiting.map(x => reviewRow(x, "waiting")), ...q.reported.map(x => reviewRow(x, "reported")), ...people);
}
// Someone reported from a friend's sheet: their picture and @name, how many people reported them and why, and what
// they posted before. Never their name, their email or who reported them. Blocking them for 7 days stops their posts,
// comments and friend requests; they can still answer.
function personRow(x){
  const d = el("div", "ritem"), t = x.track || {}, ok = t.approved || 0, no = t.turned_down || 0, who = el("div", "rwho");
  who.append(pface(x, "xs"), el("b", "", x.username ? "@" + x.username : "No @name yet"));
  d.append(who, el("div", "rmeta", [x.reports + (x.reports === 1 ? " report" : " reports"), "last one " + ago(x.t) + " ago",
    ok + no ? ok + " approved and " + no + " turned down before" : "Nothing posted"].join(" · ")));
  const why = [...new Set(x.reasons || [])];
  if (why.length) d.append(el("p", "", why.join(" · ")));
  if (x.blocked){ d.append(el("p", "ron", "Blocked for now: no posts, comments or friend requests.")); return d; }
  const acts = el("div", "racts"), blk = el("button", "b2 soft", "Block for 7 days");
  blk.onclick = async () => {
    if (!blk.dataset.armed){ blk.dataset.armed = "1"; blk.textContent = "Tap again to block for 7 days"; return; }
    blk.disabled = true;
    try{ await backend.review.blockPerson(x.code, 7, "Blocked for 7 days by a moderator"); }
    catch{ toast("Couldn't save that. Try again."); }
    renderReview(await backend.account(true).catch(() => null));
  };
  acts.append(blk); d.append(acts); return d;
}
// how: "waiting" (only its writer sees it) or "reported" (it's up, and people reported it).
function reviewRow(x, how){
  const d = el("div", "ritem"), acts = el("div", "racts"), w = x.writer || {};
  // The writer's record counts this one too once it's up, so leave it out.
  const ok = Math.max(0, (w.approved || 0) - (how === "waiting" ? 0 : 1)), no = w.turned_down || 0;
  d.append(el("div", "rmeta", [x.kind === "post" ? (x.photos ? "Photo post" : "Post") : "Comment",
    how === "reported" ? x.reports + (x.reports === 1 ? " report" : " reports") + (x.hidden ? ", hidden until you decide" : "")
      : ago(x.t) + " ago",
    ok + no ? ok + " approved and " + no + " turned down before" : "First one from this writer"].join(" · ")));
  if (x.on) d.append(el("p", "ron", "On “" + x.on + "”"));
  d.append(el("p", "", x.body));
  // A photo post's photos, blurred until the moderator taps them, so nothing is seen by surprise.
  if (x.photos && backend.review.photos){
    const ph = el("button", "rphotos"); ph.setAttribute("aria-label", "Show the photos"); d.append(ph);
    ph.onclick = () => { ph.classList.add("open"); ph.setAttribute("aria-label", "Photos"); };
    backend.review.photos(x.id).then(list => ph.replaceChildren(...(list.length
      ? [...list.map((b, i) => { const im = el("img"); im.src = "data:image/jpeg;base64," + b; im.alt = "Photo " + (i + 1); return im; }), el("span", "rtap", "Tap to see")]
      : [el("span", "rmeta", "The photos were deleted 30 days after it was posted.")]))).catch(() => ph.replaceChildren(el("span", "rmeta", "Couldn't load the photos.")));
  }
  const done = async fn => {
    for (const k of acts.querySelectorAll("button")) k.disabled = true;
    try{ await fn(); }catch(e){ toast(/already decided/.test((e && e.message) || "") ? "That one was already decided." : "Couldn't save that. Try again."); }
    renderReview(await backend.account(true).catch(() => null)); if (ask.api && ask.api.refresh) ask.api.refresh();
  };
  const btn = (label, cls, fn) => { const b = el("button", cls, label); b.onclick = fn; acts.append(b); return b; };
  const why = decision => {
    acts.replaceChildren(el("span", "rmeta", "Why? The writer sees this."));
    REASONS.forEach(r => btn(r, "b2 soft", () => done(() => backend.review.decide(x.kind, x.id, decision, r))));
    btn("Cancel", "lnk", () => d.replaceWith(reviewRow(x, how)));
  };
  if (how === "reported"){ btn("Keep", "b2", () => done(() => backend.review.decide(x.kind, x.id, "keep"))); btn("Remove", "b2 soft", () => why("remove")); }
  else { btn("Approve", "b2", () => done(() => backend.review.decide(x.kind, x.id, "approve"))); btn("Reject", "b2 soft", () => why("reject")); }
  const blk = btn("Block writer for 7 days", "b2 soft", () => {
    if (!blk.dataset.armed){ blk.dataset.armed = "1"; blk.textContent = "Tap again to block for 7 days"; return; }
    done(() => backend.review.block(x.kind, x.id, 7, "Blocked for 7 days by a moderator"));
  });
  d.append(acts); return d;
}

// ---------- Me ----------
function profile(){
  const days = Object.keys(myVotes).filter(d => typeof myVotes[d].share === "number");
  const avg = days.length ? days.reduce((a, d) => a + myVotes[d].share, 0) / days.length : null;
  return { type: days.length < 3 ? null : avg < 40 ? "Rare thinker" : avg <= 60 ? "Free thinker" : "Mainstream", nTyped: days.length, nAnswered: Object.keys(myVotes).length,
    judged: days.length, maj: days.filter(d => myVotes[d].majority).length };
}
// Badges level up instead of piling up: one per kind, Bronze to Legend. Only the ones you have show, each with how
// far it is to the next level. Nothing locked to collect, and none for features that are switched off.
const bump = k => store.set(k, store.get(k, 0) + 1);
const TIERS = ["Bronze", "Silver", "Gold", "Diamond", "Legend"];
const BADGES = [
  ["streak", "Streak", () => streakNow().best, [3, 7, 30, 100, 365], n => n + "-day streak"],
  ["answers", "Answers", p => p.nAnswered, [1, 10, 50, 100, 365], n => n + (n === 1 ? " answer" : " answers")],
  ["rare", "Rare takes", () => Object.values(myVotes).filter(v => v.share < 35).length, [1, 5, 15, 40, 100], n => n + (n === 1 ? " rare take" : " rare takes")],
  ["friends", "Friends", friendCount, [1, 3, 10, 25, 50], n => n + (n === 1 ? " friend" : " friends")],
  ["posts", "Posts", () => store.get("nPosts", store.get("posted", false) ? 1 : 0), [1, 5, 20, 50, 100], n => n + (n === 1 ? " post" : " posts")],
  ["comments", "Comments", () => store.get("nComments", store.get("commented", false) ? 1 : 0), [1, 10, 50, 100, 250], n => n + (n === 1 ? " comment" : " comments")]
];
const badgeLevels = p => BADGES.map(([id, label, value, steps, unit]) => { const v = value(p), lv = steps.filter(t => v >= t).length; return { id, label, v, lv, steps, unit }; });
function checkBadges(){
  const had = store.get("badgeLv", null), first = had === null, now = {}, p = profile(); let up = null;
  // What Me last showed, so a new or higher badge pops there the first time you look (see renderMe).
  if (store.get("badgeSeen", null) === null) store.set("badgeSeen", had || {});
  for (const b of badgeLevels(p)){ now[b.id] = Math.max(b.lv, (had || {})[b.id] || 0); if (b.lv > ((had || {})[b.id] || 0)) up = b; }
  store.set("badgeLv", now);
  // The very first badge is already on screen with the answer, so only later upgrades get a toast.
  // A message that came up after this one goes first: the badge waits until it has gone.
  if (up && !first && Object.values(had).some(Boolean)){
    const at = Date.now(), show = () => { if (toast.at > at && !$("toast").hidden) return setTimeout(show, 1000);
      toast(up.label + " badge: " + (up.lv === 1 ? "unlocked, " : "up to ") + TIERS[up.lv - 1] + "!", up.lv); haptics.badge(); };
    setTimeout(show, 1400);
  }
}
function badgeCard(b){
  const d = el("div", "badge t" + b.lv), m = el("i", "medal"), txt = el("div", "btxt"), next = b.steps[b.lv];
  m.textContent = ["B", "S", "G", "D", "L"][b.lv - 1]; m.setAttribute("aria-hidden", "true");
  txt.append(el("b", "", b.label + " · " + TIERS[b.lv - 1]),
    el("small", "", next ? (next - b.v) + " more to " + TIERS[b.lv] + " (" + b.unit(next) + ")" : "Top level. " + b.unit(b.v) + "."));
  const bar = el("div", "bbar"), fill = el("i"); const prev = b.steps[b.lv - 1];
  fill.style.width = (next ? Math.max(4, Math.min(100, (b.v - prev) / (next - prev) * 100)) : 100) + "%"; bar.append(fill); txt.append(bar);
  const tiers = el("span", "tiers"); tiers.setAttribute("aria-hidden", "true"); TIERS.forEach((t, i) => tiers.append(el("i", i < b.lv ? "on" : "")));
  d.append(m, txt, tiers); return d;
}
function renderMe(){
  const p = profile();
  renderProf();
  $("streak").textContent = streakShown();
  $("streakNote").textContent = streakNote(streakState(), today, p.nAnswered);
  $("otype").textContent = p.type || "–";
  $("otypeNote").textContent = p.type ? "your opinion type" : "opinion type, " + (3 - p.nTyped) + " more to unlock";
  $("agree").textContent = p.judged ? p.maj + "/" + p.judged : "–";
  $("answered").textContent = p.nAnswered; $("answered").nextElementSibling.textContent = p.nAnswered === 1 ? "question answered" : "questions answered";
  // Only badges you have. No locked ones to collect, and none for features that are switched off.
  const earned = badgeLevels(p).filter(b => b.lv > 0).sort((a, b) => b.lv - a.lv), saw = store.get("badgeSeen", null);
  $("badges").replaceChildren(...earned.map(b => { const d = badgeCard(b); if (saw && b.lv > (saw[b.id] || 0) && !calm()) d.classList.add("fresh"); return d; }));
  $("badgesNote").hidden = earned.length > 0;
  if (saw) store.set("badgeSeen", Object.fromEntries(badgeLevels(p).map(b => [b.id, Math.max(b.lv, saw[b.id] || 0)])));
  const r = recapData(), rb = $("recapBody"); $("recap").hidden = !r || r.answered < 2; rb.innerHTML = "";
  if (r){ const row = (a, b) => { const d = el("div"); d.append(el("b", "", a), el("span", "", b)); rb.append(d); };
    row("Days answered", r.answered + " of 7"); if (r.known) row("With the majority", r.maj + " of " + r.known); row("Streak", r.s + (r.s === 1 ? " day" : " days"));
    if (r.rarest !== undefined){ const v = myVotes[dayKey(r.rarest)], [q, o] = qFor(r.rarest); row("Rarest take", o[v.choice] + ", " + v.share + "%"); } }
  $("meta").textContent = "No. " + (today + 1);
  renderMine(); renderFriends(); renderAccount();
}
// Settings: your account, name, who sees your answers, your place, stats, and the moderator's tools.
function renderSettings(){
  renderStatsSet();
  drawPlace(); drawFriendSettings(); renderAccount();
}
// The top of Me: your picture and name. They're changed in Settings.
function renderProf(){
  const me = store.get("me", null), named = signedInReal && !!(me && me.username), name = cleanName(store.get("myName", ""));
  face($("profFace"), named ? me.avatar : null);
  $("profName").textContent = named ? "@" + me.username : name || "You";
  $("profSub").textContent = named ? (name ? name + " · " : "") + (me.who === "me" ? "Only you see your answers" : "Friends see your answers") : "Saved on this phone";
}
// Your own posts, newest first (the ones the feed has: the last two weeks on the live site), with how each is doing
// or why it isn't up. Tapping one opens it in the feed. Shown once you can post or have posted.
const mineMeta = p => p.status === "pending" ? "Waiting for review" : p.status === "rejected" || p.status === "removed" ? "Taken down" + (p.reason ? ". " + p.reason : "") : postMeta(p);
function renderMine(){
  const list = ask.api ? ask.posts.filter(p => p.author === ask.api.me).sort((a, b) => b.t - a.t) : [];
  $("mine").hidden = !list.length && !postingOpen(); if ($("mine").hidden) return;
  $("mineNote").textContent = list.length ? "Tap one to see it in the feed." : "Nothing yet. Tap + to ask your friends or the world.";
  $("mineList").replaceChildren(...list.slice(0, 10).map(p => resultRow({ ...p, meta: mineMeta(p), badge: badgeOf(p) }, [], () => openPost(p.id))));
}
// Your friend code. On the live site it exists once you've answered (that's when your account is made).
function showCode(){
  const put = c => { const ok = /^[A-Z2-9]{6}$/.test(c || ""); $("mycode").textContent = ok ? c : "······"; $("copycode").hidden = !ok; $("codeNote").hidden = ok; };
  put(myCode());
  if (backend) backend.profile().then(p => { if (p && p.code){ store.set("myCode:" + backend.mode, p.code); put(p.code); } }).catch(() => {});
}
$("copycode").onclick = () => { const c = myCode(); if (c) copyOrShow(c, "Code copied. Your friend adds it on their Me tab, under Add friends."); };
// ---------- Friends on Me ----------
// On the live site the database has the list (see loadFriends). Anywhere else it's this phone's own list, with how
// often you agree once results are counted (the claude.ai preview). A match needs you both to have added each other,
// and 3 past questions you both answered.
const FNOTE = {
  live: "Add friends by @name, invite link or QR code. Friends see each other's answers and how often they agree. Strangers never do.",
  local: "Add a friend with their code or invite link. Once you've both answered 3 of the same questions, see how often you agree."
};
function renderFriends(){
  renderJoinInv();
  const live = modeNow() === "live";
  $("ffind").hidden = !live; $("qrBtn").hidden = !live; $("fnote").textContent = FNOTE[live ? "live" : "local"];
  $("addMoreSum").textContent = live ? "Add by @name or code" : "Add by code or invite link";
  if (document.activeElement !== $("addMyName")) $("addName").hidden = !nameMissing();
  if (!live) return renderFriendsLocal();
  drawFriends(); loadFriends();
}
let friendsCall = 0;
async function renderFriendsLocal(){
  const fl = friends(), box = $("flist"), call = ++friendsCall;
  $("fset").hidden = true; $("fsug").hidden = true; $("freqs").hidden = true;
  // by: undefined while loading, null when it can't be checked yet, else the matches by code
  const draw = (by, failed) => {
    box.innerHTML = "";
    fl.map(c => { const r = by && by[c]; return { c, r, m: r && r.agree !== null && r.shared ? pct(r.agree, r.shared) : null }; })
      .sort((a, b) => (b.m ?? -1) - (a.m ?? -1))
      .forEach(({ c, r, m }) => {
        const t = failed ? "" : by === undefined ? "Loading" : by === null ? "When Verd goes live, swap new invite links to compare."
          : !r ? "No shared answers yet"
          : m === null ? (r.shared ? r.shared + " shared " + (r.shared === 1 ? "answer" : "answers") + " so far" : "No shared answers yet")
          : (m >= 80 ? "Same brain, " : m <= 30 ? "Opposites, " : "") + m + "% match";
        const d = el("div"), x = el("button", "fx", "×"), who = el("div", "who"); x.setAttribute("aria-label", "Remove " + (nick(c) || "this friend"));
        x.onclick = () => { const name = nick(c) || "your friend"; dropFriend(c); toast("Removed " + name + ". To add them back, use " + c + "."); renderFriends(); };
        who.append(el("b", "", nick(c) || "New friend"));
        d.append(who, el("span", by === undefined && !failed ? "sk" : "", t), x); box.append(d); });
    if (failed) box.append(el("p", "note", "Couldn't load your matches. Check your connection."));
  };
  if (!fl.length){ box.innerHTML = ""; return; }
  draw(undefined);
  let rows = null, failed = false;
  try{ if (backend) rows = await backend.friendMatch(fl); keepNames(rows); }catch{ failed = true; }
  if (call === friendsCall) draw(rows ? Object.fromEntries(rows.map(r => [r.code, r])) : null, failed);
}

// ---------- Friends on the live site: the database has the list ----------
// my_friends gives friends, requests both ways and suggestions in one call. Me draws what it last said straight away
// and asks again at most every 20 seconds, or at once after a change.
const liveOn = () => !!backend && backend.mode === "live" && !!backend.myFriends && backend.hasAccount();
let frCall = 0, frAt = 0, frFailed = false, frDone = false;
async function loadFriends(force, tries = 0){
  if (!liveOn() || (!force && Date.now() - frAt < 20000)) return fr;
  const call = ++frCall, edits = frEdits; frAt = Date.now();
  let r;
  try{ r = await backend.myFriends(); frFailed = false; }
  catch{ if (call === frCall){ frFailed = true; frAt = 0; drawFriends(); } return null; }
  if (call !== frCall) return null;
  if (edits !== frEdits && tries < 3) return loadFriends(true, tries + 1);   // the list changed while it was read
  const had = friends().join();
  fr = r; store.set("fr", r); keepNames(r.friends); keepNames(r.requests);
  reconcile(r);
  if (tries < 3){
    // Someone who joined from your invite link is added back by itself: your link was your yes.
    const joined = r.requests.filter(q => q.invited && addedIn(q.code) !== "queued");
    if (joined.length){
      for (const q of joined){ delete qErr[q.code]; addFriend(q.code); }
      await backend.setFriends();
      const ok = joined.filter(q => addedIn(q.code) === "live");
      for (const q of ok) track("friend_added", { how: "invite" });
      if (ok.length) toast(ok.length === 1 ? (ok[0].name || "Someone") + " joined from your invite. You're friends now." : ok.length + " friends joined from your invite.");
      return loadFriends(true, tries + 1);
    }
    // "Not now" used to be kept on the phone only. It goes to the database once, so it holds on every phone.
    const no = store.get("declined", []);
    if (no.length){
      store.set("declined", []);
      const old = r.requests.filter(q => no.includes(q.code));
      if (old.length){ await Promise.all(old.map(q => backend.declineFriend(q.code).catch(() => {}))); return loadFriends(true, tries + 1); }
    }
  }
  drawFriends(); loadFV(true);
  if (friends().join() !== had){ checkBadges(); order = []; renderFeed(); }
  frDone = true; openLinkedPost();   // a post from a link may open now that your friends are known
  return r;
}
// The database's list wins: its friends and the requests you sent are kept, marked live, and live ones it no longer
// has are gone (removed, or a block). Friends still waiting on this phone (queued, bad) and stand-ins stay.
function reconcile(r){
  const db = [...r.friends, ...r.sent].map(p => p.code), keep = friends().filter(c => db.includes(c) || addedIn(c) !== "live");
  for (const c of db){ if (!keep.includes(c)) keep.push(c); if (addedIn(c) !== "live") setAddedIn(c, "live"); }
  for (const c of friends()) if (!keep.includes(c)) setAddedIn(c, null);
  store.set("friends", keep);
}
// After your answer reaches the database: your friends, if they haven't loaded yet, and what they picked.
function friendsSoon(){ if (!liveOn()) return; if (!frAt && !frFailed) loadFriends(true); else if (!fv || !fv.open) loadFV(true); }
// Friends for the Friends badge: on the live site only people who added you back, so requests don't count.
function friendCount(){ return modeNow() !== "live" ? friends().length : fr ? fr.friends.length : liveFriends().length; }
// A friend's name for a comment: their own, the one you typed, or their @name.
function friendName(c){ const p = fr && [...fr.friends, ...fr.sent].find(x => x.code === c); return p ? label(p) : nick(c) || "A friend"; }

// A person's name as you know it: their own (once they've added you), the one you typed, or their @name.
const label = (p, dflt) => p.name || nick(p.code) || (p.username ? "@" + p.username : "") || dflt || "Someone";
// Short, for lines like "River and 2 friends": the same, or empty when there's no name to give.
const short = p => p.name || nick(p.code) || (p.username ? "@" + p.username : "");
const notTold = p => p.name || nick(p.code) ? (p.name || nick(p.code)) + " isn't told." : "They aren't told.";
const inCommon = n => n ? n + (n === 1 ? " friend" : " friends") + " in common" : "No friends in common";
const matchOf = p => p.agree != null && p.shared ? pct(p.agree, p.shared) : null;
// "River", "River and Bo", "River and 2 friends": named friends first.
function names(list){
  const s = [...list].sort((a, b) => !short(a) - !short(b)), n = s.length, first = n ? short(s[0]) : "";
  if (!first) return n === 1 ? "1 friend" : n + " friends";
  if (n === 1) return first;
  return n === 2 && short(s[1]) ? first + " and " + short(s[1]) : first + " and " + (n - 1) + (n === 2 ? " friend" : " friends");
}
// Someone's round picture: their emoji, or the first letter of their name, on the same calm colour as everyone's.
function pface(p, cls){
  const f = el("span", "face " + (cls || "sm")), n = (p.name || nick(p.code) || "").trim();
  f.setAttribute("aria-hidden", "true");
  if (p.avatar) f.textContent = p.avatar; else if (n){ f.textContent = [...n][0].toUpperCase(); f.classList.add("ini"); } else f.innerHTML = PERSON;
  return f;
}
// One person in a list: picture, name, a line or two under it, and on the right a number or buttons. Tapping opens them.
function prow(p, sub, open, right, ...acts){
  const d = el("div", "prow"), main = el(open ? "button" : "div", "pmain"), who = el("span", "pwho");
  who.append(el("b", "", label(p)));
  for (const s of [].concat(sub)) if (s) who.append(el("small", "", s));
  main.append(pface(p), who); if (right) main.append(right);
  if (open){ main.type = "button"; main.onclick = open; }
  d.append(main, ...acts.filter(Boolean)); return d;
}
const pnum = (big, small) => { const n = el("span", "pnum"); n.append(el("b", "", big), el("small", "", small)); return n; };
const DOTS = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="18" cy="12" r="1.6"/></svg>';

// Your friends, then requests you sent, then friends still waiting on this phone.
function drawFriends(){
  if (modeNow() !== "live") return;
  const box = $("flist"), on = liveOn(), r = on ? fr : null, rows = [], shown = new Set();
  if (r){
    const byMatch = [...r.friends].sort((a, b) => (matchOf(b) ?? -1) - (matchOf(a) ?? -1) || label(a).localeCompare(label(b)));
    for (const p of byMatch){ shown.add(p.code);
      rows.push(prow(p, [p.username && p.name ? "@" + p.username : "", p.answered ? "Answered today" : "Not yet today"].filter(Boolean).join(" · "),
        () => openPerson(p, "friend"), matchOf(p) == null ? null : pnum(matchOf(p) + "%", "match"))); }
    for (const p of r.sent){ shown.add(p.code);
      rows.push(prow(p, p.invited ? "Joined from their invite. You're friends once they open Verd." : "Request sent. Waiting for them to accept.", () => openPerson(p, "sent"))); }
  }
  for (const c of friends()) if (!shown.has(c)) rows.push(localRow(c, on));
  box.replaceChildren(...rows);
  if (frFailed && on) box.append(el("p", "note", r ? "Couldn't refresh your friends. Check your connection." : "Couldn't load your friends. Check your connection."));
  drawRequests(); drawSuggestions(); drawFriendSettings();
}
// A friend added on this phone that the database doesn't list (yet).
function localRow(c, on){
  const how = addedIn(c), e = qErr[c], name = nick(c);
  const sub = how === "live" ? "Loading"
    : how === "bad" ? "No one has this code. Check it with your friend."
    : how !== "queued" ? "Added before Verd went live. Send them your new invite link."
    : !on ? "They get your request after your first answer."
    : e === "full" ? "Your friend list is full. Remove someone to add them."
    : e === "limit" ? "That's a lot of requests for one hour. This one goes later."
    : e === "paused" ? "Friend requests are paused for this account."
    : e === "offline" ? "Sends when you're back online."
    : "Sending your request…";
  let x = null;
  if (how !== "live"){
    x = el("button", "fx", "×"); x.type = "button"; x.setAttribute("aria-label", "Remove " + (name || "this friend"));
    x.onclick = () => { dropFriend(c); toast(name ? "Removed " + name + "." : "Removed."); drawFriends(); };
  }
  const row = prow({ code: c, name: name || "New friend" }, sub, null, null, x);
  if (how === "live") row.querySelector("small").classList.add("sk");
  return row;
}
function renderJoinInv(){
  const inv = store.get("invite", null); $("joinInv").hidden = !inv;
  if (inv) $("joinInv").textContent = "Join " + (inv.name || "your friend") + "'s invite";
}
// Friend requests: Accept (you're friends), Not now (it's hidden, for good, until you add them yourself), or more.
function drawRequests(){
  const box = $("freqs"), list = liveOn() && fr ? fr.requests.filter(q => !q.invited && !friends().includes(q.code)) : [];
  $("meDot").hidden = !list.length; box.hidden = !list.length; box.replaceChildren(); if (!list.length) return;
  box.append(el("div", "clabel", list.length === 1 ? "1 friend request" : list.length + " friend requests"));
  for (const q of list){
    const row = el("div", "freq"), acts = el("div", "line"), ok = el("button", "b2", "Accept"), no = el("button", "b2 soft", "Not now"), more = el("button", "b2 soft more");
    ok.type = no.type = more.type = "button"; more.innerHTML = DOTS; more.setAttribute("aria-label", "More about " + label(q));
    ok.onclick = () => acceptRequest(q, ok); no.onclick = () => declineRequest(q, no); more.onclick = () => openPerson(q, "request");
    acts.append(ok, no, more);
    row.append(prow(q, [[q.username && q.name ? "@" + q.username : "", "added you " + ago(q.t) + " ago"].filter(Boolean).join(" · "), inCommon(q.mutual_friends)], () => openPerson(q, "request")), acts);
    box.append(row);
  }
}
// Adds someone right away (Accept, a suggestion, a search, a code): the database says whether you're friends now or
// it's a request. false: nothing changed.
async function addNow(p, how){
  if (needName()) return false;
  if (!liveOn()){ toast("Answer today's question first. Then you can add friends here."); return false; }
  if (p.name) keepNames([p]);
  delete sentNow[p.code]; delete qErr[p.code];
  await addFriend(p.code);
  const r = sentNow[p.code], why = qErr[p.code], who = label(p, "");
  if (r && addedIn(p.code) === "live"){
    const yes = r.status === "friends";
    track(yes ? "friend_added" : "friend_request_sent", { how });
    toast(yes ? "You and " + label({ ...p, name: r.name || p.name }, "your friend") + " are friends now." : "Request sent. " + (who ? who + " sees" : "They see") + " it on their Me tab.");
    if (yes) checkBadges();
  } else {
    if (why === "none") dropFriend(p.code);
    toast(why === "none" ? "Couldn't add " + (who || "them") + ". Check the code or @name with your friend."
      : why === "full" ? "Your friend list is full. Remove someone first."
      : why === "limit" ? "That's a lot of requests for one hour. It goes later."
      : why === "paused" ? "Friend requests are paused for this account right now."
      : "Saved. It sends when you're back online.");
  }
  await loadFriends(true);
  return !!r || why !== "none";
}
const acceptRequest = (q, b) => { if (b) b.disabled = true; return addNow(q, "request"); };
async function declineRequest(q, b){
  if (b) b.disabled = true;
  try{ await backend.declineFriend(q.code); }catch{ if (b) b.disabled = false; toast("Couldn't do that. Check your connection and try again."); return false; }
  toast("Request hidden. " + notTold(q)); await loadFriends(true); return true;
}
// Friends of at least 2 of your friends. You can hide one here; they never know either way.
function drawSuggestions(){
  const box = $("fsug"), hid = store.get("sugHidden", []);
  const list = liveOn() && fr ? fr.suggestions.filter(s => !hid.includes(s.code) && !friends().includes(s.code)).slice(0, 5) : [];
  box.hidden = !list.length; box.replaceChildren(); if (!list.length) return;
  box.append(el("div", "clabel", "People you may know"));
  for (const s of list){
    const add = el("button", "b2", "Add"), x = el("button", "fx", "×");
    add.type = x.type = "button"; add.setAttribute("aria-label", "Add @" + s.username); x.setAttribute("aria-label", "Hide @" + s.username);
    add.onclick = async () => { add.disabled = true; if (!await addNow(s, "suggestion")) add.disabled = false; };
    x.onclick = () => { store.set("sugHidden", [...hid, s.code].slice(-100)); drawSuggestions(); };
    box.append(prow(s, inCommon(s.mutual_friends), () => openPerson(s, "stranger"), null, add, x));
  }
}

// ---------- Find a friend by @name ----------
// Their exact @name: nothing partial, no browsing, and a few searches an hour (the database counts them).
const findNote = (t, bad) => { const e = $("fuserNote"); e.textContent = t || "Their exact @name. Nobody can browse names on Verd."; e.className = bad ? "ferr" : "note"; };
$("fuser").oninput = () => {
  const v = $("fuser").value, n = v.toLowerCase().replace(/^\s*@/, "").replace(/[^a-z0-9_]/g, "").slice(0, 20);
  if (v !== n) $("fuser").value = n;
  findNote(""); $("fuser").removeAttribute("aria-invalid"); $("ffound").replaceChildren();
};
$("ffind").onsubmit = async e => { e.preventDefault();
  const n = $("fuser").value, go = $("ffindGo"), bad = t => { findNote(t, true); $("fuser").setAttribute("aria-invalid", "true"); };
  if (!n) return bad("Type your friend's @name.");
  if (!/^[a-z0-9_]{3,20}$/.test(n) || !/[a-z]/.test(n)) return bad("An @name is 3 to 20 letters, numbers or _, with at least one letter.");
  if (!liveOn()) return bad("Answer today's question first. Then you can find friends by @name.");
  go.disabled = true; findNote("Looking for @" + n + "…");
  let r = null;
  try{ r = await backend.findUser(n); }
  catch(err){ go.disabled = false; return bad(/enough searches/.test((err && err.message) || "") ? "That's a lot of searches. Try again in a little while." : "Couldn't search right now. Check your connection."); }
  go.disabled = false;
  if (!r){ $("ffound").replaceChildren(); return bad("No one has @" + n + ". Check the spelling with your friend."); }
  findNote(""); drawFound(r);
};
function drawFound(r){
  const state = r.friends ? "friend" : r.they_asked ? "request" : r.you_asked ? "sent" : "stranger";
  let act = null;
  if (state === "request" || state === "stranger"){
    act = el("button", "b2", state === "request" ? "Accept" : "Add"); act.type = "button";
    act.onclick = async () => { act.disabled = true;
      if (await addNow(r, state === "request" ? "request" : "username")){ $("fuser").value = ""; $("ffound").replaceChildren(); } else act.disabled = false; };
  }
  const sub = [r.name ? "@" + r.username : "", state === "friend" ? "Friends" : state === "sent" ? "Request sent" : state === "request" ? "Added you" : inCommon(r.mutual_friends)].filter(Boolean).join(" · ");
  $("ffound").replaceChildren(prow(r, sub, () => openPerson(r, state), null, act));
}

// ---------- Your invite as a QR code ----------
// For adding someone in person: their camera opens your invite link. The QR maker loads only when it's needed.
async function shareInvite(url, tok){
  const text = tok ? "Join me on Verd. Sign in and we're friends right away." : "Answer today's question on Verd, then we can see how often we agree.";
  try{ if (navigator.share){ await navigator.share({ title: "What's the Verd?", text, url }); return; } }catch(e){ if (e && e.name === "AbortError") return; }
  copyOrShow(text + " " + url, "Invite link copied. Send it to a friend.");
}
$("qrBtn").onclick = async () => {
  if (needName()) return;
  if (!/^[A-Z2-9]{6}$/.test(myCode())){ toast("Your QR code is ready after your first answer."); return; }
  const b = $("qrBtn"); b.disabled = true;
  let qr = null, tok = null;
  try{ [qr, tok] = await Promise.all([import("./qr-lite.js").then(m => m.qrcode), backend && backend.myInvite ? backend.myInvite() : null]); }catch{}
  b.disabled = false;
  if (!qr){ toast("Couldn't load the QR code. Check your connection."); return; }
  track("share_clicked", { what: "invite_qr" });
  openPpl({ view: "qr", url: inviteUrl(tok), tok: !!tok, qr });
};
// A QR code as an SVG: black squares on white with a quiet border, sharp at any size.
function qrSvg(qrcode, text){
  const q = qrcode(0, "M"); q.addData(text); q.make();
  const n = q.getModuleCount(), pad = 4, size = n + pad * 2; let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += "M" + (c + pad) + " " + (r + pad) + "h1v1h-1z";
  return '<svg viewBox="0 0 ' + size + " " + size + '" role="img" aria-label="QR code for your invite link" shape-rendering="crispEdges"><rect width="' + size + '" height="' + size + '" fill="#fff"/><path d="' + d + '" fill="#000"/></svg>';
}

// ---------- Friend settings ----------
// Who sees your answers, whether friends of friends can come across you in suggestions, and who you blocked.
let priv = store.get("priv", null);   // { who: "friends" | "me", sug: true | false }, as the database last said
function drawFriendSettings(){
  const box = $("fset");
  if (!liveOn()){ box.hidden = true; return; }
  box.hidden = false; paintSettings();
  backend.account().then(a => {
    if (!a || !a.who_sees) return;
    const next = { who: a.who_sees, sug: a.in_suggestions !== false };
    if (JSON.stringify(next) !== JSON.stringify(priv)){ priv = next; store.set("priv", next); paintSettings(); }
  }).catch(() => {});
}
function paintSettings(){
  const box = $("fset"), p = priv || { who: "friends", sug: true }, named = signedInReal && !!(store.get("me", null) || {}).username;
  const g1 = el("div", "fgrp"), seg = el("div", "seg2"), help = el("p", "note", p.who === "me" ? "Nobody sees what you picked. You still count in the totals." : "Friends see what you picked. Everyone else only sees totals.");
  const lab = el("span", "flabel", "Who sees your answers"); lab.id = "whoLab"; seg.setAttribute("role", "group"); seg.setAttribute("aria-labelledby", "whoLab");
  for (const [k, t] of [["friends", "Friends"], ["me", "Only me"]]){
    const b = el("button", "", t); b.type = "button"; b.setAttribute("aria-pressed", String(p.who === k));
    b.onclick = () => { if (p.who !== k) savePrivacy({ who: k }); }; seg.append(b);
  }
  g1.append(lab, seg, help); box.replaceChildren(el("div", "clabel", "Friend settings"), g1);
  if (named){
    const g2 = el("div", "fgrp"), row = el("div", "frow"), tog = el("button", "tog"), t = el("span", "flabel", "Show me in suggestions"); t.id = "sugLab";
    tog.type = "button"; tog.setAttribute("role", "switch"); tog.setAttribute("aria-checked", String(p.sug)); tog.setAttribute("aria-labelledby", "sugLab");
    tog.onclick = () => savePrivacy({ sug: !p.sug });
    row.append(t, tog); g2.append(row, el("p", "note", "Friends of your friends can see your @name under People you may know.")); box.append(g2);
  }
  const blocked = fr ? fr.blocked : 0;
  if (blocked){
    const b = el("button", "frow link"); b.type = "button"; b.append(el("span", "flabel", "Blocked"), el("span", "note", String(blocked)));
    b.onclick = () => openPpl({ view: "blocked" }); box.append(b);
  }
}
async function savePrivacy(change){
  const was = priv || { who: "friends", sug: true };
  priv = { ...was, ...change }; paintSettings();
  try{ const r = await backend.setPrivacy(change.who ?? null, change.sug ?? null); priv = { who: r.who_sees, sug: r.in_suggestions !== false }; store.set("priv", priv); }
  catch{ priv = was; paintSettings(); toast("Couldn't save that. Check your connection and try again."); return; }
  paintSettings();
  toast(change.who ? (change.who === "me" ? "Saved. Only you see your answers now." : "Saved. Friends see your answers now.")
    : priv.sug ? "Saved. You can show up in suggestions." : "Saved. You won't show up in suggestions.");
  backend.account(true).then(a => { keepMe(a); if (!$("settings").hidden) renderAccount(); if (!$("me").hidden) renderProf(); }).catch(() => {});
  renderFeed();
}

// ---------- One person: a friend, a request, someone you found ----------
// ppl: what the sheet shows, as { view, p }. Views: friend, request, sent, stranger (not connected yet), remove,
// block, report, reported, blocked (your blocks) and qr (your QR code). No browser pop-ups anywhere in it.
let ppl = null, pplFrom = null;
const PERSON_VIEWS = ["friend", "request", "sent", "stranger"];
function openPpl(state){
  if ($("ppl").hidden) pplFrom = document.activeElement;
  ppl = state; drawPpl(); $("ppl").hidden = false; pplFocus();
}
// Focus goes to the main button, never a red one (a confirm lands on Cancel), or else to Close.
function pplFocus(){ setTimeout(() => { const f = [...$("pplBody").querySelectorAll(".big:not(:disabled)")].find(x => !x.classList.contains("danger")) || $("pplClose"); f.focus({ preventScroll: true }); }, 60); }
function closePpl(){ $("ppl").hidden = true; ppl = null; const f = pplFrom; pplFrom = null; if (f && f.isConnected) f.focus({ preventScroll: true }); }
$("pplClose").onclick = closePpl;
$("ppl").onclick = e => { if (e.target === $("ppl")) closePpl(); };
// A person, as what they are to you now (someone you found can be a friend already).
function openPerson(p, kind){
  if (fr){
    const f = fr.friends.find(x => x.code === p.code), q = fr.requests.find(x => x.code === p.code), s = fr.sent.find(x => x.code === p.code);
    if (f){ p = f; kind = "friend"; } else if (q){ p = { ...p, ...q }; kind = "request"; } else if (s){ p = { ...s, ...p }; kind = "sent"; }
  }
  openPpl({ view: kind, p });
}
function matchLine(p){
  const m = matchOf(p);
  if (m != null) return (m >= 80 ? "Same brain. " : m <= 30 ? "Opposites. " : "") + "You agree on " + m + "% of the questions you both answered.";
  // A match would give their picks away (0% or 100% says every one), so Verd doesn't work one out.
  if (p.private) return (short(p) ? short(p) + " keeps" : "They keep") + " their answers to themselves, so there's no match to show.";
  return "Your match shows once you've both answered " + CONFIG.min.friends + " of the same questions." + (p.shared ? " " + p.shared + " so far." : "");
}
function drawPpl(){
  if (!ppl) return;
  const { view, p } = ppl, step = el("div", "step"), hd = el("div", "hd"), h = el("h2", ""); h.id = "pplTitle"; hd.append(h);
  const big = (text, fn, cls) => { const b = el("button", "big" + (cls ? " " + cls : ""), text); b.type = "button"; b.onclick = fn; return b; };
  const go = v => () => { ppl = { ...ppl, view: v, back: PERSON_VIEWS.includes(ppl.view) ? ppl.view : ppl.back }; drawPpl(); pplFocus(); };
  const busy = async (b, fn) => { b.disabled = true; try{ await fn(); }finally{ if (b.isConnected) b.disabled = false; } };
  $("pplKick").textContent = { friend: "Friend", request: "Friend request", sent: "Request sent", stranger: "On Verd", remove: "Remove friend", block: "Block", report: "Report", reported: "Report", blocked: "Friend settings", qr: "Your QR code" }[view] || "";
  const at = p && p.username ? "@" + p.username : "", name = p ? label(p) : "";
  if (PERSON_VIEWS.includes(view)){
    const who = el("div", "who"), id = el("div"); h.textContent = name;
    id.append(h); if (at && name !== at) id.append(el("p", "", at));
    who.append(pface(p, "lg"), id); hd.replaceChildren(who);
    const facts = el("div", "facts"), fact = t => { if (t) facts.append(el("p", "", t)); };
    if (view === "friend"){ fact(matchLine(p)); fact(inCommon(p.mutual_friends)); fact(p.answered ? "Answered today's question." : "Hasn't answered today's question yet."); }
    else if (view === "request"){ fact("Added you " + ago(p.t) + " ago."); fact(inCommon(p.mutual_friends)); }
    else if (view === "sent") fact(p.invited ? "You joined from their invite link. You're friends once they open Verd." : "You sent a request" + (p.t ? " " + ago(p.t) + " ago" : "") + ". Waiting for them to accept.");
    else fact(inCommon(p.mutual_friends));
    step.append(hd, facts);
    if (view === "friend" && !p.answered) step.append(big("Send " + (short(p) || "them") + " today's question", () => nudge([p])));
    if (view === "request"){
      const two = el("div", "two");
      two.append(big("Accept", e => busy(e.currentTarget, async () => { if (await acceptRequest(p)) closePpl(); })),
        big("Not now", e => busy(e.currentTarget, async () => { if (await declineRequest(p)) closePpl(); }), "ghost"));
      step.append(two);
    }
    if (view === "stranger") step.append(big("Add friend", e => busy(e.currentTarget, async () => { if (await addNow(p, "username")) closePpl(); })));
    if (view === "sent") step.append(big("Take back request", e => busy(e.currentTarget, async () => {
      try{ await backend.removeFriend(p.code); }catch{ toast("Couldn't do that. Check your connection and try again."); return; }
      dropFriend(p.code); toast("Request taken back. " + notTold(p)); closePpl(); await loadFriends(true);
    }), "ghost"));
    const acts = el("div", "acts"), act = (text, fn) => { const b = el("button", "", text); b.type = "button"; b.onclick = fn; acts.append(b); };
    if (view === "friend") act("Remove friend", go("remove"));
    act("Block " + (at || name), go("block"));
    act("Report " + (at || name), go("report"));
    step.append(acts);
  } else if (view === "remove"){
    h.textContent = "Remove " + name + "?";
    hd.append(el("p", "", "You'll stop seeing each other's answers and how often you agree. " + notTold(p)));
    step.append(hd, big("Remove", e => busy(e.currentTarget, async () => {
      try{ await backend.removeFriend(p.code); }catch{ toast("Couldn't remove them. Check your connection and try again."); return; }
      dropFriend(p.code); toast("Removed. " + notTold(p)); closePpl(); await loadFriends(true);
    }), "danger"), big("Cancel", go(ppl.back || "friend"), "ghost"));
  } else if (view === "block"){
    h.textContent = "Block " + name + "?";
    hd.append(el("p", "", "Neither of you can find, add or see the other on Verd: no requests, answers or posts. " + notTold(p) + " You can unblock them in Settings."));
    step.append(hd, big("Block", e => busy(e.currentTarget, async () => {
      try{ await backend.block(p.code); }catch{ toast("Couldn't block them. Check your connection and try again."); return; }
      dropFriend(p.code); toast("Blocked. " + notTold(p)); closePpl();
      if ($("ffound").textContent.includes(at || name)) $("ffound").replaceChildren();
      await loadFriends(true); if (ask.api && ask.api.refresh) ask.api.refresh();
    }), "danger"), big("Cancel", go(ppl.back || "stranger"), "ghost"));
  } else if (view === "report"){
    h.textContent = "Report " + (at || name);
    hd.append(el("p", "", "What's wrong? A moderator looks at every report, and nobody is told who sent it."));
    const list = el("div", "reasons");
    for (const why of ["Being mean or bullying", "Pretending to be someone else", "Spam or scams", "Something else"]){
      const b = el("button", "", why); b.type = "button";
      b.onclick = async () => {
        for (const x of list.children) x.disabled = true;
        try{ await backend.reportUser(p.code, why); }
        catch(err){ for (const x of list.children) x.disabled = false;
          toast(/enough reports/.test((err && err.message) || "") ? "That's a lot of reports today. Try again tomorrow." : "Couldn't send the report. Check your connection and try again."); return; }
        ppl = { ...ppl, view: "reported" }; drawPpl(); pplFocus();
      };
      list.append(b);
    }
    step.append(hd, list, big("Cancel", go(ppl.back || "stranger"), "ghost"));
  } else if (view === "reported"){
    h.textContent = "Thanks for telling us.";
    hd.append(el("p", "", "A moderator will take a look. You can also block " + name + ", so you never see each other on Verd."));
    step.append(hd, big("Block " + (at || name), go("block"), "danger"), big("Done", closePpl, "ghost"));
  } else if (view === "blocked"){
    h.textContent = "People you blocked";
    hd.append(el("p", "", "Neither of you can find, add or see the other on Verd. Unblocking doesn't make you friends again, and they aren't told."));
    const list = el("div", "plist"); step.append(hd, list);
    if (!ppl.list){
      list.append(el("p", "", "Loading…"));
      backend.myBlocks().then(l => { if (ppl && ppl.view === "blocked"){ ppl.list = l; drawPpl(); } })
        .catch(() => { if (ppl && ppl.view === "blocked") list.replaceChildren(el("p", "", "Couldn't load them. Check your connection.")); });
    } else if (!ppl.list.length) list.append(el("p", "", "Nobody right now."));
    else for (const b of ppl.list){
      const row = el("div"), un = el("button", "", "Unblock"), who = el("span", "pwho"), n = label(b, "Someone you blocked");
      un.type = "button"; un.setAttribute("aria-label", "Unblock " + n);
      un.onclick = () => busy(un, async () => {
        try{ await backend.unblock(b.code); }catch{ toast("Couldn't unblock. Check your connection and try again."); return; }
        toast("Unblocked. They aren't told."); ppl.list = ppl.list.filter(x => x.code !== b.code); drawPpl(); await loadFriends(true);
      });
      who.append(el("b", "", n), el("small", "", "Blocked " + ago(b.t) + " ago"));
      row.append(pface(b), who, un); list.append(row);
    }
  } else if (view === "qr"){
    h.textContent = "Add me on Verd";
    hd.append(el("p", "", ppl.tok ? "Your friend points their camera here and opens the link. You're friends right away." : "Your friend points their camera here and opens the link to send you a friend request."));
    const box = el("div", "qr"); box.innerHTML = qrSvg(ppl.qr, ppl.url);
    step.append(hd, box, big("Share invite link", () => shareInvite(ppl.url, ppl.tok)), big("Copy link", () => copyOrShow(ppl.url, "Invite link copied."), "ghost"));
  }
  $("pplBody").replaceChildren(step);
}

// ---------- What your friends picked today ----------
// Once you've answered (the database won't say before), and only friends who share their answers. Asked for again
// after your answer arrives, and when you come back to Verd.
let fvCall = 0, fvAt = 0;
async function loadFV(force){
  // Asked even with nobody on the list yet but a request out: they may have added you back since the list was read.
  if (!liveOn() || !backend.friendsVotes || !fr || !fr.friends.length && !fr.sent.length){ if (fv){ fv = null; afterFV(); } return; }
  if (!force && fv && Date.now() - fvAt < 30000) return;
  const call = ++fvCall; let r;
  try{ r = await backend.friendsVotes(); }catch{ return; }
  if (call !== fvCall || !r || r.day !== todayKey) return;
  fvAt = Date.now();
  if (JSON.stringify(r) !== JSON.stringify(fv)){
    fv = r; afterFV();
    // A friend there who isn't on the list yet added you back: the list catches up too.
    if (r.friends.some(f => !fr.friends.some(x => x.code === f.code))) loadFriends(true);
  }
}
// New answers from friends show up after the reveal, never during it.
function afterFV(){ setTimeout(() => idle(renderFeed), Math.max(0, revealing - Date.now())); }
// The line under today's verdict: which friends picked what you picked, or what most of them picked.
function friendsLine(mine, g){
  if (!mine || g || !fv || !fv.open || !fv.friends.length || modeNow() !== "live") return null;
  const ans = fv.friends.filter(f => f.answered); if (!ans.length) return null;
  const pick = l => l.slice(0, 3).map(f => ({ code: f.code, avatar: f.avatar || null, name: f.name || null }));
  const shown = ans.filter(f => f.c != null && f.c < options.length), same = shown.filter(f => f.c === mine.choice);
  if (same.length) return { text: names(same) + " picked " + options[mine.choice] + " too", who: pick(same) };
  if (shown.length){
    const by = options.map((_, i) => shown.filter(f => f.c === i)), lead = by.reduce((a, l, i) => l.length > by[a].length ? i : a, 0);
    return { text: names(by[lead]) + " picked " + options[lead], who: pick(by[lead]) };
  }
  return { text: names(ans) + " answered", who: pick(ans) };
}
function friendsLineEl(f){
  const b = el("button", "fline"), st = el("span", "fstack");
  st.setAttribute("aria-hidden", "true"); for (const p of f.who) st.append(pface(p, "xs"));
  b.type = "button"; b.append(st, el("span", "", f.text));
  // The friends slide joins the feed once the reveal is over; a tap before then adds it right away.
  b.onclick = () => {
    const find = () => $("feed").querySelector('.slide[data-id="friends"]');
    if (!find() && friendsReady()) renderFeed();
    const t = find(); if (t) $("feed").scrollTo({ top: t.offsetTop, behavior: calm() ? "auto" : "smooth" });
  };
  return b;
}
const friendsReady = () => modeNow() === "live" && !!fv && fv.open && !!fv.friends.length && !!myVotes[todayKey] && !guessing(myVotes[todayKey]);
// Its own slide under today's question: what friends picked next to everyone (once the verdict is in), who keeps
// their answers to themselves, and who hasn't answered yet, with one tap to send them today's question.
function friendsSlide(){
  const mine = myVotes[todayKey].choice, s = shell("friends", HOUSE.people), body = el("div", "sbody");
  const ans = fv.friends.filter(f => f.answered), shown = ans.filter(f => f.c != null && f.c < options.length), quiet = ans.filter(f => f.c == null || f.c >= options.length);
  const notYet = fv.friends.filter(f => !f.answered), k = shown.filter(f => f.c === mine).length, v = shown.length;
  const kept = l => names(l) + (l.length === 1 && short(l[0]) ? " answered and keeps it private." : " answered and keep it private.");
  const head = !ans.length ? "None of your friends have answered yet."
    : !v ? kept(quiet)
    : k === v ? names(shown) + (v === 1 && short(shown[0]) ? " is" : " are") + " with you."
    : !k ? (v === 1 ? names(shown) + " picked " + options[shown[0].c] + "." : "None of your friends picked " + options[mine] + ".")
    : k + " of " + v + " friends " + (k === 1 ? "is" : "are") + " with you.";
  body.append(el("div", "kicker", "Your friends · No. " + (today + 1)), el("h2", "stext m", head));
  if (v){
    const world = todayState() === "revealed" ? shares(countsOf(res.world)) : null, box = el("div", "fans");
    options.forEach((o, i) => {
      const who = shown.filter(f => f.c === i), row = el("div", "fopt" + (i === mine ? " you" : "")), bar = el("i", "fbar");
      bar.style.setProperty("--p", who.length / v); bar.setAttribute("aria-hidden", "true");
      row.append(el("span", "flab", o), el("b", "", who.length + (who.length === 1 ? " friend" : " friends")), bar);
      const meta = el("div", "fmeta");
      if (world) meta.append(el("span", "fev", "Everyone " + world[i] + "%"));
      for (const f of who.slice(0, 3)){ const c = el("span", "fchip"); c.append(pface(f, "xs"), el("span", "", short(f) || "A friend")); meta.append(c); }
      if (who.length > 3) meta.append(el("span", "fev", "+" + (who.length - 3) + " more"));
      if (meta.children.length) row.append(meta);
      box.append(row);
    });
    body.append(box);
    if (quiet.length) body.append(el("p", "ssub", kept(quiet)));
  }
  if (notYet.length){
    const b = el("button", "cta ghost", notYet.length === 1 && short(notYet[0]) ? "Send " + short(notYet[0]) + " today's question" : "Send them today's question");
    b.type = "button"; b.onclick = () => nudge(notYet);
    body.append(el("p", "ssub", "Not yet today: " + names(notYet) + "."), b);
  }
  const foot = el("div", "sfoot"), acts = el("div", "sacts");
  acts.append(iact("share", "Share", "Share", shareDaily), iact("save", "Save card", "", saveDaily));
  foot.append(el("span", "sinfo", priv && priv.who === "me" ? "Only you see what you picked." : "Your friends see what you picked. Nobody else does."), acts);
  s.append(body, foot); return s;
}
// A nudge is your own share sheet with today's question: Verd itself never sends anyone anything.
async function nudge(list){
  track("share_clicked", { what: "nudge" });
  const n = list.length === 1 ? short(list[0]) : "", text = (n ? n + ", today's" : "Today's") + " Verd is up: " + question + " What's your answer?", url = dayLink(today);
  try{ if (navigator.share){ await navigator.share({ title: "What's the Verd?", text, url }); return; } }catch(e){ if (e && e.name === "AbortError") return; }
  copyOrShow(text + " " + url, "Copied. Send it to " + (n || "your friends") + ".");
}
$("recapShare").onclick = () => { const r = recapData(), p = profile(); if (!r) return; track("share_clicked", { what: "week" });
  copyOrShow("My week on Verd\n" + r.answered + "/7 days answered" + (r.known ? ", with the majority " + r.maj + " of " + r.known + " times" : "") + "\n" + (p.type ? "I'm a " + p.type + ". " : "") + r.s + " day streak\nWhat are you? " + inviteUrl(), "Copied. Post it anywhere."); };
// ---------- Invites ----------
// Your invite link is the site plus #f=CODE&n=Name. Nothing after the # is ever sent to a server, and the
// name is optional. Opening a friend's link adds them on your phone; the link is then cleared from the address bar.
const cleanName = s => String(s || "").normalize("NFC").replace(/[^\p{L}\p{M} '’-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 24);
// tok: an invite from the database. Whoever joins with it is your friend both ways, with no request to accept.
// base: where the link goes before the #part (the site, or a day's share page).
function inviteUrl(tok, base){
  const c = myCode(), n = cleanName(store.get("myName", ""));
  return (base || siteUrl()) + (/^[A-Z2-9]{6}$/.test(c) ? "#" + (tok ? "i=" + tok + "&" : "") + "f=" + c + (n ? "&n=" + encodeURIComponent(n) : "") : "");
}
// A day's own link. Where the site has share pages (on Vercel) it's /q/<day>, and apps show a picture of the
// question with it. Opening it brings you here: today's question, or that day's results for an older day.
const dayLink = n => CONFIG.sharePages ? siteUrl() + "q/" + dayKey(n) : siteUrl();
// Arriving from an older day's link (?d=<day>): its results open over today's question, once Verd can fetch them.
function takeDayParam(){
  const p = new URLSearchParams(location.search), d = p.get("d");
  if (d === null) return -1;
  p.delete("d"); const rest = p.toString();
  history.replaceState(null, "", location.pathname + (rest ? "?" + rest : "") + location.hash);
  const n = /^\d{4}-\d{2}-\d{2}$/.test(d) ? dayIndex(d, DATA.start) : -1;
  return n >= 0 && n < today ? n : -1;
}
// Arriving from a post's link (/p/<id> sends you to ?p=<id>): Verd opens that post once it's in your feed. Kept for
// 2 days, so it outlasts signing in. A friends-only post opens only for its writer's friends; until it can, one
// word on why, after any joining from the link is done.
function takePostParam(){
  const q = new URLSearchParams(location.search), id = q.get("p");
  if (id === null) return;
  q.delete("p"); const rest = q.toString();
  history.replaceState(null, "", location.pathname + (rest ? "?" + rest : "") + location.hash);
  if (!/^[1-9]\d{0,17}$/.test(id)) return;
  const h = new URLSearchParams(location.hash.slice(1));
  store.set("linkPost", { id: "p" + id, at: Date.now(), name: cleanName(h.get("n")), code: (h.get("f") || "").trim().toUpperCase(), tok: /^[0-9a-f]{32}$/i.test(h.get("i") || ""), told: false });
}
// postsIn: people's posts have loaded at least once. Until then, and on the live site until your friends have been
// read from the database (frDone), a post that can't open yet isn't called one you can't see.
let postsIn = false;
function openLinkedPost(){
  const l = store.get("linkPost", null); if (!l || !ask.api || !postsIn) return;
  if (!(Date.now() - l.at < 2 * 864e5)){ store.set("linkPost", null); return; }
  // Never pulled out from under you: only on the feed, with nothing open over it.
  if (onPage() || ["compose", "sheet", "acct", "signup", "ppl", "dayview"].some(id => !$(id).hidden)) return;
  const p = ask.posts.find(x => x.id === l.id);
  if (p && visible(p, true)){ store.set("linkPost", null); openPost(p.id); return; }
  if (l.told || store.get("invite", null) || (liveOn() && !frDone)) return;
  store.set("linkPost", { ...l, told: true });
  // Their own post, with their invite: it opens once you're friends both ways (their app adds you back the next
  // time they open Verd, or they accept your request). Anyone else's: only its writer's friends can open it.
  const who = l.name || "your friend", waiting = /^[A-Z2-9]{6}$/.test(l.code || "") && !(fr && fr.friends && fr.friends.some(f => f.code === l.code));
  const msg = !waiting ? "You can't see that post. It's for friends or another place, or it's gone."
    : l.tok ? "You'll see the post as soon as " + who + " opens Verd." : "You'll see the post once " + who + " accepts your request.";
  setTimeout(() => toast(msg), Math.max(0, (toast.at || 0) + 2600 - Date.now()));   // after any word already showing
}
// Your name (or your @name) is needed before you invite, add or accept anyone, so friends always see a name, never a code.
// On Me it's asked right in Add friends (until you've given it); anywhere else, in Settings.
function nameMissing(){ return !cleanName(store.get("myName", "")) && !(signedInReal && (store.get("me", null) || {}).username); }
function needName(){
  if (!nameMissing()) return false;
  const onMe = !$("me").hidden, f = $(onMe ? "addMyName" : "myname");
  if (onMe) $("addName").hidden = false; else if ($("settings").hidden) showPageNow("settings");
  $(onMe ? "addNameErr" : "nameErr").hidden = false; f.focus(); f.scrollIntoView({ block: "center" });
  return true;
}
$("invite").onclick = async () => {
  if (needName()) return;
  if (!/^[A-Z2-9]{6}$/.test(myCode())){ toast("Your invite link is ready after your first answer."); return; }
  track("share_clicked", { what: "invite" });
  const tok = backend && backend.myInvite ? await backend.myInvite() : null;
  shareInvite(inviteUrl(tok), tok);
};
$("joinInv").onclick = () => joinInvite();
// Your first name has two boxes: Settings, and Add friends on Me while it's missing. Both save the same name.
const NAME_BOXES = [["myname", "nameErr"], ["addMyName", "addNameErr"]];
for (const [id, err] of NAME_BOXES){
  const f = $(id); f.value = store.get("myName", "");
  f.onchange = () => {
    if (blockedText(f.value)){ toast(BLOCK_MSG); f.value = store.get("myName", ""); return; }
    const v = cleanName(f.value); store.set("myName", v);
    for (const [i, e] of NAME_BOXES){ $(i).value = v; if (v) $(e).hidden = true; }
    if (backend && backend.setName) backend.setName();
    if (!$("me").hidden) renderProf();
  };
  f.oninput = () => { if (cleanName(f.value)) $(err).hidden = true; };
}
function takeInvite(){
  const h = new URLSearchParams(location.hash.slice(1)), code = (h.get("f") || "").trim().toUpperCase();
  if (!h.has("f")) return;
  history.replaceState(null, "", location.pathname + location.search);
  if (!/^[A-Z2-9]{6}$/.test(code)) return;
  track("invite_link_opened", { kind: /^[0-9a-f]{32}$/i.test(h.get("i") || "") ? "joined" : "added" });
  if (ownCode(code)){ toast("That's your own invite link."); return; }
  const name = cleanName(h.get("n")), tok = (h.get("i") || "").toLowerCase();
  if (name) store.set("nicks", { ...store.get("nicks", {}), [code]: name });
  addFriend(code);
  // An invite from the database: joining makes you friends both ways. Offered once Verd knows whether Google is on.
  if (/^[0-9a-f]{32}$/.test(tok) && modeNow() === "live"){ store.set("invite", { tok, code, name }); if (inviteReady) joinInvite(); return; }
  if (modeNow() === "live") track("friend_request_sent", { how: "link" });
  // Before Verd is live there's nothing to compare yet, so the toast doesn't promise it.
  toast("Added " + (name || "your friend") + "." + sentLine(name));
  if (!$("me").hidden) renderMe();
}
addEventListener("hashchange", takeInvite);
// What happens after you add someone: on the live site they get a friend request to accept. That goes out once
// you have an account (your first answer), since nothing is sent before that.
function sentLine(name){
  if (modeNow() === "device") return "";
  return backend && backend.hasAccount && backend.hasAccount() ? " " + (name || "They") + " will see your friend request on their Me tab."
    : " Answer today's question and " + (name || "they") + " will get your friend request.";
}
// Joining from an invite link. 13 or older: the month and year, then Google, and you're friends. Under 13, or
// with Google sign-in off: one tap to join, with no Google. Nothing happens until you tap, so opening a link
// still makes no account. Not now keeps the invite until you join from Me.
let inviteReady = false;
async function joinInvite(){
  const inv = store.get("invite", null); if (!inv || !backend || !backend.acceptInvite) return;
  const born = /^(\d{4})-(\d{2})$/.test(store.get("born", ""));
  let real = false; try{ real = signInReady && !!(await backend.account(true)).real; }catch{}
  const named = !!cleanName(store.get("myName", ""));
  if (real && named) return acceptInvite();
  if (!born) return openAcct("age", "invite");
  if (real) return openAcct("join", "invite");
  openAcct(signInReady && !under13() ? "signin" : "join", "invite");
}
async function acceptInvite(){
  const inv = store.get("invite", null); if (!inv) return;
  closeAcct();
  try{
    const r = await backend.acceptInvite(inv.tok); store.set("invite", null);
    if (r && r.own){ toast("That's your own invite link."); return; }
    keepNames([r]); addFriend(r.code, "live");   // joining added them in the database already
    track("friend_added", { how: "invite" });
    toast("You and " + (r.name || inv.name || "your friend") + " are friends now."); checkBadges(); openLinkedPost();
  }catch(e){
    if (/invite expired/.test((e && e.message) || "")){ store.set("invite", null); toast("That invite has run out. Ask " + (inv.name || "your friend") + " for a new link."); }
    else toast("Couldn't join. Check your connection and try again.");
  }
  showCode(); renderMe(); order = []; renderFeed(); loadFriends(true);
}
// Add a friend: their 6-character code, or their whole invite link pasted in. Spaces, dashes and lower case are fine.
// What went wrong is said right under the box, so a name typed in the wrong box is easy to spot.
function readFriend(raw){
  const v = String(raw || "").trim(), link = /[#&?]f=([^&\s]*)/i.exec(v);
  if (link){ const n = /[#&?]n=([^&\s]*)/i.exec(v); let name = ""; try{ name = n ? decodeURIComponent(n[1].replace(/\+/g, " ")) : ""; }catch{}
    return { code: link[1].toUpperCase(), name: cleanName(name) }; }
  return { code: v.toUpperCase().replace(/[\s-]/g, ""), name: "" };
}
function friendError(v){
  const { code } = readFriend(v);
  if (!code) return "Type your friend's code, or paste their invite link.";
  if (/\s/.test(v.trim()) && /^[\p{L} '’-]+$/u.test(v.trim()) || /^[\p{L}'’-]+$/u.test(v.trim()) && v.trim().length > 6)
    return "That looks like a name. Your own name goes in Settings. Here, type the 6-character code your friend sees on their Me tab.";
  if (/[^A-Z0-9]/.test(code)) return "A code is only letters and numbers, like K7MPX2.";
  if (code.length !== 6) return "A code is 6 letters and numbers. That one has " + code.length + ".";
  if (/[01IO]/.test(code)) return "Codes never use 0, 1, I or O. Check the code with your friend.";
  if (code === $("mycode").textContent || ownCode(code)) return "That's your own code. Type your friend's code instead.";
  return "";
}
const showFerr = m => { $("ferr").textContent = m; $("ferr").hidden = !m; $("fcode").setAttribute("aria-invalid", m ? "true" : "false"); };
$("fcode").oninput = () => { if (!$("ferr").hidden) showFerr(""); };
$("fform").onsubmit = async e => { e.preventDefault();
  if (needName()) return;
  const v = $("fcode").value, err = friendError(v); if (err){ showFerr(err); $("fcode").focus(); return; }
  const r = readFriend(v), name = cleanName($("fnick").value) || r.name, had = friends().includes(r.code);
  if (name) store.set("nicks", { ...store.get("nicks", {}), [r.code]: name });
  $("fcode").value = $("fnick").value = ""; showFerr(""); document.activeElement && document.activeElement.blur();
  // With an account on the live site it goes straight away, and the database says what happened.
  if (!had && liveOn()){ await addNow({ code: r.code, name }, "code"); return; }
  if (!had){ addFriend(r.code); if (modeNow() === "live") track("friend_request_sent", { how: "code" }); }
  const who = name || "your friend";
  toast(had ? (name ? "Renamed to " + name + "." : who + " is already on your list.") : "Added " + who + "." + sentLine(name));
  checkBadges(); renderMe(); order = []; renderFeed(); };
function ageOptions(month, year){
  const pick = (s, label) => { const o = new Option(label, "", true, true); o.disabled = true; s.add(o); };
  pick(month, "Month"); pick(year, "Year");
  ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
    .forEach((m, i) => month.add(new Option(m, String(i + 1).padStart(2, "0"))));
  for (let y = new Date().getFullYear(); y >= 1920; y--) year.add(new Option(String(y), String(y)));
}
// The age answer on this phone. Under 13: state and city are cleared and no longer used.
function saveBorn(v){
  store.set("born", v); if (under13()) stopAnalytics();
  if (!ageOk()){ store.set("state", ""); store.set("city", ""); $("mystate").value = $("mycity").value = ""; if (ask.scope === "state" || ask.scope === "city") ask.scope = "world"; }
  drawPlace(); renderTop(); order = []; renderFeed();
}
function setupPlace(){
  const sel = $("country");
  Object.entries(COUNTRIES).sort((a, b) => a[0] === "XX" ? 1 : b[0] === "XX" ? -1 : a[1].localeCompare(b[1])).forEach(([cc, name]) => sel.add(new Option(flag(cc) + "  " + name, cc)));
  sel.value = guessCountry(); $("mycity").value = store.get("city", ""); $("mystate").value = store.get("state", "");
  const changed = () => { order = []; renderFeed(); };
  sel.onchange = () => { store.set("country", sel.value); changed(); };
  $("mycity").onchange = () => { store.set("city", $("mycity").value.trim()); changed(); };
  $("mystate").onchange = () => { store.set("state", $("mystate").value.trim()); changed(); };
  // The age question: month and year, nothing chosen until you choose.
  ageOptions($("bmonth"), $("byear")); ageOptions($("amonth"), $("ayear"));
  $("bmonth").onchange = $("byear").onchange = () => { if ($("bmonth").value && $("byear").value) saveBorn($("byear").value + "-" + $("bmonth").value); };
  drawPlace();
}
function drawPlace(){
  const asked = bornAt() != null, ok = ageOk();
  $("ageAsk").hidden = asked; $("placeFields").hidden = !ok; if (under13()) $("suggest").hidden = true;
  $("placeNote").textContent = asked && !ok ? "State and city are for people 13 and older, so Verd only uses your country."
    : "Used to compare answers with people near you. Never your exact location.";
}

// ---------- Search ----------
const SEARCH_ICON = '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>';
const CLOCK_ICON = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/></svg>';
const searchable = () => ask.api ? ask.posts.filter(p => visible(p, true)) : [];
const heat = p => totalOf(p) + 2 * liveComments(p).length;
function remember(q){ q = q.trim(); if (q.length < 2) return; store.set("recentQ", [q, ...store.get("recentQ", []).filter(x => norm(x) !== norm(q))].slice(0, 8)); }
function highlight(text, words){
  const frag = document.createDocumentFragment(); if (!words.length){ frag.append(text); return frag; }
  const re = new RegExp("(" + words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")", "ig");
  text.split(re).forEach((part, i) => frag.append(i % 2 ? el("mark", "", part) : part)); return frag;
}
function openPost(id){
  pickedScope = true;
  if (id === "daily"){ ask.scope = "world"; order = []; renderTop(); showPage("feed"); renderFeed(); $("feed").scrollTop = 0; return; }
  const p = ask.posts.find(x => x.id === id); if (!p) return;
  ask.scope = p.scope; order = []; jumpTo = id; renderTop(); showPage("feed"); renderFeed();
}
function resultRow(p, words, onTap){
  const b = el("button", "res"), mini = el("div", "mini"), rb = el("div", "rb");
  hue(mini, p.colorPair || COLORS[(typeof p.color === "number" ? p.color : hash(p.id)) % COLORS.length]);
  if (p.imgs && p.imgs.length){ const im = el("img"); im.src = p.imgs[0]; im.alt = ""; mini.append(im); } else mini.append(el("span", "", p.badge || "?"));
  const t = el("div", "rt"); t.append(highlight(p.text, words));
  rb.append(t, el("div", "rm", p.meta)); b.append(mini, rb); b.onclick = onTap; return b;
}
const badgeOf = p => { const t = totalOf(p); return (ask.myVotes[p.id] || p.author === ask.api.me) && t && p.yes != null ? pct(p.yes, t) + "%" : "?"; };
function postMeta(p){
  const total = totalOf(p), nC = liveComments(p).length, seenIt = ask.myVotes[p.id] || p.author === ask.api.me, lab = sideLabels(p);
  return [placeLabel(p), total + (total === 1 ? " vote" : " votes"), nC ? nC + (nC === 1 ? " comment" : " comments") : "", seenIt && total && p.yes != null ? pct(p.yes, total) + "% " + lab[0] : "Tap to judge"].filter(Boolean).join(" · ");
}
function section(title, action){ const sec = el("div"), h = el("div", "shd"); h.append(el("h3", "", title)); if (action) h.append(action); sec.append(h); return sec; }
function renderSearch(){
  const raw = $("q").value, q = norm(raw), box = $("sres"); box.innerHTML = ""; $("qclear").hidden = !raw;
  const posts = searchable(), days = aired();
  if (!q){
    const recent = store.get("recentQ", []);
    if (recent.length){
      const clr = el("button", "lnk", "Clear"); clr.onclick = () => { store.set("recentQ", []); renderSearch(); };
      const sec = section("Recent", clr);
      for (const r of recent){ const row = el("div", "rrow"); row.innerHTML = CLOCK_ICON; const go = el("span", "", r); go.style.cursor = "pointer"; go.onclick = () => { $("q").value = r; renderSearch(); };
        const x = el("button", "rx", "×"); x.setAttribute("aria-label", "Remove"); x.onclick = () => { store.set("recentQ", recent.filter(y => y !== r)); renderSearch(); }; row.append(go, x); sec.append(row); }
      box.append(sec);
    }
    // Topics with questions out so far or debates, then the ones coming up next. Never a dead "Be the first".
    const stats = TOPICS.map(([id, name, , ci], i) => { const ps = posts.filter(p => p.cat === id), nq = days.filter(n => topicOfDay(n) === id).length;
        return { id, name, ci, i, nq, n: ps.length, heat: ps.reduce((a, p) => a + heat(p), 0), soon: daysUntil(d => topicOfDay(d) === id) }; })
      .filter(t => t.nq || t.n || t.soon)
      .sort((a, b) => b.heat - a.heat || (b.nq + b.n) - (a.nq + a.n) || (a.soon || 99) - (b.soon || 99) || a.i - b.i).slice(0, 6);
    const trending = stats.some(t => t.heat > 0), sec = section(trending ? "Trending topics" : "Topics"), grid = el("div", "topics");
    stats.forEach((t, i) => { const b = hue(el("button", "topic"), HOUSE.question), sign = el("span", "tsign", TOPIC_SIGN[t.id] || "");
      sign.setAttribute("aria-hidden", "true"); b.append(sign);
      if (trending){ const rk = el("span", "rk", String(i + 1)); rk.setAttribute("aria-hidden", "true"); b.append(rk); }
      const what = [t.nq ? t.nq + (t.nq === 1 ? " question" : " questions") : "", t.n ? t.n + (t.n === 1 ? " debate" : " debates") : ""].filter(Boolean).join(" · ");
      b.append(el("b", "", t.name), el("small", "", what || "Next one " + inDays(t.soon)));
      b.onclick = () => { $("q").value = t.name; remember(t.name); renderSearch(); }; grid.append(b); });
    sec.append(grid); box.append(sec);
    const qs = section("Questions so far"); for (const n of days.slice(0, 6)) qs.append(dayRow(n, [], "")); box.append(qs);
    const hot = posts.filter(p => heat(p) > 0).sort((a, b) => heat(b) - heat(a)).slice(0, 5);
    if (hot.length){ const hs = section("Hot debates"); for (const p of hot) hs.append(resultRow({ ...p, meta: postMeta(p), badge: badgeOf(p) }, [], () => openPost(p.id))); box.append(hs); }
    return;
  }
  const words = q.split(/\s+/).filter(w => w.length > 0), topic = TOPICS.find(([id, name]) => norm(name) === q || norm(name).startsWith(q) && q.length >= 3 || id === q);
  const hasWords = d => words.every(w => norm(qFor(d)[0]).includes(w));
  const qHits = days.filter(n => hasWords(n) || (topic && topicOfDay(n) === topic[0]));
  const hits = posts.map(p => { const t = norm(p.text), m = words.filter(w => t.includes(w)).length, on = topic && p.cat === topic[0];
      return { p, score: (m === words.length ? 10 : m * 2) + (on ? 6 : 0) + Math.log1p(heat(p)) }; })
    .filter(h => h.score >= 6).sort((a, b) => b.score - a.score).map(h => h.p);
  const out = section(topic ? topic[1] : "Results");
  for (const n of qHits) out.append(dayRow(n, topic ? [] : words, raw));
  for (const p of hits.slice(0, 30)) out.append(resultRow({ ...p, meta: postMeta(p), badge: badgeOf(p) }, topic && !words.some(w => norm(p.text).includes(w)) ? [] : words, () => { remember(raw); openPost(p.id); }));
  const found = out.children.length > 1; if (found) box.append(out);
  // A question that hasn't dropped yet is announced, never shown: "Something on pizza is coming up."
  const soon = qHits.length ? 0 : daysUntil(d => topic ? topicOfDay(d) === topic[0] : hasWords(d)), e = el("div", "sempty");
  if (soon) e.append(el("h2", "", (topic ? topic[1] + " questions are" : "Something on “" + raw.trim() + "” is") + " coming up."), el("p", "note", "The next one drops " + inDays(soon) + "."));
  else {
    e.append(el("h2", "", found ? "Got a take on " + raw.trim() + "?" : "Nothing on “" + raw.trim() + "” yet."));
    // Where posting isn't open, the next step is suggesting it as a question for everyone.
    const act = postingOpen() ? ["Start a debate", found ? "Put it up and let people decide." : "Be the first. Ask it and let people decide.", () => { remember(raw); openCompose(topic ? "" : asQuestion(raw)); }]
      : canSuggest() ? ["Suggest it as a daily question", "Good ones become the question for everyone.", () => { remember(raw); suggestFrom(topic ? "" : asQuestion(raw)); }] : null;
    if (act){ const go = el("button", "b2", act[0]); go.onclick = act[2]; e.append(el("p", "note", act[1]), go); }
  }
  box.append(e);
}
const asQuestion = s => s.trim().replace(/\?*$/, "") + "?";
function suggestFrom(text){ $("sq").value = text; showPage("settings"); setTimeout(() => $("suggest").scrollIntoView({ block: "center", behavior: calm() ? "auto" : "smooth" }), 350); }
// A daily question in search: today's opens the feed, an older one opens its final verdict.
function dayRow(n, words, raw){
  const [dq, o] = qFor(n), mine = myVotes[dayKey(n)], counted = !backend || backend.mode !== "device";
  const meta = [n === today ? "Today's question" : dateLabel(n), n === today && res && res.world && res.world.n ? num(res.world.n) + " answers" : "",
    mine ? "You said " + o[mine.choice] : n === today ? "Tap to answer" : counted ? "See the verdict" : ""].filter(Boolean).join(" · ");
  return resultRow({ id: "day" + n, text: dq, colorPair: HOUSE.question, badge: "No." + (n + 1), meta }, words, () => { if (raw.trim()) remember(raw); if (n === today) openPost("daily"); else openDay(n); });
}

// ---------- A past question: its final verdict, full screen ----------
let dayOpen = -1;
function openDay(n){
  const key = dayKey(n), cached = store.get("res:" + key, null);
  dayOpen = n; $("dayview").hidden = false; drawDay(n, cached || undefined); paintStatusBar();
  if (!backend || !backend.results) return;
  backend.results(key, qFor(n)[1].length, myPlace()).then(r => { if (dayOpen === n) drawDay(n, r || null); }, () => { if (dayOpen === n && !cached) drawDay(n, null); });
}
function closeDay(){ dayOpen = -1; $("dayview").hidden = true; paintStatusBar(); }
const drawDay = (n, r) => { const s = daySlide(n, r); s.classList.add("awake"); $("dayslot").replaceChildren(s); fitAll([s]); };
// r: that day's results. undefined while they load, null if they couldn't be loaded.
function daySlide(n, r){
  const [dq, o] = qFor(n), mine = myVotes[dayKey(n)], c = r ? countsOf(r.world) : null, total = r && r.world ? r.world.n : 0;
  const s = shell("past", HOUSE.question), body = el("div", "sbody");
  body.append(el("div", "kicker", "No. " + (n + 1) + " · " + dateLabel(n)), el("h2", "stext" + sizeClass(dq), dq));
  let lines;
  if (r === undefined) lines = ["Loading the verdict…"];
  else if (r === null) lines = ["Couldn't load the verdict.", "Check your connection and try again."];
  else if (c) lines = [finalLine(c, o, mine)];
  else if (r.mode === "device") lines = [mine ? "You said " + o[mine.choice] + "." : "You didn't answer this one.", "Live results weren't switched on yet, so there's no verdict."];
  else if (!total) lines = ["Nobody answered this one on Verd."];
  else lines = ["Not enough answers for a verdict.", num(total) + (total === 1 ? " person" : " people") + " answered. A verdict needs " + num((r.min && r.min.world) || CONFIG.min.world) + "."];
  body.append(el("p", "sverdict", lines[0])); if (lines[1]) body.append(el("p", "ssub", lines[1]));
  if (r === null){ const b = el("button", "cta ghost", "Try again"); b.onclick = () => openDay(n); body.append(b); }
  const box = answers("past", o, c ? shares(c) : null, mine ? mine.choice : -1, () => {}, false);
  for (const b of box.children) b.disabled = true;
  if (r === undefined) box.classList.add("wait");
  const foot = el("div", "sfoot"); foot.append(el("span", "sinfo", total ? num(total) + (total === 1 ? " answer" : " answers") : ""), el("div", "sacts"));
  s.append(body, box, foot); return s;
}
$("dclose").onclick = closeDay;
$("q").oninput = renderSearch;
$("q").onkeydown = e => { if (e.key === "Enter"){ remember($("q").value); $("q").blur(); } };
$("qclear").onclick = () => { $("q").value = ""; renderSearch(); $("q").focus(); };
$("qcancel").onclick = () => { $("q").value = ""; showPage("feed"); };

// ---------- Works offline ----------
// sw.js keeps Verd on the phone, so it opens with no connection and answers wait in the outbox (notes in sw.js).
// Only the real site registers it: the claude.ai preview has no manifest.
if ("serviceWorker" in navigator && document.querySelector('link[rel="manifest"]')){
  const register = () => navigator.serviceWorker.register("sw.js").catch(() => {});
  if (document.readyState === "complete") register(); else addEventListener("load", register);
}

// ---------- Navigation ----------
function showPage(name){ withTransition(() => showPageNow(name)); }
// Installed on an iPhone, the status bar takes the page's theme colour. It matches whatever fills the top of the
// screen: black over the feed, a past question and a new post; the page's own background over Me and Search.
const themeMeta = document.querySelector('meta[name="theme-color"]');
function paintStatusBar(){
  if (!themeMeta) return;
  const paged = document.querySelector(".app").classList.contains("paged") && $("dayview").hidden && $("compose").hidden;
  themeMeta.content = getComputedStyle(document.documentElement).getPropertyValue(paged ? "--bg" : "--feed-bg").trim();
}
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", paintStatusBar);
function showPageNow(name){
  $("me").hidden = name !== "me"; $("settings").hidden = name !== "settings"; $("search").hidden = name !== "search";
  document.querySelector(".app").classList.toggle("paged", name !== "feed");
  $("navHome").classList.toggle("on", name === "feed"); $("navSearch").classList.toggle("on", name === "search"); $("navMe").classList.toggle("on", name === "me" || name === "settings");
  if (name === "search"){ renderSearch(); $("search").scrollTop = 0; setTimeout(() => $("q").focus(), 60); }
  if (name === "me"){ frAt = 0; renderMe(); $("me").scrollTop = 0; }   // opening Me reads the friends list again
  if (name === "settings"){ renderSettings(); $("settings").scrollTop = 0; }
  paintStatusBar();
}
const onPage = () => !$("me").hidden || !$("settings").hidden || !$("search").hidden;
$("navSearch").onclick = () => showPage("search");
$("navHome").onclick = () => { if (!onPage()) $("feed").scrollTo({ top: 0, behavior: "smooth" }); showPage("feed"); };
$("navMe").onclick = () => showPage("me");
$("meGear").onclick = () => showPage("settings");
$("setBack").onclick = () => showPage("me");
$("navPlus").onclick = openCompose;
// Every 30 s the countdowns move on. When a new day starts while Verd is open it reloads for the new question,
// unless you're in the middle of writing something (then on the next tick, or when you come back to it).
function tick(){
  if (dayNum() !== today){ const a = document.activeElement; if ($("compose").hidden && $("sheet").hidden && $("acct").hidden && $("signup").hidden && $("ppl").hidden && !(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) location.reload(); return; }
  setFoot($("feed").querySelector('.slide[data-id="daily"] .sinfo'), dailyFoot());
  for (const e of document.querySelectorAll("[data-tick=drop]")) e.textContent = dropLine();
}
setInterval(tick, 30000);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") tick(); });
document.addEventListener("keydown", e => { if (e.key !== "Escape") return; if (!$("ppl").hidden) closePpl(); else if (!$("signup").hidden) closeSignup(); else if (!$("acct").hidden) closeAcct(); else if (!$("dayview").hidden) closeDay(); else if (!$("sheet").hidden) closeSheet(); else if (!$("compose").hidden) closeCompose(); else if (!$("settings").hidden) showPage("me"); });

(async function start(){
  const linkedDay = takeDayParam(); takePostParam();
  setupPlace(); renderTop(); renderFeed(); takeInvite();
  // Answered on the page painted from index.html, before this file arrived? It counts: same frame, no flash.
  const early = window.verdTap; window.verdTap = null;
  if (early && early.day === todayKey && (!early.q || early.q === question)) vote(early.i, $("feed").querySelectorAll('.slide[data-id="daily"] .ans')[early.i], true);
  if (store.get("tapAgain", false)){ store.set("tapAgain", null); setTimeout(() => toast("Today's question just loaded. Tap your answer again."), 400); }
  if (store.get("deleted", false)){ store.set("deleted", null); setTimeout(() => toast("Your account is deleted. Verd starts fresh on this phone."), 400); }
  renderChip(); track("question_viewed", { question: today + 1 });
  idle(() => { startErrors(CONFIG.sentryDsn, ENV.VITE_RELEASE || undefined, ENV.VITE_VERCEL_ENV || undefined); statsStart(); });
  ready = pickBackend(); backend = await ready;
  if (backend.question) checkToday().then(dayOk); else dayOk(true);
  if (linkedDay >= 0) openDay(linkedDay);
  // Back from signing in with Google? Finish that before anything asks the database who you are.
  const signedIn = backend.finishSignIn ? await backend.finishSignIn() : null;
  if (signedIn === "away") return;
  $("mode").textContent = backend.label;
  showCode(); renderNet();
  // Friends sent from an account this phone no longer has go again with the next one.
  if (backend.mode === "live" && !backend.hasAccount()) for (const c of liveFriends()) setAddedIn(c, "queued");
  if (friends().length && backend.setFriends) backend.setFriends();
  loadFriends(true); renderJoinInv();
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible"){ loadFriends(); loadFV(); } });
  // People's posts. The + button shows only where posting is open.
  const watchPosts = () => { ask.api = backend.ask; $("navPlus").hidden = !postingOpen();
    ask.api.watch((posts, mv, mr) => { ask.posts = posts; postsIn = true; ask.myVotes = { ...mv, ...ask.myVotes }; ask.myReports = { ...mr, ...ask.myReports }; checkFlips(); renderTop(); renderFeed(); if (sheetPost) renderSheet(); if (!$("search").hidden) renderSearch(); $("navPlus").hidden = !postingOpen(); openLinkedPost(); }); };
  if (backend.ask && !backend.ask.live) watchPosts();
  // On the live site, posts load only once Google sign-in is switched on. Until then the site is exactly the
  // daily question; after that, posting itself opens when Verd has a moderator (the database decides).
  // Google on before the posting part of setup.sql is installed (the setup done in another order): the first
  // load finds no get_posts, so sign-in stays hidden until the database can keep an account.
  if (backend.authSettings) (async () => {
    const s = await backend.authSettings(); signInReady = !!(s && s.external && s.external.google);
    if (signInReady){ watchPosts(); await backend.ask.refresh(); if (backend.ask.missing){ signInReady = false; $("navPlus").hidden = true; } }
    if (signInReady){ const a = await backend.account().catch(() => null); signedInReal = !!(a && a.real); if (signedInReal){ keepMe(a); renderTop(); friendsFirst(); } else if (a && typeof a.streak === "number"){ keepStreak(a.streak); renderChip(); } }
    renderNavFace(); renderEnd(); if (!$("me").hidden) renderMe(); else if (!$("settings").hidden) renderSettings();
    if (signedIn !== "ok") maybeNudge(900);
    if (signedIn !== "ok"){ inviteReady = true; joinInvite(); }
    if (signedIn === "ok"){
      const then = store.get("afterSignIn", "me"); store.set("afterSignIn", null);
      showCode(); if (!/^name/.test(then)) toast("Signed in.");
      if (then === "invite"){ inviteReady = true; await birthToAccount(); acceptInvite(); }
      else if (then === "name" || then === "name:me"){ if (then === "name:me") showPage("settings"); finishSignup(then === "name:me" ? "me" : "nudge"); }
      else if (signInReady){
        await ask.api.refresh();
        const ok = await gate(then);
        if (then === "me") showPage("settings"); else if (ok) resume(then);
      }
    } else if (signedIn === "failed") toast("Signing in didn't finish. Try again.");
  })();
  if (backend.suggest){
    $("suggest").hidden = !canSuggest();
    $("sform").onsubmit = async e => { e.preventDefault();
      const q = $("sq").value.trim(), a = $("sa").value.split(",").map(s => s.trim()).filter(Boolean);
      if (a.length < 2 || a.length > 4){ toast("Give 2 to 4 answers, separated by commas."); return; }
      $("ssend").disabled = true;
      try{ await backend.suggest(q, a); $("sform").reset(); toast("Sent. Watch for it."); }catch{ toast("Couldn't send it. Try again."); }
      $("ssend").disabled = false; };
  }
  backend.watch(todayKey, options.length, myPlace(), onToday);
  // Yesterday's verdict, once the database has said what yesterday's question was (live), so the count and the
  // question always match.
  if (today > 0) (backend.archive ? checkArchive() : Promise.resolve()).then(() => {
    const yKey = dayKey(today - 1), yo = qFor(today - 1)[1];
    backend.watch(yKey, yo.length, myPlace(), r => { if (!r) return; yres = r; noteShare(yKey, r); renderFeed(); });
  });
  // Answered today before the database was switched on? Send it now (the database keeps only one).
  if (backend.mode === "live") dayChecked.then(ok => { if (ok && myVotes[todayKey] && store.get("sent") !== todayKey && !voting)
    backend.vote(todayKey, myVotes[todayKey].choice, options.length, myPlace()).then(ok => { if (ok) store.set("sent", todayKey); }); });
  renderFeed(); checkBadges();
})();
