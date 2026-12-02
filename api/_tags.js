// The link-preview tags on Verd's share pages (api/share.js, api/post.js), as one complete set: what Messages,
// WhatsApp, Instagram, Messenger, X, Discord, Slack and Facebook read to show a link as one large picture with a
// title. Every address in them is whole (https, on the address the page was asked for, so no redirect), and the
// picture is 1200 by 630, the size they all show large. index.html carries the same set for Verd's own address.
export const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// A post's page and picture are kept an hour at most, so a post that's taken down or hidden stops showing its words
// soon. (Days keep theirs a week: a question never changes. api/_verd.js)
export const POST_CACHE = "public, max-age=600, s-maxage=3600";

export const SITE_NAME = "Verd";   // one name everywhere; "What's the Verd?" is only ever a line in a description
// og/verd.png (tools/make-og.mjs draws it): Verd's own address and invite links, and a day's page when the database
// can't be reached.
export const SITE_IMAGE = "og/verd.png";
export const SITE_ALT = "Verd. Come answer today's question with me.";

export function tags({ url, title, desc, img, alt }){
  return `<meta property="og:type" content="website"><meta property="og:site_name" content="${esc(SITE_NAME)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${esc(img)}"><meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(alt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}"><meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="${esc(img)}"><meta name="twitter:image:alt" content="${esc(alt)}">`;
}
