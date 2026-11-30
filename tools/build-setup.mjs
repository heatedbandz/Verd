// Builds setup.sql, the one file that gets pasted into Supabase's SQL Editor, from supabase/:
// the header (how to install), every migration in supabase/migrations in order, then the footer (the result line).
// Every migration is safe to run twice, so the whole file is too.
//
//   node tools/build-setup.mjs           writes setup.sql
//   node tools/build-setup.mjs --check   exits 1 if setup.sql doesn't match supabase/ (tests run this too)
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const read = p => readFileSync(new URL(p, root), 'utf8');
export const MIGRATION_NAME = /^\d{14}_[a-z0-9_]+\.sql$/;

export function migrations() {
  return readdirSync(new URL('supabase/migrations/', root)).sort();
}

export function buildSetup() {
  const files = migrations();
  const bad = files.filter(f => !MIGRATION_NAME.test(f));
  if (bad.length) throw new Error('Not a migration name (14-digit timestamp, underscore, lowercase name, .sql): ' + bad.join(', '));
  // The first file is the live baseline and goes in as it is, so the file stays byte for byte what ran before.
  const parts = files.map((f, i) => {
    const sql = read('supabase/migrations/' + f);
    return i === 0 ? sql : `-- ---------- supabase/migrations/${f} ----------\n` + sql.replace(/\s*$/, '\n\n');
  });
  return read('supabase/setup-header.sql') + parts.join('') + read('supabase/setup-footer.sql');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const built = buildSetup(), path = new URL('setup.sql', root);
  if (process.argv.includes('--check')) {
    const same = readFileSync(path, 'utf8') === built;
    console.log(same ? 'setup.sql matches supabase/' : 'setup.sql is out of date: run node tools/build-setup.mjs');
    process.exit(same ? 0 : 1);
  }
  writeFileSync(path, built);
  console.log(`setup.sql rebuilt from ${migrations().length} migrations`);
}
