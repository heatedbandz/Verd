// Share cards for Debates, drawn on the phone (1080 by 1350, the size that fills a story or a chat bubble), in the
// theme's own colours read from tokens.css. One tap opens the share sheet with the picture and the deep link; where
// a browser can't share files, the link goes alone and the picture downloads.
const tok = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function wrap(g, text, width){
  const words = String(text).split(/\s+/), lines = [];
  let line = "";
  for (const w of words){ const t = line ? line + " " + w : w; if (g.measureText(t).width > width && line){ lines.push(line); line = w; } else line = t; }
  if (line) lines.push(line);
  return lines;
}

// kind: "verdict" { title, side_a, side_b, pa, pb, minds, top, rank } | "rank" { rank, title } |
//       "minds" { minds } | "queue" { text, rank }
export function drawShareCard(kind, d){
  const W = 1080, H = 1350, c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d"), font = tok("--font-sans");
  const bg = tok("--color-bg"), bg2 = tok("--color-bg-2"), ink = tok("--color-ink"),
    muted = tok("--color-ink-muted"), accent = tok("--color-accent"), ca = tok("--color-answer-a"),
    cb = tok("--color-answer-b"), surface = tok("--color-surface-2");
  const grad = g.createLinearGradient(0, 0, W * 0.4, H); grad.addColorStop(0, bg2); grad.addColorStop(1, bg);
  g.fillStyle = grad; g.fillRect(0, 0, W, H);
  g.fillStyle = accent; g.beginPath(); g.arc(W - 120, 120, 26, 0, Math.PI * 2); g.fill();
  g.fillStyle = ink; g.font = `800 44px ${font}`; g.fillText("Verd Debates", 90, 136);
  const big = (text, y, size, color = ink, max = 5) => {
    g.font = `850 ${size}px ${font}`; g.fillStyle = color;
    const lines = wrap(g, text, W - 180).slice(0, max);
    lines.forEach((l, i) => g.fillText(l, 90, y + i * size * 1.12));
    return y + lines.length * size * 1.12;
  };
  const small = (text, y, color = muted, size = 38) => { g.font = `600 ${size}px ${font}`; g.fillStyle = color; wrap(g, text, W - 180).slice(0, 4).forEach((l, i) => g.fillText(l, 90, y + i * size * 1.3)); };
  if (kind === "verdict"){
    let y = big(d.title, 300, 76, ink, 4) + 40;
    g.fillStyle = surface; g.fillRect(90, y, W - 180, 40);
    const wa = Math.round((W - 180) * (d.pa || 0) / 100);
    g.fillStyle = ca; g.fillRect(90, y, wa, 40); g.fillStyle = cb; g.fillRect(90 + wa, y, W - 180 - wa, 40);
    y += 110;
    g.font = `850 64px ${font}`; g.fillStyle = ca; g.fillText(`${d.pa}% ${d.side_a}`, 90, y);
    g.fillStyle = cb; const t = `${d.pb}% ${d.side_b}`; g.fillText(t, W - 90 - g.measureText(t).width, y);
    y += 100;
    small(`${d.minds} ${d.minds === 1 ? "mind" : "minds"} changed${d.rank ? ` · #${d.rank} today` : ""}`, y, ink, 44);
    if (d.top && d.top[0]) small(`“${d.top[0].body}”`, y + 110, muted, 40);
  } else if (kind === "rank"){
    big(`I'm #${d.rank} of today`, 360, 120, accent, 2);
    small(`on Verd Debates with “${d.title}”`, 700, ink, 46);
  } else if (kind === "minds"){
    big(`I changed ${d.minds} ${d.minds === 1 ? "mind" : "minds"} this week`, 360, 112, accent, 3);
    small("Not by shouting. By making the better case.", 820, ink, 46);
  } else if (kind === "queue"){
    big(d.rank === 1 ? "My question is #1 in the queue" : `My question is #${d.rank} in the queue`, 360, 96, accent, 3);
    small(`“${d.text}”`, 760, ink, 46);
  }
  g.font = `600 36px ${font}`; g.fillStyle = muted; g.fillText("Pick a side on Verd", 90, H - 100);
  return c;
}

export function canvasFile(c, name){
  return new Promise(res => c.toBlob(b => res(b ? new File([b], name, { type: "image/png" }) : null), "image/png"));
}

// Returns "shared", "copied", "saved" or "cancelled".
export async function shareCard(kind, d, url, text){
  const file = await canvasFile(drawShareCard(kind, d), "verd-" + kind + ".png");
  try{
    if (file && navigator.canShare && navigator.canShare({ files: [file] })){ await navigator.share({ files: [file], text: text + " " + url }); return "shared"; }
    if (navigator.share){ await navigator.share({ text, url }); return "shared"; }
  }catch(e){ if (e && e.name === "AbortError") return "cancelled"; }
  try{ await navigator.clipboard.writeText(url); }catch{}
  if (file){ const a = document.createElement("a"); a.href = URL.createObjectURL(file); a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); return "saved"; }
  return "copied";
}
