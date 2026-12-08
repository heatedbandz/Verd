// Explore: everything that isn't the feed, one tap from the bottom bar (Heaton, 2026-12-07: "Verd is social media,
// not a game"). Today's question once you've answered it, the open debates, the Top 10 and Debate of the Day, past
// verdicts, and suggesting a daily question. The feed on Home stays only posts.
//
// Today's question: answered on an earlier visit (html.q-done, set before the first paint), the card itself moves in
// here, open, with its results and comments button. Answered just now, it's still on top of Home; not answered yet,
// a row sends you there.
import { el, icon } from "../util.js";
import { mine } from "../state.js";
import { todayQuestion } from "../today.js";

let root = null, ctx = null;

export default {
  mount(r, c){ root = r; ctx = c; draw(); },
  update(r, c){ root = r; ctx = c; draw(); },
  unmount(){ root = null; }
};
addEventListener("verd:unfold", () => { if (root && root.isConnected) draw(); });

function row(href, ic, title, sub){
  const a = el("a", "tlink-card"); a.href = href; a.dataset.route = "";
  a.innerHTML = icon(ic) + "<span><b></b><small></small></span>" + icon("right");
  a.querySelector("b").textContent = title; a.querySelector("small").textContent = sub;
  return a;
}
function section(title, ...kids){
  const s = el("section", "sec ex-sec"); s.append(el("h2", "", title), ...kids.filter(Boolean)); return s;
}

function draw(){
  document.title = "Explore · Verd";
  const page = el("div", "page explore");
  const head = el("header", "page-head"); head.append(el("h1", "", "Explore")); page.append(head);
  page.append(todaySection());
  if (ctx.flag("FEATURE_DEBATES")){
    const list = el("div", "ex-list");
    page.append(section("Debates", list, row("/debates", "debates", "All debates", "Pick a side and say why")));
    hotDebates(list);
    page.append(section("Top 10",
      row("/debates/top", "up", "Top 10 today", "The debates and questions people care about most"),
      row("/debates/hall", "check", "Debate of the Day", "Every day's winner")));
  }
  page.append(section("Daily questions",
    row("/archive", "archive", "Past verdicts", "Every question so far and how the world answered"),
    row("/queue", "ask", "Suggest a daily question", "Vote on what gets asked next")));
  root.replaceChildren(page);
}

function todaySection(){
  const qc = document.getElementById("qcard"), h = document.documentElement;
  if (qc && h.classList.contains("q-done")){
    qc.classList.add("q-mini", "q-open");
    const box = el("div", "tf-card ex-today"); box.append(qc);
    return section("Today's question", box);
  }
  const q = todayQuestion();
  if (mine()) return section("Today's question", row("/", "check", "You answered today's question", "The results are on Home"));
  return section("Today's question", row("/", "life", q ? q.text : "Today's question", "Answer it on Home"));
}

async function hotDebates(list){
  let r = null;
  try{ r = await ctx.backend.rpc("debates_feed", { f: "hot", lim: 3 }); }catch{ return; }
  const items = ((r && !r.off && r.items) || []).filter(d => d && d.status === "open").slice(0, 3);
  for (const d of items){
    const a = el("a", "ex-debate"); a.href = "/debates/" + d.id; a.dataset.route = "";
    a.append(el("b", "", d.title || ""), el("small", "", (d.side_a || "") + " or " + (d.side_b || "")));
    list.append(a);
  }
}
