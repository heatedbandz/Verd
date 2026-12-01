// A post's share page, /p/<id> (vercel.json sends it here). Apps that show a link preview (Messages, WhatsApp,
// Discord) read its title and picture: a plain "Vote on Verd", never the post's words or photos in the page itself.
// Post ids are easy to guess and a friends-only post is for its writer's friends, so this page never asks the
// database anything. Its picture is /api/og?p=<id> (api/og.js): a World post's question and answers, and the same
// plain card for every other post. A person opening it goes straight on to Verd with the post in the address, and
// the app opens it if they're allowed to see it. An invite in the link (#i=...&f=..., only on your own posts) goes along.
import { createHash } from "node:crypto";
import { esc, tags, POST_CACHE } from "./_tags.js";

const missing = () => new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=60, s-maxage=300" } });

export async function GET(request){
  const url = new URL(request.url), id = url.searchParams.get("id") || "";
  if (!/^[1-9]\d{0,17}$/.test(id)) return missing();
  const site = url.origin + "/", app = site + "?p=" + id;
  const title = "Vote on Verd", desc = "Someone wants your verdict. Vote first, then see how everyone split.";
  // The address bar's #part (an invite) never reaches a server, so the page passes it on itself.
  const go = "location.replace(" + JSON.stringify(app) + "+location.hash)";
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<meta name="robots" content="noindex">
${tags({ url: site + "p/" + id, title, desc, img: site + "api/og?p=" + id, alt: "Someone wants your verdict on Verd" })}
<meta name="theme-color" content="#0b0b0b">
<script>${go}</script>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0b;color:#fff;font:600 18px/1.4 system-ui,sans-serif}a{color:#fff}</style>
</head><body><p><a href="${esc(app)}">Open Verd</a></p></body></html>
`;
  const hash = createHash("sha256").update(go).digest("base64");
  return new Response(html, { headers: {
    "content-type": "text/html; charset=utf-8",
    "cache-control": POST_CACHE,
    "content-security-policy": `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin"
  } });
}
