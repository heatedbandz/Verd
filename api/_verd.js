// What the share pages (/q/<day>) and their preview pictures need: the day's question, asked of the database the
// same way the app asks (get_question, with the public key), and Verd's first day and colours from index.html.
// Files starting with _ here are helpers, not addresses of their own.
import { readFileSync } from "node:fs";
import { dayIndex, pacificDate, questionFor } from "../core.js";

const page = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const DATA = JSON.parse(/<script type="application\/json" id="verd-data">([\s\S]*?)<\/script>/.exec(page)[1]);
export const COLORS = DATA.colors;
const BUILT_IN = Object.fromEntries(DATA.questions.map((q, i) => [i, q]));

export const isDay = d => /^\d{4}-\d{2}-\d{2}$/.test(d || "") && new Date(d + "T00:00:00Z").toISOString().slice(0, 10) === d;
export const colorOf = n => COLORS[((n % COLORS.length) + COLORS.length) % COLORS.length];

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

export const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// Today's and earlier questions never change, so their pages and pictures can be kept for a long time.
export const LONG = "public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400";
export const SHORT = "public, max-age=60, s-maxage=300";
