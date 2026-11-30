// The preview picture for a day's share page: /api/og?d=<day>. 1200 by 630, the day's colours, its number,
// the question and its answers. Never the results: those wait until you've answered.
import { readFileSync } from "node:fs";
import { ImageResponse } from "@vercel/og";
import { question, isDay, colorOf, LONG, SHORT } from "./_verd.js";

const font = w => readFileSync(new URL("./_fonts/inter-" + w + ".woff", import.meta.url));
const FONTS = [{ name: "Inter", data: font(600), weight: 600, style: "normal" }, { name: "Inter", data: font(800), weight: 800, style: "normal" }];
const h = (type, style, ...children) => ({ type, props: { style, children: children.length === 1 ? children[0] : children } });

const missing = () => new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": SHORT } });

export async function GET(request){
  const day = new URL(request.url).searchParams.get("d") || "";
  if (!isDay(day)) return missing();
  let q;
  try{ q = await question(day); }catch{ return new Response("Try again soon", { status: 503, headers: { "cache-control": "no-store" } }); }
  if (!q || q === "future") return missing();
  const [c0, c1] = colorOf(q.n), long = q.text.length;
  const size = long > 110 ? 50 : long > 80 ? 58 : long > 50 ? 66 : 76;
  const pill = t => h("div", { display: "flex", alignItems: "center", height: 76, padding: "0 34px", borderRadius: 38, background: "rgba(255,255,255,0.16)",
    border: "2px solid rgba(255,255,255,0.22)", fontSize: 32, fontWeight: 600, color: "#ffffff", marginRight: 16, marginBottom: 16 }, t);
  const el = h("div", { width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: "60px 72px",
      backgroundImage: `linear-gradient(160deg, ${c0}, ${c1})`, color: "#ffffff", fontFamily: "Inter" },
    h("div", { display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 30, fontWeight: 800 },
      h("div", { display: "flex" }, "What's the Verd?"),
      h("div", { display: "flex", opacity: 0.8, fontWeight: 600 }, "No. " + (q.n + 1))),
    h("div", { display: "flex", fontSize: size, fontWeight: 800, lineHeight: 1.12, letterSpacing: "-0.02em", maxWidth: 1040 }, q.text),
    h("div", { display: "flex", flexDirection: "column" },
      h("div", { display: "flex", flexWrap: "wrap" }, ...q.answers.map(pill)),
      h("div", { display: "flex", fontSize: 28, fontWeight: 600, opacity: 0.85, marginTop: 4 }, "Answer first. Then see how the world voted.")));
  return new ImageResponse(el, { width: 1200, height: 630, fonts: FONTS, headers: { "cache-control": LONG } });
}
