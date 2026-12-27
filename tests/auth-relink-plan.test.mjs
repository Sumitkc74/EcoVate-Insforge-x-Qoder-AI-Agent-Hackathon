// Auth relink planner checks (DR option 3): verified-email-only
// mapping, guests/duplicates/unverified never guessed, SQL moves
// children before deleting old rows, dry-run/prod guards hold.
// Synthetic data only; no network. Run: node tests/auth-relink-plan.test.mjs
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let passed = 0;
const check = (name, cond) => { assert(cond, name); passed += 1; console.log(`ok - ${name}`); };

const {
  buildRelinkPlan, renderSql, parseExport, parseArgs, looksProd, CHILD_TABLES,
} = await import('../scripts/auth-relink-plan.mjs');

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const old = [
  { id: id(1), email: '  Alice@Example.com ', name: "O'Brien", sustainability_score: 35, leaderboard_opt_out: false, created_at: '2026-01-01T00:00:00Z' },
  { id: id(2), email: 'guest-1@anon.ecovate.local' },
  { id: id(3), email: 'dup@example.com' },
  { id: id(4), email: 'DUP@example.com' },
  { id: id(5), email: 'unverified@example.com' },
  { id: id(6), email: 'gone@example.com' },
  { id: id(7), email: 'same@example.com' },
  { id: id(8), email: 'newdup@example.com' },
  { id: 'not-a-uuid', email: 'bad@example.com' },
];
const fresh = [
  { id: id(101), email: 'alice@example.com', email_confirmed_at: '2026-12-27T00:00:00Z' },
  { id: id(102), email: 'unverified@example.com', email_confirmed_at: '' },
  { id: id(7), email: 'same@example.com', confirmed_at: '2026-12-27T00:00:00Z' },
  { id: id(103), email: 'newdup@example.com', email_verified: true },
  { id: id(104), email: 'newdup@example.com', email_verified: 'true' },
  { id: id(105), email: 'extra@example.com', email_confirmed_at: '2026-12-27T00:00:00Z' },
  // Plus-tag/dot variants must NOT fold onto alice.
  { id: id(106), email: 'alice+tag@example.com', email_confirmed_at: '2026-12-27T00:00:00Z' },
];
const plan = buildRelinkPlan(old, fresh);
check('only verified exact normalized email maps', plan.counts.mapped === 1
  && plan.mapped[0].old_id === id(1) && plan.mapped[0].new_id === id(101));
check('guest listed, never mapped', plan.counts.guests === 1
  && plan.guests[0].id === id(2));
check('duplicate old + duplicate new emails listed',
  plan.duplicates.filter((d) => d.reason.includes('duplicate_email')).length === 3);
check('unverified / no-match / invalid listed unmapped',
  plan.unmapped.map((u) => u.reason).sort().join(',')
    === 'invalid_id_or_email,new_auth_email_not_verified,no_new_auth_match');
check('same id is already_linked, not remapped',
  plan.counts.already_linked === 1 && plan.already_linked[0].id === id(7));
check('extra new auth listed incl. plus-tag variant',
  plan.extra_new_auth.some((r) => r.email === 'alice+tag@example.com')
  && plan.extra_new_auth.some((r) => r.email === 'extra@example.com'));

const sql = renderSql(plan);
check('SQL is one transaction', sql.includes('begin;') && sql.includes('commit;'));
check('guards check restored row + verified new auth row',
  sql.includes('auth.users') && sql.includes('email_confirmed_at is not null')
  && sql.includes('raise exception'));
check('new profile inserted before children move',
  sql.indexOf('insert into public.users') < sql.indexOf('update public.scans'));
for (const t of CHILD_TABLES) {
  check(`${t} moved before old row deleted`,
    sql.indexOf(`update public.${t} set user_id = '${id(101)}'`)
      > -1
    && sql.indexOf(`update public.${t} set user_id`)
      < sql.indexOf(`delete from public.users where id = '${id(1)}'`));
}
check('storage keys untouched (no storage statements)',
  !/storage\.|user-uploads|storage_key\s*=/.test(sql));
check('quotes escaped, score/opt-out/created_at carried',
  sql.includes("'O''Brien'") && sql.includes('35') && sql.includes('2026-01-01'));
check('unmapped/guest ids absent from SQL',
  !sql.includes(id(2)) && !sql.includes(id(5)) && !sql.includes(id(6)));
check('supplies/checklist conflict guards present',
  sql.includes('user_supplies exists for both') && sql.includes('checklist conflict'));
check('empty plan emits no destructive SQL',
  !/update public\.|delete from/.test(renderSql(buildRelinkPlan([], []))));

check('JSON shapes parse', parseExport(JSON.stringify({ tables: { users: old } })).length === old.length
  && parseExport(JSON.stringify(fresh)).length === fresh.length);
const csv = 'id,email,email_confirmed_at\r\n'
  + `${id(201)},"quoted,comma@example.com",2026-12-27T00:00:00Z\r\n`;
check('CSV with quoted comma parses',
  parseExport(csv)[0].email === 'quoted,comma@example.com');
check('prod-looking detection', looksProd('users-production.csv')
  && looksProd('scratch', 'target: prod') && !looksProd('scratch-users.csv'));
check('unknown arg refused', (() => { try { parseArgs(['--apply']); return false; } catch { return true; } })());

// CLI: dry run writes nothing; prod-looking + file output need the flag.
const dir = mkdtempSync(join(tmpdir(), 'relink-'));
const oldFile = join(dir, 'restored-users.json');
const newFile = join(dir, 'new-auth.csv');
writeFileSync(oldFile, JSON.stringify(old));
writeFileSync(newFile, 'id,email,email_confirmed_at\n'
  + fresh.map((r) => `${r.id},${r.email},${r.email_confirmed_at ?? ''}`).join('\n'));
const script = new URL('../scripts/auth-relink-plan.mjs', import.meta.url).pathname;
const out = execFileSync('node', [script, '--old', oldFile, '--new', newFile], { encoding: 'utf8' });
check('CLI dry run prints plan + SQL, writes nothing',
  out.includes('"dry_run": true') && out.includes('begin;')
  && !existsSync(join(dir, 'plan.json')));
const fails = (args) => {
  try { execFileSync('node', [script, ...args], { encoding: 'utf8', stdio: 'pipe' }); return false; }
  catch { return true; }
};
check('CLI refuses prod-looking target without --confirm-scratch',
  fails(['--old', oldFile, '--new', newFile, '--target', 'production']));
check('CLI refuses writing files without --confirm-scratch',
  fails(['--old', oldFile, '--new', newFile, '--sql-out', join(dir, 'r.sql')]));
execFileSync('node', [script, '--old', oldFile, '--new', newFile,
  '--confirm-scratch', '--out', join(dir, 'plan.json'),
  '--sql-out', join(dir, 'r.sql')], { encoding: 'utf8' });
check('CLI writes plan + SQL with --confirm-scratch',
  existsSync(join(dir, 'plan.json')) && existsSync(join(dir, 'r.sql')));
const secretFile = join(dir, 'secret.json');
writeFileSync(secretFile, JSON.stringify([{ id: id(1), email: 'a@b.co', note: 'service_role' }]));
check('CLI refuses service-role material in input',
  fails(['--old', secretFile, '--new', newFile, '--confirm-scratch']));

console.log(`\n${passed} checks passed`);
