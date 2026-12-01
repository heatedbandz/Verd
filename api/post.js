// A post's share page, /p/<id> (vercel.json sends it here). Apps that show a link preview (Messages, WhatsApp,
// Discord, and Snapchat for the sticker it puts on a Snap) read its title and pictures: a plain "Vote on Verd" with
// Verd's icon, never the post's words or photos.
// Post ids are easy to guess and a friends-only post is for its writer's friends, so this page never asks the
// database anything. A person opening it goes straight on to Verd with the post in the address, and the app opens
// it if they're allowed to see it. An invite in the link (#i=...&f=..., only on your own posts) goes along.
import { createHash } from "node:crypto";

const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// The page is the same for every post and never changes, so it can be kept a long time.
const LONG = "public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400";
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
<meta property="og:type" content="website"><meta property="og:site_name" content="What's the Verd?">
<meta property="og:url" content="${esc(site + "p/" + id)}">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${esc(site + "icons/icon-512.png")}">
<meta name="twitter:card" content="summary">
<meta name="theme-color" content="#0b0b0b">
<link rel="icon" href="${esc(site + "icons/icon-192.png")}">
<script>${go}</script>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0b;color:#fff;font:600 18px/1.4 system-ui,sans-serif}a{color:#fff}</style>
</head><body><p><a href="${esc(app)}">Open Verd</a></p></body></html>
`;
  const hash = createHash("sha256").update(go).digest("base64");
  return new Response(html, { headers: {
    "content-type": "text/html; charset=utf-8",
    "cache-control": LONG,
    "content-security-policy": `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin"
  } });
}
