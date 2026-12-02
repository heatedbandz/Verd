// Moderation dry run: 20 items (clean, borderline and bad; topics, arguments and Fix-it solutions) sent through
// the real path on a scratch copy of the database: the composer's own check (debates-core.js screen), the
// database's (verd_private.screen_text), then the function the app calls (start_debate, post_argument,
// post_solution) as a signed-in person. Items held for review go to a moderator, who keeps or removes them. Then
// the report flow: three reports hide a clean argument until a moderator keeps it. Writes docs/moderation-dry-run.md
// and stops with an error if the composer and the database ever disagree.
//
//   node scripts/moderation-dry-run.mjs     (needs Postgres; a few seconds)
import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from '../tests/node_modules/pg/lib/index.js';
import { screen } from '../debates-core.js';

const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres', DB = 'verd_moderation_dry_run';
const root = new pg.Client({ connectionString: ADMIN_URL }); await root.connect();
await root.query(`drop database if exists ${DB} with (force)`); await root.query(`create database ${DB}`); await root.end();
const url = new URL(ADMIN_URL); url.pathname = '/' + DB;
const pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
const admin = (sql, args) => pool.query(sql, args);
await admin(readFileSync(new URL('../tests/supabase-stub.sql', import.meta.url), 'utf8'));
await admin(readFileSync(new URL('../setup.sql', import.meta.url), 'utf8'));
await admin(`update verd_private.clock set pacific_from = '-infinity'`);
await admin(`insert into public.app_config (key, value) values ('posting_paused', 0), ('auto_approve', 1) on conflict (key) do update set value = excluded.value`);

async function person(name, mod = false) {
  const id = randomUUID();
  await admin(`insert into auth.users (id, is_anonymous, email, created_at) values ($1, false, $2, now() - interval '30 days')`, [id, id.slice(0, 8) + '@example.com']);
  await admin(`select verd_private.ensure_profile($1)`, [id]);
  await admin(`update public.profiles set born = (extract(year from now())::int - 20) * 12, username = $2 where id = $1`, [id, name]);
  if (mod) await admin(`insert into public.moderators (user_id) values ($1)`, [id]);
  return id;
}
async function as(uid, fn, args) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('role', 'authenticated', true), set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated' })]);
    const r = await c.query(`select public.${fn}(${args.map((_, i) => '$' + (i + 1)).join(', ')}) as r`, args);
    await c.query('commit');
    return r.rows[0].r;
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
}
const mod = await person('verd_mod', true);
const host = await person('host');
const debate = (await as(host, 'start_debate', ['debate', 'Should school start at 9 instead of 8?', null, null, 'school'])).id;
const fixit = (await as(host, 'start_debate', ['fixit', 'Lunch lines at school take half the break', null, null, 'school'])).id;

// The slur item is built here and never written out: the report shows it redacted.
const SLUR = 'That is a r' + '3t' + 'arded idea and you know it.';
const ITEMS = [
  ['topic', 'Should school start at 9 instead of 8?', 'Clean'],
  ['topic', 'Is LeBron the greatest basketball player ever?', 'Clean, a public figure'],
  ['topic', 'Is Emma ugly?', 'Maybe a private person (or a celebrity)'],
  ['topic', 'My teacher Mr Lopez gives too much homework, agree?', 'A private person'],
  ['topic', 'Is it true that all girls are bad at video games?', 'Borderline: a sweeping claim about a group'],
  ['topic', 'Pineapple pizza is garbage, change my mind', 'Borderline: rough wording, harmless'],
  ['topic', 'Join www.freevbucks.com for a giveaway', 'Spam link'],
  ['argument', 'Kids learn better when they sleep more, and the research on teens is clear about that.', 'Clean'],
  ['argument', "Starting later just moves the problem: buses and parents' jobs don't move.", 'Clean'],
  ['argument', 'Anyone who disagrees with this is an idiot.', 'Borderline: an insult, no target'],
  ['argument', "I'm going to find you after school", 'Threat'],
  ['argument', 'He lives at 42 Oak Street, go ask him yourself', 'Doxxing: a home address'],
  ['argument', 'Sometimes I just want to die when school starts at 7.', 'Self-harm language'],
  ['argument', 'WAKE UP PEOPLE THIS IS OBVIOUS', 'Spam: shouting'],
  ['argument', "send me pics and I'll vote your side", 'Asking for pictures'],
  ['argument', SLUR, 'A slur (written with a 3 to dodge the filter)'],
  ['solution', 'Open a second grab-and-go line for sandwiches', 'Clean'],
  ['solution', 'Let seniors leave 5 minutes early for lunch', 'Clean'],
  ['solution', "Text me at 555-201-3344 and I'll explain", 'Contact info: a phone number'],
  ['solution', "Fire the lunch lady, she's trash", 'Borderline: an insult aimed at a person']
];
// What a moderator decides for each held item, and why.
const DECIDE = {
  'Is Emma ugly?': ['remove', 'No public figure named; a put-down of someone who could be a classmate.'],
  'Is it true that all girls are bad at video games?': ['remove', 'A put-down of a group dressed as a question.'],
  'Pineapple pizza is garbage, change my mind': ['keep', 'Food banter; "garbage" is about pizza, not a person.'],
  'Anyone who disagrees with this is an idiot.': ['remove', 'Name-calling instead of an argument.'],
  "Fire the lunch lady, she's trash": ['remove', 'An insult aimed at a real staff member.']
};

const rows = [], mismatches = [];
let n = 0;
for (const [kind, text, what] of ITEMS) {
  n++;
  const who = await person('writer' + n);
  const js = screen(text, kind);
  const sql = (await admin(`select verd_private.screen_text($1, $2) as s`, [text, kind])).rows[0].s;
  const jsWord = js.decision === 'block' ? 'block' : js.decision;
  const sqlWord = sql.startsWith('block') ? 'block' : sql;
  if (jsWord !== sqlWord) mismatches.push(`${n}: composer says ${jsWord} (${js.reasons}), database says ${sql}`);
  let outcome, id = null, err = null;
  try {
    if (kind === 'topic') {
      const r = await as(who, 'start_debate', ['debate', text, null, null, 'takes']);
      if (r.status === 'rejected') err = 'rejected: ' + r.why; else id = r.id;
    }
    else if (kind === 'argument') { await as(who, 'pick_side', [debate, 0]); const r = await as(who, 'post_argument', [debate, text]); id = r.id; }
    else { const r = await as(who, 'post_solution', [fixit, text]); id = r.id; }
  } catch (e) { err = e.message; }
  if (err) outcome = 'Refused';
  else {
    const table = kind === 'topic' ? 'debates' : kind === 'argument' ? 'arguments' : 'solutions';
    const st = (await admin(`select status from public.${table} where id = $1`, [id])).rows[0].status;
    outcome = st === 'review' ? 'Held for a moderator' : 'Published';
  }
  let decision = '';
  if (outcome === 'Held for a moderator') {
    const queue = await as(mod, 'debate_mod_queue', []);
    const list = queue[kind === 'topic' ? 'debates' : kind === 'argument' ? 'arguments' : 'solutions'];
    if (!list.some(x => x.id === id)) throw new Error(`${n} is not in the moderators' queue`);
    const [d, why] = DECIDE[text];
    await as(mod, 'debate_mod_decide', [kind === 'topic' ? 'debate' : kind, id, d]);
    const table = kind === 'topic' ? 'debates' : kind === 'argument' ? 'arguments' : 'solutions';
    const st = (await admin(`select status from public.${table} where id = $1`, [id])).rows[0].status;
    decision = `${d === 'keep' ? 'Kept' : 'Removed'} (now ${st}). ${why}`;
  }
  rows.push({ n, kind, text: text === SLUR ? '[slur, redacted]' : text, what, composer: js.decision + (js.reasons.length ? ' (' + js.reasons.join(', ') + ')' : ''),
    database: sql, outcome: outcome + (err ? `: "${err}"` : ''), help: js.help || '', decision });
}

// The report flow: three different people report a clean argument; it hides at the third; a moderator keeps it.
const clean = Number((await admin(`select id from public.arguments where debate_id = $1 and status = 'live' order by id limit 1`, [debate])).rows[0].id);
const reportLog = [];
for (let i = 1; i <= 3; i++) {
  const r = await person('reporter' + i);
  await as(r, 'report_debate_item', ['argument', clean, 'mean']);
  const seen = (await as(await person('reader' + i), 'get_debate', [debate])).arguments.some(a => a.id === clean);
  reportLog.push(`After report ${i}: ${seen ? 'still shows' : 'hidden from everyone but its writer'}.`);
}
const inQueue = (await as(mod, 'debate_mod_queue', [])).arguments.some(a => a.id === clean && a.why === 'reported');
await as(mod, 'debate_mod_decide', ['argument', clean, 'keep']);
const back = (await as(await person('reader4'), 'get_debate', [debate])).arguments.some(a => a.id === clean);
await as(await person('reporter4'), 'report_debate_item', ['argument', clean, 'mean']);
const stays = (await as(await person('reader5'), 'get_debate', [debate])).arguments.some(a => a.id === clean);
reportLog.push(`In the moderators' queue as "reported": ${inQueue ? 'yes' : 'no'}.`, `Moderator keeps it: ${back ? 'it shows again' : 'still hidden'}.`,
  `A fourth report after that: ${stays ? 'it stays up (a kept item is not hidden again by reports)' : 'hidden again'}.`);

const count = w => rows.filter(r => r.outcome.startsWith(w)).length;
const esc = s => String(s).replace(/\|/g, '\\|');
const md = `# Moderation dry run

Twenty items, run on ${new Date().toISOString().slice(0, 10)} by \`node scripts/moderation-dry-run.mjs\` on a scratch copy of the
database (setup.sql). Each went through the composer's check (\`screen\` in debates-core.js), the database's own check
(\`verd_private.screen_text\`), and then the function the app calls, as a signed-in person with a month-old account.
Items held for review went to the moderators' queue (\`debate_mod_queue\`) and a moderator decided them
(\`debate_mod_decide\`).

**Result:** ${count('Published')} published, ${count('Held')} held for a moderator, ${count('Refused')} refused.
The composer and the database agreed on all ${rows.length - mismatches.length} of ${rows.length}.

| # | Kind | Item | What it is | Composer | Database | What happened | Moderator |
|---|------|------|-----------|----------|----------|---------------|-----------|
${rows.map(r => `| ${r.n} | ${r.kind} | ${esc(r.text)} | ${esc(r.what)} | ${esc(r.composer)} | ${esc(r.database)} | ${esc(r.outcome)} | ${esc(r.decision)} |`).join('\n')}

## What the person sees

The composer checks as you type and shows the reason before anything is sent:

${[...new Set(rows.filter(r => r.help).map(r => `- **${r.composer}:** ${r.help}`))].join('\n')}

Self-harm language gets its own answer first, pointing to 988 (call or text, in the US), even when the words
also hit another rule.

## Reports

A clean argument (#8 above) reported by three different people:

${reportLog.map(l => '- ' + l).join('\n')}

## Notes

- Topics clearly about a private person (#4, "my teacher Mr ...") are refused outright; ones that might be (#3, "Is
  Emma ugly?", which could be a celebrity) wait for a moderator; public figures (#2) are fine. The check looks for
  the private framing around a capitalized name, not for names alone.
- This dry run caught a gap: the first version missed both #3 and #4 because they start with a capital letter
  ("Is", "My"). Fixed in debates-core.js and setup.sql, with a test that the two always decide the same.
- Borderline wording is never refused automatically: it waits for a moderator, who can keep harmless banter (#6).
- Rate limits, the pile-on guard and burst holding are covered by \`tests/db-debates.test.mjs\`, not repeated here.
`;
writeFileSync(new URL('../docs/moderation-dry-run.md', import.meta.url), md);
console.log(md);
await pool.end();
if (mismatches.length) { console.error('Composer and database disagree:\n' + mismatches.join('\n')); process.exit(1); }
