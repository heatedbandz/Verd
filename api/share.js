// A day's share page, /q/<day> (vercel.json sends it here). Apps that show a link preview (Messages, WhatsApp,
// Discord, X) read its title and picture: the question and its answers, never the results, so nobody's preview
// spoils the vote. A person opening it goes straight on to Verd with the day in the address: the app shows today's
// question on its own day and that day's results after, so a page kept in caches for a week is never out of date.
// An invite in the link (#f=...) goes along. Days that aren't out yet don't exist.
import { createHash } from "node:crypto";
import { question, isDay, esc, LONG, SHORT } from "./_verd.js";
import { tags, SITE_IMAGE, SITE_ALT } from "./_tags.js";

const missing = () => new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": SHORT } });

export async function GET(request){
  const url = new URL(request.url), day = url.searchParams.get("d") || "";
  if (!isDay(day)) return missing();
  let q = null, reached = true;
  try{ q = await question(day); }catch{ reached = false; }
  if (q === "future" || (reached && !q)) return missing();
  const site = url.origin + "/", app = site + "?d=" + day;
  const title = q ? q.text : "What's the Verd?";
  const desc = q ? "Verd No. " + (q.n + 1) + ": " + q.answers.join(", ") + ". Answer first, then see how the world voted."
    : "One question a day for everyone on Earth. Answer in 10 seconds, then see the world's verdict.";
  // Without the question (the database out of reach), Verd's own picture, for the few minutes this page is kept.
  const img = q ? site + "api/og?d=" + day : site + SITE_IMAGE, alt = q ? "Verd No. " + (q.n + 1) + ": " + q.text : SITE_ALT;
  // The address bar's #part (an invite) never reaches a server, so the page passes it on itself.
  const go = "location.replace(" + JSON.stringify(app) + "+location.hash)";
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(site + "q/" + day)}">
${tags({ url: site + "q/" + day, title, desc, img, alt })}
<meta name="theme-color" content="#0b0b0b">
<script>${go}</script>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0b;color:#fff;font:600 18px/1.4 system-ui,sans-serif}a{color:#fff}</style>
</head><body><p><a href="${esc(app)}">Open Verd</a></p></body></html>
`;
  const hash = createHash("sha256").update(go).digest("base64");
  return new Response(html, { headers: {
    "content-type": "text/html; charset=utf-8",
    "cache-control": reached ? LONG : SHORT,
    "content-security-policy": `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin"
  } });
}
