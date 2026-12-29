// Maintenance script checks (item 14): orphan selection is
// fail-safe, retention bounds match the in-app rules, argument
// parsing refuses ambiguous runs, and the script stays
// dry-run by default. No network: live modes are not invoked.
// Run: node tests/maintenance.test.mjs
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

let passed = 0;
const check = (name, cond) => { assert(cond, name); passed += 1; console.log(`ok - ${name}`); };
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

const {
  orphanCandidates, storageKeyFromUrl, parseArgs, retentionCutoff,
  RETENTION, ORPHAN_GRACE_DAYS, resolveTargetHost, isMissingObjectResponse,
  countFromResponse,
} = await import('../scripts/maintenance.mjs');

const now = Date.parse('2026-12-25T00:00:00Z');
const old = '2026-12-01T00:00:00Z'; // > grace period
const young = '2026-12-24T00:00:00Z'; // inside grace period
const files = [
  // True orphan: unreferenced, owner gone, old.
  { key: 'scans/gone-user/a.jpg', createdAt: old },
  { key: 'verifications/gone-user/b.jpg', createdAt: old },
  // Referenced by a row (guest migration leaves live photos
  // under the old folder): kept even though owner is gone.
  { key: 'scans/gone-user/live.jpg', createdAt: old },
  // Live owner's unreferenced file (in-flight upload): kept.
  { key: 'avatars/live-user/new.jpg', createdAt: old },
  // Inside the grace period: kept.
  { key: 'scans/gone-user/young.jpg', createdAt: young },
  // Unknown age: kept (fail safe).
  { key: 'scans/gone-user/unknown.jpg', createdAt: null },
  { key: 'scans/gone-user/bad-date.jpg', createdAt: 'not a date' },
  // Outside the known prefixes / malformed: never touched.
  { key: 'other/gone-user/x.jpg', createdAt: old },
  { key: 'scans/loose-file.jpg', createdAt: old },
];
const candidates = orphanCandidates(
  files,
  new Set(['scans/gone-user/live.jpg']),
  new Set(['live-user']),
  now,
);
check('orphans: only unreferenced + owner-gone + past grace',
  candidates.join(',') === 'scans/gone-user/a.jpg,verifications/gone-user/b.jpg');
check('grace period is 7 days', ORPHAN_GRACE_DAYS === 7);

check('storage key from public URL',
  storageKeyFromUrl('https://x.supabase.co/storage/v1/object/public/user-uploads/scans/u1/a.jpg')
    === 'scans/u1/a.jpg');
check('storage key from proxy URL, query stripped',
  storageKeyFromUrl('/api/image?key=avatars%2Fu1%2Fb.jpg&exp=1') === 'avatars/u1/b.jpg');
check('external avatar URL has no storage key',
  storageKeyFromUrl('https://lh3.googleusercontent.com/photo.jpg') === null);
check('null/empty URL has no storage key',
  storageKeyFromUrl(null) === null && storageKeyFromUrl('') === null);

check('retention bounds match in-app rules (90/30/30/180/7)',
  RETENTION.map((r) => `${r.table}:${r.days}`).join(',') ===
  'ai_metrics:90,alert_events:30,usage_attempts:30,diy_idea_cache:180,provider_circuit:7');
check('retention never touches user content',
  RETENTION.every((r) => !['users', 'scans', 'user_actions'].includes(r.table)));
check('cutoff math', retentionCutoff(now, 30) === '2026-11-25T00:00:00.000Z');

check('default mode is dry-run plan', parseArgs([]).mode === 'plan');
check('one live mode at a time', Boolean(parseArgs(['--report', '--apply']).error));
check('unknown argument refused', Boolean(parseArgs(['--force']).error));
check('target alias production resolves to exact prod host',
  resolveTargetHost('production') === 'bbjyzqowxnanwpplxogl.supabase.co');
check('target alias staging resolves to exact staging host',
  resolveTargetHost(' Staging ') === 'ppdtwqmpnrvstnksmdkb.supabase.co');
check('explicit host target passes through, unknown stays refused',
  resolveTargetHost('bbjyzqowxnanwpplxogl.supabase.co') ===
    'bbjyzqowxnanwpplxogl.supabase.co' &&
  resolveTargetHost('prod') === 'prod');

check('missing table 404 (PGRST205) tolerated for rate_limit_buckets',
  isMissingObjectResponse(404, { code: 'PGRST205', message: "Could not find the table 'public.rate_limit_buckets'" }));
check('missing prune RPC 404 (PGRST202) tolerated',
  isMissingObjectResponse(404, { code: 'PGRST202', message: 'Could not find the function public.prune_rate_limit_buckets' }));
check('bare 404 without missing-object body stays a hard failure',
  !isMissingObjectResponse(404, null) && !isMissingObjectResponse(404, { message: 'not found' }));
check('non-404 errors never tolerated as missing',
  !isMissingObjectResponse(500, { code: 'PGRST205' }) &&
  !isMissingObjectResponse(401, { code: 'PGRST205' }));

check('count: 206 partial content carries exact total (limit=1, >1 match)',
  countFromResponse(206, '0-0/42') === 42);
check('count: 200 carries exact total, including zero',
  countFromResponse(200, '0-0/1') === 1 && countFromResponse(200, '*/0') === 0);
check('count: error status or missing total yields null',
  countFromResponse(401, '0-0/42') === null &&
  countFromResponse(206, '0-0/*') === null &&
  countFromResponse(206, null) === null);

check('limit bounds enforced',
  Boolean(parseArgs(['--limit=0']).error) &&
  Boolean(parseArgs(['--limit=1001']).error) &&
  parseArgs(['--apply', '--limit=50']).limit === 50);

// Wiring: live modes demand the explicit target + confirm, the
// rate-limit prune uses the existing RPC, and drift detection
// runs the three offline verifiers.
{
  const script = read('scripts/maintenance.mjs');
  check('live guard: explicit target + confirm required',
    script.includes('ECOVATE_MAINTENANCE_TARGET') &&
    script.includes('ECOVATE_MAINTENANCE_CONFIRM'));
  check('rate-limit buckets pruned via existing RPC',
    script.includes('/rest/v1/rpc/prune_rate_limit_buckets'));
  check('missing 0009 warns and continues, other errors abort',
    script.includes('migration 0009 not run') &&
    script.includes('if (!err.missingObject) throw err;'));
  check('drift check runs all offline verifiers',
    script.includes('verify-migrations.mjs') &&
    script.includes('verify-migrations-0008-0014.mjs') &&
    script.includes('validate-db-config.mjs'));
  const docs = read('docs/maintenance.md');
  check('maintenance doc covers schedule + backup-first',
    docs.includes('maintenance.mjs --report') && /backup/i.test(docs));
}

console.log(`\nmaintenance tests: ${passed} passed`);
