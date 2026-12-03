// Verd's build. The page, app.js and core.js stay plain files that run as they are (the tests serve them that way);
// the build bundles the code into files named by their content, loads the extras (live counts, error reports) only
// when they're needed, and copies what the page links to by plain name. Settings come from .env files and the
// host's environment variables (see .env.example). With no database settings Verd runs on the phone alone.
import { defineConfig, loadEnv } from "vite";
import { cpSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dayAt, dayDate, questionFor } from "./core.js";

// A preview, a branch or a copy on someone's computer never talks to the live database: only Vercel's production
// build of main may name it. Previews use the separate test project. And the page only ever gets the publishable
// key: a secret key (sb_secret_..., or an old-style service_role key) would get past every row-level rule.
const LIVE_HOST = new URL(JSON.parse(readFileSync(new URL("./live-project.json", import.meta.url), "utf8")).url).host;
const keyRole = k => { try{ return JSON.parse(Buffer.from(k.split(".")[1], "base64url").toString()).role || ""; }catch{ return ""; } };
export function guard(env, target = process.env.VERCEL_ENV || "local"){   // production, preview or development on Vercel
  let host = "";
  try{ host = env.VITE_SUPABASE_URL ? new URL(env.VITE_SUPABASE_URL).host : ""; }catch{ throw new Error("VITE_SUPABASE_URL isn't a web address."); }
  if (host === LIVE_HOST && target !== "production")
    throw new Error("This " + target + " build names the live database. Previews and copies use the test project (see .env.example).");
  const key = String(env.VITE_SUPABASE_KEY || "").trim();
  if (/^sb_secret_/.test(key) || keyRole(key) === "service_role")
    throw new Error("VITE_SUPABASE_KEY is a secret key. The page only ever gets the publishable key (sb_publishable_...) from Project Settings > API Keys.");
}

// The settings the page may get, by their whole names. Vercel also hands every build VITE_VERCEL_ values about
// itself (the branch's address, the commit message, the GitHub account that pushed it), and app.js reads its
// settings as one object, so any name let through here ends up in the page for anyone to read.
export const ENV_NAMES = ["VITE_SUPABASE_URL", "VITE_SUPABASE_KEY", "VITE_SITE_URL", "VITE_SENTRY_DSN", "VITE_GA_ID", "VITE_TURNSTILE_SITE_KEY", "VITE_FEATURE_DEBATES", "VITE_FEATURE_FRIENDS"];

// Linked by their plain names, so they're copied as they are. moved.html is where Verd's old address sends people
// on their way in (it has its own rules for what it may load, in the page). og/ holds the picture chat apps show
// for Verd's address and invite links (tools/make-og.mjs).
const COPY = ["fonts", "manifest.webmanifest", "manifest-white.webmanifest", "manifest-black.webmanifest", "icons", "splash", "sw.js", "moved.html", "moved.js", "og", "privacy.html", "terms.html", "legal.css"];

// index.html's link-preview tags need whole addresses, so they name the live site. A build that knows its own public
// address puts that in their place: the one share links use (VITE_SITE_URL), or for the production build Vercel's
// name for the live site (VERCEL_PROJECT_PRODUCTION_URL, the shortest of its own addresses, so a new domain is
// picked up by itself). Previews keep the live site's: their own address names the GitHub account and branch.
export const LIVE_SITE = "https://verd-nine.vercel.app/";
export function siteOf(env, e = process.env){
  const own = env.VITE_SITE_URL || (e.VERCEL_ENV === "production" && e.VERCEL_PROJECT_PRODUCTION_URL ? "https://" + e.VERCEL_PROJECT_PRODUCTION_URL : "");
  return own ? own.replace(/\/*$/, "/") : LIVE_SITE;
}

// The page's rules for what it may load. The inline script that paints today's question is allowed by its hash,
// so no other inline script can run. Pictures are data: and blob: URLs made on the phone.
function policy(html, env){
  const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map(m => "'sha256-" + createHash("sha256").update(m[1]).digest("base64") + "'");
  const sb = env.VITE_SUPABASE_URL ? new URL(env.VITE_SUPABASE_URL) : null;   // https (ws for a local stand-in)
  const supabase = sb ? [sb.origin, (sb.protocol === "https:" ? "wss://" : "ws://") + sb.host] : [];
  const ga = env.VITE_GA_ID ? ["https://www.googletagmanager.com"] : [];
  const gaConnect = env.VITE_GA_ID ? ["https://*.google-analytics.com", "https://*.analytics.google.com", "https://www.googletagmanager.com"] : [];
  const sentry = env.VITE_SENTRY_DSN ? ["https://" + new URL(env.VITE_SENTRY_DSN).host] : [];
  const turnstile = env.VITE_TURNSTILE_SITE_KEY ? ["https://challenges.cloudflare.com"] : [];
  return [
    "default-src 'self'",
    ["script-src 'self'", ...hashes, ...ga, ...turnstile].join(" "),
    "style-src 'self' 'unsafe-inline'",
    ["connect-src 'self'", ...supabase, ...gaConnect, ...sentry].join(" "),
    ["img-src 'self' data: blob:", ...(env.VITE_GA_ID ? ["https://*.google-analytics.com"] : [])].join(" "),
    ["frame-src", ...(turnstile.length ? turnstile : ["'none'"])].join(" "),
    "font-src 'self'", "manifest-src 'self'", "worker-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'"
  ].join("; ");
}

// The manifest, icons and launch screens keep their plain names: the manifest's own links are relative to it, and
// phones keep a home-screen icon by its address. The unbuilt page preloads app.js's own modules by name (so the
// service worker keeps them for offline use); the build has them inside the app's own file.
function verdNames(){
  return {
    name: "verd-names",
    apply: "build",
    transformIndexHtml: {
      order: "pre",
      handler: html => html.replace(/<link rel="modulepreload" href="[\w-]+\.js">\n?/g, "")
        .replace(/<link rel="(manifest|apple-touch-icon|apple-touch-startup-image)"/g, '<link vite-ignore rel="$1"')
    }
  };
}
// The first paint: tokens.css and app.css go into the page itself (no stylesheet request before the question shows),
// and the question for the day of the build is written into the h1 and the answers, so the page has its question
// with no script at all (search engines, slow phones). index.html's first script checks the day: a page built
// yesterday still shows today's question. The database's address gets a preconnect.
export function firstPaint(html, env, now = Date.now()){
  const css = f => readFileSync(new URL("./" + f, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s*\n\s*/g, "\n").trim();
  html = html.replace(/<link rel="stylesheet" href="\/([\w-]+\.css)" data-inline>\n?/g, (_, f) => "<style>" + css(f) + "</style>\n");
  const sb = env.VITE_SUPABASE_URL ? new URL(env.VITE_SUPABASE_URL).origin : "";
  html = html.replace("<!-- verd:preconnect -->", sb ? '<link rel="preconnect" href="' + sb + '" crossorigin>' : "");
  const data = JSON.parse(/<script type="application\/json" id="verd-data">([\s\S]*?)<\/script>/.exec(html)[1]);
  const rows = Object.fromEntries(data.questions.map((q, i) => [i, q]));
  const n = dayAt(now, data.start), q = questionFor(n, rows), day = dayDate(n, data.start);
  if (!q) return html;
  const esc = t => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  html = html.replace(/<h1 class="q" id="qText">[^<]*<\/h1>/, '<h1 class="q' + (q[0].length > 90 ? " q-long" : q[0].length > 55 ? " q-mid" : "") + '" id="qText" data-day="' + day + '">' + esc(q[0]) + "</h1>")
    .replace(/<p class="kicker" id="qNo">[^<]*<\/p>/, '<p class="kicker" id="qNo">Today\'s question · No. ' + (n + 1) + "</p>")
    .replace(/(<div class="answers" id="answers"[^>]*>)[\s\S]*?(<\/div>\n\s*<div id="predictSlot")/, (_, a, b) => a.replace('class="answers"', 'class="answers' + (q[1].length > 2 ? " answers-many" : "") + '"') +
      q[1].map((x, i) => '<button class="ans ans-' + "abcd"[i] + '" type="button" data-i="' + i + '" aria-label="' + esc(x + ". " + q[0]) + '"><span class="ans-fill"></span><span class="ans-label">' + esc(x) + '</span><span class="ans-val"></span></button>').join("") + b);
  return html;
}
function verdFirstPaint(env){
  return { name: "verd-first-paint", apply: "build", transformIndexHtml: { order: "pre", handler: html => firstPaint(html, env) } };
}
// A page opened straight at its own address (/me, /archive...): the page's first script preloads that page's code,
// and whatever it needs beyond the app's own file, from this list, so it doesn't wait for the app's file to run
// first. Keyed by the address's first part, which is the route module's name.
export function routeChunks(bundle){
  const chunks = Object.values(bundle || {}).filter(c => c.type === "chunk"), entry = chunks.find(c => c.isEntry);
  if (!entry) return {};
  const have = new Set([entry.fileName, ...entry.imports]), out = {};
  for (const c of chunks){
    const m = c.isDynamicEntry && /\/routes\/([a-z]+)\.js$/.exec(c.facadeModuleId || "");
    if (!m || m[1] === "index") continue;
    const files = [], walk = f => { if (have.has(f) || files.includes(f)) return; files.push(f); ((bundle[f] && bundle[f].imports) || []).forEach(walk); };
    walk(c.fileName);
    out[m[1]] = files.map(f => "/" + f);
  }
  return out;
}
function verdSite(env){
  return {
    name: "verd-site",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler: (html, ctx) => html.replace(/<link\s+(?:vite-ignore(?:="")?\s+)?rel=/g, "<link rel=")
        .replace('<script type="application/json" id="verd-data">', () => '<script type="application/json" id="verd-routes">' + JSON.stringify(routeChunks(ctx && ctx.bundle)) + '</script>\n<script type="application/json" id="verd-data">')
        .replace("<head>\n", '<head>\n<meta http-equiv="Content-Security-Policy" content="' + policy(html, env) + '">\n')
        .replaceAll('content="' + LIVE_SITE, 'content="' + siteOf(env))
    },
    writeBundle(opts){
      for (const p of COPY) cpSync(p, opts.dir + "/" + p, { recursive: true });
    }
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), ENV_NAMES);   // .env files, with the host's own variables first
  if (mode !== "development") guard(env);
  return {
    base: "/",
    envPrefix: ENV_NAMES,   // Vite matches each as a beginning, so whole names are the narrowest it takes
    // Error reports name the version they came from: the commit Vercel built.
    // On Vercel, days have share pages with preview pictures (api/share.js, api/og.js).
    define: { "import.meta.env.VITE_RELEASE": JSON.stringify((process.env.VERCEL_GIT_COMMIT_SHA || "").slice(0, 12)),
      "import.meta.env.VITE_VERCEL_ENV": JSON.stringify(process.env.VERCEL_ENV || "local"),
      "import.meta.env.VITE_SHARE_PAGES": JSON.stringify(process.env.VERCEL === "1" ? "1" : "") },
    publicDir: false,
    build: { outDir: "dist", target: "es2022", modulePreload: { polyfill: false }, sourcemap: true, assetsInlineLimit: 0 },
    plugins: [verdFirstPaint(env), verdNames(), verdSite(env)]
  };
});

