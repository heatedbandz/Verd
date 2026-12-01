// Draws og/verd.png, the picture chat apps show for Verd's own address and for invite links (index.html names it).
// An invite's #f=CODE&n=Name never reaches a server, so an invite can't have a picture of its own: this one asks
// anyone to come answer today's question. The same drawing code as the share pages' pictures (api/og.js).
//
//   node tools/make-og.mjs           writes og/verd.png
//   node tools/make-og.mjs --check   exits 1 if og/verd.png isn't what api/og.js draws now (the tests run this too)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { drawPlain } from '../api/og.js';

// WhatsApp leaves out pictures much over 300 KB.
export const MOST = 300 * 1024;
export const drawSiteCard = () => drawPlain('site');

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const png = Buffer.from(await drawSiteCard()), path = new URL('../og/verd.png', import.meta.url);
  if (png.length > MOST) { console.error(`og/verd.png would be ${png.length} bytes, over ${MOST}`); process.exit(1); }
  if (process.argv.includes('--check')) {
    let same = false;
    try { same = readFileSync(path).equals(png); } catch {}
    console.log(same ? 'og/verd.png matches api/og.js' : 'og/verd.png is out of date: run node tools/make-og.mjs');
    process.exit(same ? 0 : 1);
  }
  mkdirSync(new URL('../og/', import.meta.url), { recursive: true });
  writeFileSync(path, png);
  console.log(`wrote og/verd.png, ${png.length} bytes`);
}
