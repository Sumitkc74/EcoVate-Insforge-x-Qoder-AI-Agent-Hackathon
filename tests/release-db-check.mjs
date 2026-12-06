// Release gate: verify the unique completed-verification index
// exists and no duplicate completed records would block creating
// it. Needs DATABASE_URL (Postgres) and psql on PATH in CI.
// Fails (exit 1) when DATABASE_URL is missing in CI.
import { execFileSync } from 'node:child_process';
const url = process.env.DATABASE_URL;
if (!url) {
  if (process.env.CI === 'true') { console.error('FAIL - DATABASE_URL missing'); process.exit(1); }
  console.log('release db check skipped: set DATABASE_URL');
  process.exit(0);
}
function query(sql) {
  return execFileSync('psql', [url, '-t', '-A', '-c', sql], { encoding: 'utf8' }).trim();
}
const index = query("SELECT count(*) FROM pg_indexes WHERE indexname='user_actions_one_completed'");
if (index !== '1') { console.error('FAIL - user_actions_one_completed index missing'); process.exit(1); }
console.log('ok - unique completed-verification index exists');
const dupes = query("SELECT count(*) FROM (SELECT user_id, scan_id FROM public.user_actions WHERE action_type='diy_completed' GROUP BY user_id, scan_id HAVING count(*) > 1) d");
if (dupes !== '0') { console.error(`FAIL - ${dupes} duplicate completed records`); process.exit(1); }
console.log('ok - no duplicate completed records');
