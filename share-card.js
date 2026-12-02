// Share cards (Thread 3): Verdict on me, the Weekly Friends Recap, your opinion type and your weekly recap, drawn on a
// canvas as a 1080 x 1350 picture and handed to the phone's share sheet (or saved where there's none).
//
// Names are hidden by default: a card says "4 friends" and "a friend", never who, unless you switch names on for
// that one card. Nothing on a card links back to an ask: it's a picture, not a share link.
//
//   const blob = await drawCard({ style: "theme", kicker: "Verdict on me", title: "Wearing this to the wedding?",
//                                 big: "3 of 4 said yes", rows: [["Yes", 3], ["No", 1]], foot: "Asked on Verd" });
//   await shareCard(blob, "verdict-on-me.png");
import { SHARE_STYLES } from "./theme.js";

const W = 1080, H = 1350;
// The card's colours come from the page's own tokens (so it matches the theme you picked), or a fixed style.
function paletteFor(style){
  const css = getComputedStyle(document.documentElement);
  const v = (n, d) => (css.getPropertyValue(n) || "").trim() || d;
  const fixed = SHARE_STYLES[style] && SHARE_STYLES[style].colors;
  if (fixed) return fixed;
  return { bg: v("--color-bg", "#07101f"), bg2: v("--color-bg-2", "#0b1730"), ink: v("--color-ink", "#f3f6fb"),
           muted: v("--color-ink-muted", "#b2bfd4"), accent: v("--color-accent", "#2bd98a"), onAccent: v("--color-on-accent", "#04170e"),
           bar: v("--color-surface-2", "#172a52") };
}

function wrap(g, text, maxW){
  const words = String(text || "").split(/\s+/), lines = []; let line = "";
  for (const w of words){
    const t = line ? line + " " + w : w;
    if (g.measureText(t).width > maxW && line){ lines.push(line); line = w; } else line = t;
  }
  if (line) lines.push(line);
  return lines;
}

export async function drawCard({ style = "theme", kicker = "", title = "", big = "", rows = [], lines = [], foot = "Verd" }){
  const p = paletteFor(style);
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d");
  const grad = g.createLinearGradient(0, 0, W, H); grad.addColorStop(0, p.bg2); grad.addColorStop(1, p.bg);
  g.fillStyle = grad; g.fillRect(0, 0, W, H);
  const font = (w, s) => w + " " + s + 'px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif';
  let y = 150;
  g.fillStyle = p.accent; g.font = font(800, 40); g.fillText(kicker.toUpperCase(), 90, y); y += 90;
  g.fillStyle = p.ink; g.font = font(850, 70);
  for (const l of wrap(g, title, W - 180).slice(0, 4)){ g.fillText(l, 90, y); y += 84; }
  y += 30;
  if (big){ g.fillStyle = p.accent; g.font = font(850, 96); for (const l of wrap(g, big, W - 180).slice(0, 2)){ g.fillText(l, 90, y + 60); y += 110; } y += 30; }
  const total = rows.reduce((a, r) => a + (r[1] || 0), 0) || 1;
  for (const [label, n] of rows.slice(0, 4)){
    g.fillStyle = p.bar; roundRect(g, 90, y, W - 180, 86, 24); g.fill();
    g.fillStyle = p.accent; g.globalAlpha = .9; roundRect(g, 90, y, Math.max(86, (W - 180) * n / total), 86, 24); g.fill(); g.globalAlpha = 1;
    g.fillStyle = p.ink; g.font = font(700, 40); g.fillText(String(label).slice(0, 28), 120, y + 56);
    const pct = Math.round(100 * n / total) + "%"; g.textAlign = "right"; g.fillText(pct, W - 120, y + 56); g.textAlign = "left";
    y += 110;
  }
  g.fillStyle = p.muted; g.font = font(600, 40);
  for (const l of lines.slice(0, 6)){ for (const w of wrap(g, l, W - 180).slice(0, 2)){ g.fillText(w, 90, y + 40); y += 54; } y += 10; }
  g.fillStyle = p.muted; g.font = font(700, 36); g.fillText(foot, 90, H - 90);
  g.fillStyle = p.accent; g.font = font(850, 44); g.textAlign = "right"; g.fillText("Verd", W - 90, H - 90); g.textAlign = "left";
  return new Promise(res => c.toBlob(res, "image/png"));
}
function roundRect(g, x, y, w, h, r){
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}

// The share sheet with the picture, or a download where the phone can't share files. "shared", "saved" or "cancelled".
export async function shareCard(blob, name = "verd.png", text = ""){
  const file = new File([blob], name, { type: "image/png" });
  try{
    if (navigator.canShare && navigator.canShare({ files: [file] })){ await navigator.share({ files: [file], text }); return "shared"; }
  }catch(e){ if (e && e.name === "AbortError") return "cancelled"; }
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  return "saved";
}
