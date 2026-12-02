// 60 more daily questions, one a day from March 1 to April 29, 2027, after the ones Verd already has.
//
//   node scripts/seed-questions.mjs            writes the SQL (a migration) and adds them to the page's list
//   node scripts/seed-questions.mjs --apply    also runs that SQL on the database in DATABASE_URL (psql)
//
// Safe to run twice: a question whose words are already in the database (or the page) is skipped, and a question
// whose day is taken (an editor's pick, or a question the queue promoted) goes to the first free day after it.
// The page keeps the same list (index.html #verd-data) so it can paint the day's question before asking the database.
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const ROOT = new URL("..", import.meta.url).pathname;
const FIRST = "2027-03-01";
const TOPICS = ["school", "food", "style", "dating", "sports", "music", "money", "tech", "rather", "takes", "future", "life"];

// [question, answers, topic]. Short, neutral, no trick wording, answers people can pick in a second.
export const QUESTIONS = [
  ["Is your country the best place to grow up?", ["Yes", "No", "Not sure"], "takes"],
  ["Would you rather read people's minds for a day or be invisible for a day?", ["Read minds", "Be invisible"], "rather"],
  ["Is breakfast the most important meal of the day?", ["Yes", "No", "I skip it"], "food"],
  ["Should homework be banned?", ["Ban it", "Keep it"], "school"],
  ["Would you rather lose your phone or your wallet?", ["My phone", "My wallet"], "rather"],
  ["Do you sing in the shower?", ["Every time", "Never"], "music"],
  ["Is it okay to wear socks with sandals?", ["Totally fine", "Never"], "style"],
  ["Would you rather win an Olympic gold or a Nobel Prize?", ["Olympic gold", "Nobel Prize"], "sports"],
  ["Should you split the bill on a first date?", ["Split it", "Whoever asked pays"], "dating"],
  ["Would you save or spend a surprise $500?", ["Save it", "Spend it"], "money"],
  ["Will robots do most jobs in 30 years?", ["Yes", "No", "Some of them"], "future"],
  ["Is it rude to wear headphones while someone talks to you?", ["Rude", "It's fine"], "life"],
  ["Would you rather have more time or more money?", ["More time", "More money"], "rather"],
  ["Is a hot dog better with ketchup or mustard?", ["Ketchup", "Mustard", "Both"], "food"],
  ["Should students grade their teachers?", ["Yes", "No"], "school"],
  ["Would you delete all your social media for a year for $5,000?", ["Deal", "No deal"], "tech"],
  ["Do you like your own name?", ["I love it", "It's fine", "I'd change it"], "life"],
  ["Would you rather be a famous singer or a famous athlete?", ["Singer", "Athlete"], "rather"],
  ["Is it okay to listen to holiday music before December?", ["Anytime", "Wait for December"], "music"],
  ["Should sports teams have women and men play together?", ["Yes", "No", "Some sports"], "sports"],
  ["Would you rather live without the internet or without air conditioning?", ["No internet", "No AC"], "rather"],
  ["Are sneakers okay with a suit?", ["Looks great", "Never"], "style"],
  ["Is it worth paying for an expensive phone?", ["Worth it", "Not worth it"], "money"],
  ["Would you rather visit the moon or the bottom of the ocean?", ["The moon", "The ocean floor"], "rather"],
  ["Should everyone learn a second language at school?", ["Yes", "No"], "school"],
  ["Is it okay to text someone you like first?", ["Go for it", "Wait for them"], "dating"],
  ["Do you eat pizza crust?", ["Always", "Never"], "food"],
  ["Would you want a robot that does all your chores?", ["Yes please", "No thanks"], "tech"],
  ["Are you a morning shower or a night shower person?", ["Morning", "Night"], "life"],
  ["Would you rather have a pet dragon or a pet unicorn?", ["Dragon", "Unicorn"], "rather"],
  ["Will people still drive their own cars in 2050?", ["Yes", "No"], "future"],
  ["Should every student get a free lunch at school?", ["Yes", "No"], "school"],
  ["Is it better to be early or exactly on time?", ["Early", "Exactly on time"], "life"],
  ["Would you rather never eat chocolate again or never eat cheese again?", ["No chocolate", "No cheese"], "food"],
  ["Is it okay to skip the ads you could skip?", ["Always skip", "I watch them"], "tech"],
  ["Would you take a free trip anywhere if you had to go alone?", ["I'd go", "Not alone"], "life"],
  ["Is it better to buy clothes for comfort or for style?", ["Comfort", "Style"], "style"],
  ["Would you rather be the best player on the team or the captain?", ["Best player", "The captain"], "sports"],
  ["Should lyrics with swearing be bleeped on the radio?", ["Bleep them", "Leave them"], "music"],
  ["Would you rather have a car that flies or a car that drives itself?", ["Flies", "Drives itself"], "rather"],
  ["Is it okay to have a best friend you've never met in person?", ["Yes", "No"], "tech"],
  ["Should kids get an allowance for chores?", ["Yes", "No"], "money"],
  ["Would you rather be really tall or really short?", ["Really tall", "Really short"], "rather"],
  ["Is cereal better with cold milk or no milk?", ["Cold milk", "No milk"], "food"],
  ["Should people be able to choose their own school subjects?", ["Yes", "No", "Some of them"], "school"],
  ["Would you want to live on a space station for a year?", ["Sign me up", "No way"], "future"],
  ["Is it okay to ghost someone after one date?", ["It's fine", "Say something"], "dating"],
  ["Do you reread your old messages?", ["All the time", "Never"], "tech"],
  ["Would you rather always say what you think or never speak again?", ["Say everything", "Never speak"], "rather"],
  ["Is it better to have a few great clothes or lots of okay ones?", ["A few great", "Lots of okay"], "style"],
  ["Would you rather watch a game live or at home?", ["Live", "At home"], "sports"],
  ["Is it worth saving for something big instead of buying small things now?", ["Save for big", "Small things now"], "money"],
  ["Would you rather have a song stuck in your head forever or never hear music again?", ["Song stuck forever", "No more music"], "music"],
  ["Should the school day end at noon?", ["Yes", "No"], "school"],
  ["Would you rather have a personal chef or a personal driver?", ["A chef", "A driver"], "rather"],
  ["Will we find life on another planet in your lifetime?", ["Yes", "No"], "future"],
  ["Is it okay to use your phone at the dinner table?", ["It's fine", "Never"], "life"],
  ["Spicy food: love it or hate it?", ["Love it", "Hate it"], "food"],
  ["Would you rather always win arguments or always know when someone is lying?", ["Win arguments", "Spot lies"], "rather"],
  ["Is it better to have one big dream or lots of small goals?", ["One big dream", "Small goals"], "life"]
];

const norm = t => String(t).toLowerCase().replace(/[^a-z0-9]+/g, "");
const addDays = (d, k) => new Date(Date.parse(d + "T00:00:00Z") + k * 864e5).toISOString().slice(0, 10);
const sq = s => "'" + String(s).replace(/'/g, "''") + "'";

// Every question follows the database's own rules (questions table, answers_ok), checked before anything is written.
export function check(list){
  const seen = new Set();
  list.forEach(([q, a, t], i) => {
    const where = "question " + (i + 1) + " (" + q + ")";
    if (q.length < 10 || q.length > 140) throw new Error(where + ": 10 to 140 characters");
    if (!/[?]$/.test(q)) throw new Error(where + ": ends with a question mark");
    if (!Array.isArray(a) || a.length < 2 || a.length > 4) throw new Error(where + ": 2 to 4 answers");
    if (a.some(x => x !== x.trim() || !x || x.length > 30)) throw new Error(where + ": answers are 1 to 30 characters");
    if (new Set(a.map(x => x.toLowerCase())).size !== a.length) throw new Error(where + ": answers differ");
    if (!TOPICS.includes(t)) throw new Error(where + ": topic " + t);
    if (seen.has(norm(q))) throw new Error(where + ": asked twice");
    seen.add(norm(q));
  });
  return true;
}

export function sql(list, first = FIRST){
  const rows = list.map(([q, a, t], i) => "    (" + sq(addDays(first, i)) + "::date, " + sq(q) + ", array[" + a.map(sq).join(", ") + "], " + sq(t) + ")").join(",\n");
  return `-- 60 more daily questions, one a day from ${first} (scripts/seed-questions.mjs writes this file).
-- Safe to run twice: a question already in the database is skipped, and one whose day is taken (an editor's pick or
-- a question the queue promoted) goes to the first free day after it.
do $$
declare
  r record;
  d date;
begin
  for r in select * from (values
${rows}
  ) as s(day, text, answers, topic) order by day loop
    if exists (select 1 from public.questions q where verd_private.norm_q(q.text) = verd_private.norm_q(r.text)) then
      continue;
    end if;
    d := r.day;
    while exists (select 1 from public.questions q where q.active_date = d) loop
      d := d + 1;
    end loop;
    insert into public.questions (active_date, text, answers, topic) values (d, r.text, r.answers, r.topic);
  end loop;
end $$;
`;
}

// The page's list: the same questions, one a day from its own first day, so the new ones follow on from the last.
export function addToPage(html, list){
  const m = /(<script type="application\/json" id="verd-data">)([\s\S]*?)(<\/script>)/.exec(html);
  const data = JSON.parse(m[2]);
  const have = new Set(data.questions.map(q => norm(q[0])));
  const want = addDays(data.start, data.questions.length);
  if (want !== FIRST && !list.every(([q]) => have.has(norm(q)))) throw new Error("the page's list ends on " + addDays(want, -1) + ", not the day before " + FIRST);
  const extra = list.filter(([q]) => !have.has(norm(q)));
  if (!extra.length) return { html, added: 0 };
  // One question per line, like the rest of the list.
  const body = m[2].replace(/\]\s*\]\s*\}\s*$/, "]");
  const lines = extra.map(q => ",\n" + JSON.stringify(q)).join("");
  const next = body + lines + "\n]}\n    ";
  JSON.parse(next);   // still valid
  return { html: html.slice(0, m.index) + m[1] + next + m[3] + html.slice(m.index + m[0].length), added: extra.length };
}

if (import.meta.url === "file://" + process.argv[1]){
  check(QUESTIONS);
  if (QUESTIONS.length !== 60) throw new Error("60 questions, not " + QUESTIONS.length);
  const file = ROOT + "supabase/migrations/20261202000300_seed_questions.sql";
  writeFileSync(file, sql(QUESTIONS));
  const page = ROOT + "index.html", { html, added } = addToPage(readFileSync(page, "utf8"), QUESTIONS);
  if (added) writeFileSync(page, html);
  execFileSync("node", [ROOT + "tools/build-setup.mjs"], { stdio: "inherit" });
  console.log("Wrote " + file.replace(ROOT, "") + "; the page's list got " + added + " new question" + (added === 1 ? "" : "s") + ".");
  if (process.argv.includes("--apply")){
    if (!process.env.DATABASE_URL) throw new Error("--apply needs DATABASE_URL (the database's connection string)");
    execFileSync("psql", [process.env.DATABASE_URL, "-v", "ON_ERROR_STOP=1", "-q", "-f", file], { stdio: "inherit" });
    console.log("Ran it on the database.");
  }
}
