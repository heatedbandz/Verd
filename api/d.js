// Debates' public pages and their pictures (vercel.json sends these here):
//   /d/<id>            a debate's share page: link-preview tags (title, the split once people have voted, a picture),
//                      then straight on to the debate in the app (/debates/<id>). Not indexed.
//   /d/<id>/verdict    a closed debate's verdict, as a real page anyone and any search engine can read: the question,
//                      the final split, minds changed, the top arguments. Indexed.
//   /q/<day>/verdict   a past daily question's verdict, the same way, with the world's final split (only where enough
//                      people answered, like the app).
//   /api/d?img=<id>[&v=1]   the 1200 by 630 picture for a debate or its verdict.
// Only public things: get_debate_public and get_archive, with the publishable key. Nothing from Friends, ever: a
// debate is always World, and these functions read nothing else. Who wrote what shows only as an @name.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import satori from "satori";
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import { esc, tags } from "./_tags.js";
import { isDay } from "./_verd.js";

const require = createRequire(import.meta.url);
// Verd's own colors and sizes (tokens.css): the pages use them as they are, in the dark theme and, when the phone is
// set to light, the light one; the pictures take the dark theme's values.
const TOKENS_CSS = readFileSync(new URL("../tokens.css", import.meta.url), "utf8");
const LIGHT = (/:root\[data-theme="light"\]\{([^}]*)\}/.exec(TOKENS_CSS) || [])[1] || "";
const T = Object.fromEntries([...TOKENS_CSS.slice(0, TOKENS_CSS.indexOf(':root[data-theme="light"]')).matchAll(/--([\w-]+):([^;]+);/g)].map(m => [m[1], m[2].trim()]));
const font = w => readFileSync(new URL("./_fonts/inter-" + w + ".woff", import.meta.url));
let fonts, ready;
const load = () => { fonts ||= [{ name: "Inter", data: font(600), weight: 600, style: "normal" }, { name: "Inter", data: font(800), weight: 800, style: "normal" }];
  ready ||= initWasm(readFileSync(require.resolve("@resvg/resvg-wasm/index_bg.wasm"))); };
export const OPEN_CACHE = "public, max-age=60, s-maxage=300, stale-while-revalidate=600";
export const CLOSED_CACHE = "public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400";

async function call(name, args){
  const base = (process.env.VITE_SUPABASE_URL || "").replace(/\/+$/, ""), key = process.env.VITE_SUPABASE_KEY || "";
  if (!base || !key) return null;
  const r = await fetch(base + "/rest/v1/rpc/" + name, { method: "POST", signal: AbortSignal.timeout(5000),
    headers: { apikey: key, "Content-Type": "application/json" }, body: JSON.stringify(args) });
  if (!r.ok) throw new Error(name + " " + r.status);
  return r.json();
}
export const debate = id => /^[1-9]\d{0,17}$/.test(String(id)) ? call("get_debate_public", { did: Number(id) }) : Promise.resolve(null);

const plain = (status, text, cache = "public, max-age=60") => new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": cache } });
const pct = (a, b) => a + b ? Math.round(a * 100 / (a + b)) : 0;
const votes = n => n === 1 ? "1 vote" : n + " votes";
const minds = n => n === 1 ? "1 mind" : n + " minds";

// ---------- Pictures ----------
const h = (type, style, ...children) => ({ type, props: { style, children: children.length === 1 ? children[0] : children } });
export async function picture(d, verdict){
  load();
  const v = d.verdict || {}, k = d.counts || {};
  const a = verdict ? Number(v.a || 0) : Number(k.a || 0), b = verdict ? Number(v.b || 0) : Number(k.b || 0), pa = pct(a, b);
  const size = d.title.length > 90 ? 48 : d.title.length > 60 ? 58 : 68;
  const bar = d.kind === "fixit" ? null : h("div", { display: "flex", flexDirection: "column", marginTop: 24 },
    h("div", { display: "flex", height: 26, borderRadius: 13, overflow: "hidden", background: "rgba(255,255,255,0.14)" },
      h("div", { display: "flex", width: (a + b ? pa : 50) + "%", background: T["color-answer-a"] }), h("div", { display: "flex", flexGrow: 1, background: T["color-answer-b"] })),
    h("div", { display: "flex", justifyContent: "space-between", marginTop: 14, fontSize: 32, fontWeight: 800 },
      h("div", { display: "flex", color: T["color-answer-a"] }, (a + b ? pa + "% " : "") + d.side_a), h("div", { display: "flex", color: T["color-answer-b"] }, (a + b ? (100 - pa) + "% " : "") + d.side_b)));
  const fix = d.kind === "fixit", quote = verdict ? (fix ? v.best && v.best.body : v.top && v.top[0] && v.top[0].body) : null;
  const foot = verdict
    ? fix ? (v.best ? `Best fix · backed by ${v.best.votes}` : "No fix got backing before it closed.")
      : `${votes(Number(v.total || 0))} · ${minds(Number(v.minds || 0))} changed${v.rank ? " · #" + v.rank + " that day" : ""}`
    : fix ? "Propose a fix. The best one gets the crown." : (a + b ? votes(a + b) + " so far. " : "") + "Pick a side.";
  const el = h("div", { width: 1200, height: 630, boxSizing: "border-box", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: "60px 72px",
      backgroundImage: `linear-gradient(160deg, ${T["color-bg-2"]}, ${T["color-bg"]})`, color: T["color-ink"], fontFamily: "Inter" },
    h("div", { display: "flex", justifyContent: "space-between", fontSize: 30, fontWeight: 800 },
      h("div", { display: "flex", color: T["color-accent"] }, "Verd Debates"), h("div", { display: "flex", color: T["color-ink-muted"], fontWeight: 600 }, verdict ? "The verdict" : fix ? "Fix-it" : d.kind === "versus" ? "Versus" : "Debate")),
    h("div", { display: "flex", flexDirection: "column" }, h("div", { display: "flex", fontSize: size, fontWeight: 800, lineHeight: 1.08, letterSpacing: -1.5 }, d.title), ...(bar ? [bar] : [])),
    ...(quote ? [h("div", { display: "flex", fontSize: 28, fontWeight: 600, color: T["color-ink"] }, "“" + (quote.length > 110 ? quote.slice(0, 108) + "…" : quote) + "”")] : []),
    h("div", { display: "flex", fontSize: 26, fontWeight: 600, color: T["color-ink-muted"] }, foot));
  const svg = await satori(el, { width: 1200, height: 630, fonts });
  await ready;
  return new Resvg(svg, { fitTo: { mode: "width", value: 1200 } }).render().asPng();
}

// ---------- Pages ----------
const STYLE = TOKENS_CSS + `@media (prefers-color-scheme:light){:root:not([data-theme="dark"]){${LIGHT}}}
html{background:var(--color-bg)}body{margin:0;min-height:100vh;background:var(--gradient-page);color:var(--color-ink);font:var(--font-size-base)/1.5 var(--font-sans)}
main{max-width:720px;margin:0 auto;padding:var(--space-10) var(--gutter) var(--space-16)}
h1{font-size:var(--font-size-display-m);font-weight:var(--font-weight-heavy);line-height:1.1;letter-spacing:var(--tracking-tight);margin:var(--space-2) 0 var(--space-4)}
h2{font-size:var(--font-size-xl);margin:var(--space-8) 0 var(--space-3)}
.k{color:var(--color-ink-muted);font-weight:var(--font-weight-bold);font-size:var(--font-size-sm);text-transform:uppercase;letter-spacing:.04em}
.bar{display:flex;height:var(--space-3);border-radius:var(--radius-pill);overflow:hidden;background:var(--color-surface-2);margin:var(--space-3) 0}
.a{background:var(--color-answer-a)}.b{background:var(--color-answer-b)}.lab{display:flex;justify-content:space-between;gap:var(--space-3);font-weight:var(--font-weight-heavy)}
.la{color:var(--color-answer-a)}.lb{color:var(--color-answer-b)}
blockquote{margin:var(--space-3) 0;padding:var(--space-3) var(--space-4);border-left:3px solid var(--color-answer-a);background:var(--color-card);border-radius:var(--radius-md)}
blockquote.s1{border-color:var(--color-answer-b)}blockquote p{margin:0 0 var(--space-2)}
.by{color:var(--color-ink-muted);font-size:var(--font-size-md)}
.go{display:inline-flex;align-items:center;min-height:var(--tap);padding:0 var(--space-6);border-radius:var(--radius-pill);background:var(--color-accent);color:var(--color-on-accent);font-weight:var(--font-weight-heavy);text-decoration:none;margin-top:var(--space-6)}
footer{margin-top:var(--space-10);color:var(--color-ink-faint);font-size:var(--font-size-md);display:flex;flex-wrap:wrap;gap:var(--space-2) var(--space-4)}
footer a{color:var(--color-ink-muted);display:inline-flex;align-items:center;min-height:var(--tap)}`;
function respond(html, { cache, script }){
  const hash = script ? createHash("sha256").update(script).digest("base64") : null;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": cache,
    "content-security-policy": `default-src 'none'; img-src 'self'; ${hash ? `script-src 'sha256-${hash}'; ` : ""}style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin" } });
}
const shell = ({ head, body, script, index }) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${head}<meta name="robots" content="${index ? "index, follow" : "noindex"}"><meta name="theme-color" content="${T["color-bg"]}">
${script ? `<script>${script}</script>` : ""}<style>${STYLE}</style></head><body><main>${body}
<footer><a href="/">Verd</a><a href="/debates">Debates</a><a href="/debates/rules">Community Rules</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a></footer></main></body></html>
`;
function splitHtml(a, b, sa, sb){
  const p = pct(a, b);
  return `<div class="lab"><span class="la">${p}% ${esc(sa)}</span><span class="lb">${100 - p}% ${esc(sb)}</span></div>
<div class="bar" role="img" aria-label="${p}% ${esc(sa)}, ${100 - p}% ${esc(sb)}"><span class="a" style="width:${p}%"></span><span class="b" style="flex:1"></span></div>`;
}

export function sharePage(d, site){
  const k = d.counts || {}, n = Number(k.a || 0) + Number(k.b || 0), app = site + "debates/" + d.id;
  const desc = d.kind === "fixit" ? "A problem to solve on Verd. Propose a fix, back the best one." : `${d.side_a} or ${d.side_b}? ${n ? votes(n) + " so far. " : ""}Pick a side and make your case.`;
  const script = "location.replace(" + JSON.stringify(app) + ")";
  return respond(shell({ script, index: false,
    head: `<title>${esc(d.title)} · Verd Debates</title><meta name="description" content="${esc(desc)}">
${tags({ url: site + "d/" + d.id, title: d.title, desc, img: site + "api/d?img=" + d.id, alt: d.title })}`,
    body: `<p class="k">Verd Debates</p><h1>${esc(d.title)}</h1><p>${esc(desc)}</p><a class="go" href="${esc(app)}">Open the debate</a>` }),
    { cache: OPEN_CACHE, script });
}

export function verdictPage(d, site){
  const v = d.verdict || {}, url = site + "d/" + d.id + "/verdict", a = Number(v.a || 0), b = Number(v.b || 0), total = a + b;
  const line = d.kind === "fixit" ? (v.best ? "Best fix: " + v.best.body : "No fix got backing before it closed.")
    : total ? (v.winner === "tie" ? "Dead even" : `${v.winner === "0" ? d.side_a : d.side_b} wins, ${Math.max(Number(v.pa), Number(v.pb))}%`) + ` · ${votes(total)} · ${minds(Number(v.minds || 0))} changed` : "Nobody voted on this one.";
  const top = (v.top || []).map(x => `<blockquote class="s${x.side}"><p>${esc(x.body)}</p><p class="by">${esc(x.side ? d.side_b : d.side_a)} · ${x.by ? "@" + esc(x.by) : "Someone"} · ${x.votes === 1 ? "1 upvote" : x.votes + " upvotes"}${x.minds_changed ? ` · changed ${minds(x.minds_changed)}` : ""}</p></blockquote>`).join("");
  const best = d.kind === "fixit" && v.best ? `<blockquote><p>${esc(v.best.body)}</p><p class="by">${v.best.by ? "@" + esc(v.best.by) : "Someone"} · backed by ${v.best.votes}</p>${v.best.notes ? `<p>${esc(v.best.notes)}</p>` : ""}</blockquote>` : "";
  const data = { "@context": "https://schema.org", "@type": "DiscussionForumPosting", headline: d.title, url, text: line,
    interactionStatistic: { "@type": "InteractionCounter", interactionType: "https://schema.org/VoteAction", userInteractionCount: total } };
  return respond(shell({ index: true,
    head: `<title>The verdict: ${esc(d.title)} · Verd</title><meta name="description" content="${esc(line)}"><link rel="canonical" href="${esc(url)}">
${tags({ url, title: "The verdict: " + d.title, desc: line, img: site + "api/d?img=" + d.id + "&v=1", alt: "The verdict on " + d.title })}
<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`,
    body: `<p class="k">Verd Debates · The verdict${d.crowned_on ? " · Debate of the Day" : ""}</p><h1>${esc(d.title)}</h1>
${d.kind !== "fixit" && total ? splitHtml(a, b, d.side_a, d.side_b) : ""}<p><strong>${esc(line)}</strong></p>
${v.mvp ? `<p>MVP: ${v.mvp.by ? "@" + esc(v.mvp.by) : "Someone"}, who changed ${minds(v.mvp.minds)}.</p>` : ""}
${top ? "<h2>Top arguments</h2>" + top : ""}${best}<a class="go" href="${esc(site + "debates")}">See the open debates</a>` }),
    { cache: CLOSED_CACHE });
}

export function dayVerdictPage(day, q, site){
  const url = site + "q/" + day + "/verdict", w = q.world || {}, counts = Array.isArray(w.counts) ? w.counts : null, n = Number(w.n || 0);
  const rows = counts ? q.answers.map((ans, i) => `<p><strong>${pct(counts[i], n - counts[i])}%</strong> ${esc(ans)}</p>`).join("") : "";
  const line = counts ? `${n} people answered.` : n ? `${n} ${n === 1 ? "person" : "people"} answered. Too few to show the split, so it stays private.` : "Nobody answered this one.";
  return respond(shell({ index: true,
    head: `<title>${esc(q.text)} · Verd, ${esc(day)}</title><meta name="description" content="${esc(line)}"><link rel="canonical" href="${esc(url)}">
${tags({ url, title: q.text, desc: line, img: site + "api/og?d=" + day, alt: q.text })}`,
    body: `<p class="k">Verd · The question for ${esc(day)}</p><h1>${esc(q.text)}</h1>${rows}<p>${esc(line)}</p><a class="go" href="${esc(site)}">Answer today's question</a>` }),
    { cache: CLOSED_CACHE });
}

export async function GET(request){
  const url = new URL(request.url), site = url.origin + "/", p = url.searchParams;
  try{
    if (p.has("img")){
      const d = await debate(p.get("img"));
      if (!d) return plain(404, "Not found");
      const png = await picture(d, p.get("v") === "1" && d.status === "closed");
      return new Response(png, { headers: { "content-type": "image/png", "cache-control": d.status === "closed" ? CLOSED_CACHE : OPEN_CACHE } });
    }
    if (p.has("q")){
      const day = p.get("q");
      if (!isDay(day)) return plain(404, "Not found");
      const before = new Date(Date.parse(day + "T00:00:00Z") + 864e5).toISOString().slice(0, 10);
      const list = await call("get_archive", { before, lim: 1 });
      const q = Array.isArray(list) && list.find(x => x.day === day);
      if (!q) return plain(404, "That day's verdict isn't in yet.");
      return dayVerdictPage(day, q, site);
    }
    const d = await debate(p.get("id"));
    if (!d) return plain(404, "This debate isn't here. It may have been removed.");
    if (p.get("v") === "1" && d.status === "closed") return verdictPage(d, site);
    return sharePage(d, site);
  }catch{
    return plain(503, "Verd couldn't be reached. Try again in a moment.", "no-store");
  }
}
