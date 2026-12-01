// What the share pages (/q/<day>) and their preview pictures need: the day's question, asked of the database the
// same way the app asks (get_question, with the public key), and Verd's first day and colours from index.html.
// And a post's picture (/api/og?p=<id>): the few words get_post_preview gives for a World post, and the post colours.
// Files starting with _ here are helpers, not addresses of their own.
import { readFileSync } from "node:fs";
import { dayIndex, pacificDate, questionFor } from "../core.js";

const page = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const DATA = JSON.parse(/<script type="application\/json" id="verd-data">([\s\S]*?)<\/script>/.exec(page)[1]);
// The daily question's colours: the same navy every day, like the app.
export const QUESTION_COLORS = DATA.house.question;
// People's own posts: the colour each writer picked, by its number (the app's COLORS).
export const POST_COLORS = DATA.colors;
const BUILT_IN = Object.fromEntries(DATA.questions.map((q, i) => [i, q]));

export const isDay = d => /^\d{4}-\d{2}-\d{2}$/.test(d || "") && new Date(d + "T00:00:00Z").toISOString().slice(0, 10) === d;

// { day, n, text, answers, today } for a day that's out. "future" for one that isn't yet, null for none.
// Throws when the database can't be reached, so a picture is never made from a guess.
export async function question(day){
  const n = dayIndex(day, DATA.start), local = dayIndex(pacificDate(Date.now()), DATA.start);
  if (n < 0) return null;
  // The database's day is never more than one ahead of Los Angeles's, so later days aren't worth asking about.
  if (n > local + 1) return "future";
  const base = (process.env.VITE_SUPABASE_URL || "").replace(/\/+$/, ""), key = process.env.VITE_SUPABASE_KEY || "";
  if (!base || !key){   // no database (a copy on someone's computer): the questions built into the page
    if (n > local) return "future";
    const q = questionFor(n, BUILT_IN);
    return q ? { day, n, text: q[0], answers: q[1], today: n === local } : null;
  }
  const r = await fetch(base + "/rest/v1/rpc/get_question", { method: "POST", signal: AbortSignal.timeout(5000),
    headers: { apikey: key, "Content-Type": "application/json" }, body: JSON.stringify({ d: day }) });
  const body = await r.json().catch(() => null);
  if (r.status === 400 && body && /not out yet/.test(body.message || "")) return "future";
  if (!r.ok) throw new Error("get_question " + r.status);
  if (!body || !body.text || !Array.isArray(body.answers)) return null;
  return { day, n, text: body.text, answers: body.answers, today: body.day === body.today };
}

// A post's words for its link's picture: { text, a, b, color } for a World post that's up, null for any other post
// and for an id that isn't there. get_post_preview gives those four things and nothing else: never who wrote it,
// its votes, photos or place. Throws when the database can't be reached (5 seconds, like the question).
export async function postPreview(id){
  const n = Number(id);
  if (!/^[1-9]\d{0,17}$/.test(String(id)) || !Number.isSafeInteger(n)) return null;
  const base = (process.env.VITE_SUPABASE_URL || "").replace(/\/+$/, ""), key = process.env.VITE_SUPABASE_KEY || "";
  if (!base || !key) return null;   // no database (a copy on someone's computer): no post has words to show
  const r = await fetch(base + "/rest/v1/rpc/get_post_preview", { method: "POST", signal: AbortSignal.timeout(5000),
    headers: { apikey: key, "Content-Type": "application/json" }, body: JSON.stringify({ pid: n }) });
  if (!r.ok) throw new Error("get_post_preview " + r.status);
  const b = await r.json();
  if (!b || typeof b.text !== "string" || !Number.isInteger(b.color)) return null;
  const opt = v => typeof v === "string" && v ? v : null;
  return { text: b.text, a: opt(b.opt_a), b: opt(b.opt_b), color: b.color };
}

export { esc, POST_CACHE } from "./_tags.js";
// Today's and earlier questions never change, so their pages and pictures can be kept for a long time.
export const LONG = "public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400";
export const SHORT = "public, max-age=60, s-maxage=300";
