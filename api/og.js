// The preview pictures chat apps show for Verd's links, 1200 by 630:
//   /api/og?d=<day>   a day's share page: the daily question's navy, its number, the question and its answers.
//                     Never the results: those wait until you've answered.
//   /api/og?p=<id>    a post's share page (/p/<id>): see "A post's picture" below.
// og/verd.png, the picture for Verd's own address and invite links, is drawn here too (tools/make-og.mjs).
// Drawn with satori (layout to SVG) and resvg (SVG to PNG), both running here with no browser.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { inflateSync } from "node:zlib";
import satori from "satori";
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import { question, postPreview, isDay, QUESTION_COLORS, POST_COLORS, LONG, SHORT, POST_CACHE } from "./_verd.js";

const require = createRequire(import.meta.url);
const font = w => readFileSync(new URL("./_fonts/inter-" + w + ".woff", import.meta.url));
const FONTS = [{ name: "Inter", data: font(600), weight: 600, style: "normal" }, { name: "Inter", data: font(800), weight: 800, style: "normal" }];
const ready = initWasm(readFileSync(require.resolve("@resvg/resvg-wasm/index_bg.wasm")));
const h = (type, style, ...children) => ({ type, props: { style, children: children.length === 1 ? children[0] : children } });

const missing = () => new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": SHORT } });

// What every picture shares: the colour, "What's the Verd?" with a label across from it, then whatever it shows,
// spread down to the bottom. The question as big as its length allows, and the answers as pills.
const frame = ([c0, c1], label, ...body) => h("div", { width: 1200, height: 630, boxSizing: "border-box", overflow: "hidden", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: "60px 72px",
    backgroundImage: `linear-gradient(160deg, ${c0}, ${c1})`, color: "#ffffff", fontFamily: "Inter" },
  h("div", { display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 30, fontWeight: 800 },
    h("div", { display: "flex" }, "What's the Verd?"),
    h("div", { display: "flex", opacity: 0.8, fontWeight: 600 }, label)),
  ...body);
const sizeFor = long => long > 125 ? 44 : long > 110 ? 50 : long > 80 ? 58 : long > 50 ? 66 : 76;
const pill = t => h("div", { display: "flex", alignItems: "center", height: 76, padding: "0 34px", borderRadius: 38, background: "rgba(255,255,255,0.16)",
  border: "2px solid rgba(255,255,255,0.22)", fontSize: 32, fontWeight: 600, color: "#ffffff", marginRight: 16, marginBottom: 16 }, t);
const line = t => h("div", { display: "flex", fontSize: 28, fontWeight: 600, opacity: 0.85, marginTop: 4 }, t);
async function png(el){
  const svg = await satori(el, { width: 1200, height: 630, fonts: FONTS });
  await ready;
  return new Resvg(svg, { fitTo: { mode: "width", value: 1200 } }).render().asPng();
}

// The picture for one question, as PNG bytes. Exported for the tests.
export async function draw(q){
  return png(frame(QUESTION_COLORS, "No. " + (q.n + 1),
    h("div", { display: "flex", fontSize: sizeFor(q.text.length), fontWeight: 800, lineHeight: 1.12, letterSpacing: "-0.02em", maxWidth: 1040 }, q.text),
    h("div", { display: "flex", flexDirection: "column" },
      h("div", { display: "flex", flexWrap: "wrap" }, ...q.answers.map(pill)),
      line("Answer first. Then see how the world voted."))));
}

// ---------- A post's picture: /api/og?p=<id> ----------
// What a post's link shows in a chat app (api/post.js points its page here). Only a post anyone in the world can
// see gets its own words: the database's get_post_preview gives a World post's question, its two answers and its
// colour, and nothing else (never who wrote it, its votes, photos or place), and null for every other post: friends',
// a place's, one waiting for review, turned down, taken down or not there. Those, and every time the database can't
// be reached, get the same plain card. The words never come from the address, so nobody can make a Verd picture
// that says whatever they like. Never an error and never a broken picture: a chat app shows what it gets.

// Verd's icon (the V and the green dot, as on the home screen and the tab), drawn as a picture of its own.
const ICON = "data:image/svg+xml;base64," + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="#111210"/>'
  + '<path d="M8 10l6.2 13h1.6L22 10" fill="none" stroke="#fbfbf9" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/><circle cx="25" cy="22" r="2.4" fill="#2bd98a"/></svg>').toString("base64");
const icon = size => ({ type: "img", props: { src: ICON, width: size, height: size, style: { borderRadius: Math.round(size * 9 / 32), boxShadow: "0 10px 40px rgba(0,0,0,0.3)" } } });

// The characters the bundled Inter can draw, read from its own character map (the same in both weights). Anything
// else would come out as a box.
function drawable(woff){
  const cps = new Set();
  for (let i = 0; i < woff.readUInt16BE(12); i++){
    const o = 44 + i * 20;
    if (woff.toString("latin1", o, o + 4) !== "cmap") continue;
    const at = woff.readUInt32BE(o + 4), size = woff.readUInt32BE(o + 8), raw = woff.subarray(at, at + size);
    const t = size < woff.readUInt32BE(o + 12) ? inflateSync(raw) : raw;
    for (let s = 0; s < t.readUInt16BE(2); s++){
      const off = t.readUInt32BE(8 + s * 8);
      if (t.readUInt16BE(off) !== 4) continue;   // format 4, the usual map for these characters
      const segs = t.readUInt16BE(off + 6) / 2, ends = off + 14, starts = ends + segs * 2 + 2, deltas = starts + segs * 2, ranges = deltas + segs * 2;
      for (let k = 0; k < segs; k++){
        const end = t.readUInt16BE(ends + k * 2), start = t.readUInt16BE(starts + k * 2), delta = t.readInt16BE(deltas + k * 2), ro = t.readUInt16BE(ranges + k * 2);
        for (let c = start; c <= end && c < 0xffff; c++){
          const g = ro ? t.readUInt16BE(ranges + k * 2 + ro + (c - start) * 2) : c;
          if (g && (g + delta) & 0xffff) cps.add(c);
        }
      }
    }
  }
  return cps;
}
const DRAWS = (([a, b]) => new Set([...a].filter(c => b.has(c))))(FONTS.map(f => drawable(f.data)));
// Emoji have no pictures in Inter, so they're left out, with the joiners, skin tones and variation selectors that
// build them. Anything else Inter can't draw (another alphabet) means the plain card, never boxes.
const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u{FE0E}\u{FE0F}\u{200D}\u{20E3}\u{E0020}-\u{E007F}]/gu;
export function drawableText(s){
  let t = String(s ?? "").normalize("NFC");
  const bare = t.replace(EMOJI, c => DRAWS.has(c.codePointAt(0)) ? c : "");
  if (bare !== t) t = bare.replace(/[^\S\n]+([?!.,:;])/g, "$1");   // "pizza 🍕?" reads "pizza?"
  t = t.replace(/\s+/g, " ").trim();
  return t && [...t].every(c => DRAWS.has(c.codePointAt(0))) ? t : null;
}
// Past about 140 characters the question ends at a word with "…", so it stays big enough to read.
const clip = (t, most = 140) => {
  if (t.length <= most) return t;
  const cut = t.slice(0, most), at = cut.lastIndexOf(" ");
  return (at > most * 0.7 ? cut.slice(0, at) : cut).replace(/[\s.,;:!?…-]+$/, "") + "…";
};

// A World post's picture, like the day's: its own colour, its question and its two answers (Yes and No when it
// has none of its own). Null when its words can't be drawn, so it gets the plain card instead.
export async function drawPost(post){
  const text = drawableText(post.text), own = post.a && post.b;
  const answers = (own ? [post.a, post.b] : ["Yes", "No"]).map(drawableText);
  if (!text || answers.some(a => !a)) return null;
  const q = clip(text), colors = POST_COLORS[((post.color % POST_COLORS.length) + POST_COLORS.length) % POST_COLORS.length] || POST_COLORS[0];
  return png(frame(colors, "World",
    h("div", { display: "flex", fontSize: sizeFor(q.length), fontWeight: 800, lineHeight: 1.12, letterSpacing: "-0.02em", maxWidth: 1040, wordBreak: "break-word" }, q),
    h("div", { display: "flex", flexDirection: "column" },
      h("div", { display: "flex", flexWrap: "wrap" }, ...answers.map(pill)),
      line("Vote first, then see how everyone split."))));
}

// The plain cards: Verd's navy, its icon and an invitation, with nothing from any post or day on them.
//   post  every post that isn't a World post that's up (and any post while the database can't be reached)
//   site  og/verd.png: Verd's own address and invite links (whose #part never reaches a server)
const PLAIN = {
  post: ["Someone wants your verdict", "Vote first, then see how everyone split."],
  site: ["Come answer today's question with me", "One question a day for everyone on Earth. Answer in 10 seconds, then see the world's verdict."]
};
export function drawPlain(kind){
  const [big, small] = PLAIN[kind];
  return png(frame(QUESTION_COLORS, "One question a day",
    h("div", { display: "flex", alignItems: "center", justifyContent: "space-between" },
      h("div", { display: "flex", fontSize: 76, fontWeight: 800, lineHeight: 1.08, letterSpacing: "-0.02em", maxWidth: 780 }, big),
      icon(200)),
    h("div", { display: "flex", maxWidth: 900 }, line(small))));
}
let plainPost = null;
const plainCard = () => plainPost ??= drawPlain("post").catch(e => { plainPost = null; throw e; });

async function postPicture(id){
  let post = null, sure = true, pic = null;
  try{ post = await postPreview(id); }catch{ sure = false; }   // can't tell: the plain card, kept only briefly
  if (post){ try{ pic = await drawPost(post); }catch{} }
  return new Response(pic || await plainCard(), { headers: { "content-type": "image/png", "cache-control": sure ? POST_CACHE : SHORT, "x-content-type-options": "nosniff" } });
}

export async function GET(request){
  const params = new URL(request.url).searchParams;
  if (params.has("p")) return postPicture(params.get("p") || "");
  const day = params.get("d") || "";
  if (!isDay(day)) return missing();
  let q;
  try{ q = await question(day); }catch{ return new Response("Try again soon", { status: 503, headers: { "cache-control": "no-store" } }); }
  if (!q || q === "future") return missing();
  return new Response(await draw(q), { headers: { "content-type": "image/png", "cache-control": LONG, "x-content-type-options": "nosniff" } });
}
