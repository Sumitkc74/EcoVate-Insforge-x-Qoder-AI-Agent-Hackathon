// Cross-account isolation checks (staging only, never production).
//
// Two staging accounts: A owns a seeded scan, B must not see,
// open, or delete any of it through History, Dashboard, or the
// signed image proxy. Non-destructive when isolation holds: the
// only write attempted is B deleting A's scan, which must 404,
// after which A must still have it.
//
// When the staging Supabase env below is also set, live mode adds
// direct PostgREST/RLS checks: as B, public.users must return at
// most B's own row (no other users' emails) and public.scans must
// not contain A's scan; with only the anon key, both tables must
// return empty or 401.
//
// Modes:
//   default (dry-run)  prints the plan and which env vars are
//                      present/missing, makes NO network calls,
//                      exits 0. CI=true alone stays dry-run.
//   --live             runs the checks; missing fixtures FAIL.
//   ECOVATE_STAGING_REQUIRED=1
//                      same as --live (required semantics: missing
//                      fixtures FAIL instead of skipping).
//
// Fixtures (same names as tests/staging-regression.mjs):
//   ECOVATE_STAGING_URL   staging base URL
//   ECOVATE_TOKEN_A       bearer token for account A (scan owner)
//   ECOVATE_TOKEN_B       bearer token for account B
//   ECOVATE_SCAN_ID       seeded scan owned by A (with a photo)
//   ECOVATE_PHOTO_URL     optional; defaults to the signed
//                         image_url A gets from /api/history
//   ECOVATE_COOKIE_A/B    optional session cookies. The image
//                         proxy proves ownership by cookie, not
//                         bearer token, so the owner-opens-photo
//                         check only runs when ECOVATE_COOKIE_A
//                         is set; B-blocked and anon-blocked run
//                         either way.
//   ECOVATE_STAGING_SUPABASE_URL
//                         optional; staging Supabase project URL
//                         (https://<ref>.supabase.co, no path).
//                         Enables the direct RLS checks together
//                         with the anon key below.
//   ECOVATE_STAGING_SUPABASE_ANON_KEY
//                         optional; that project's anon key.
// Plus the staging guard: ECOVATE_STAGING_HOSTS allowlist and
// ECOVATE_STAGING_CONFIRM=staging (tests/staging-guard.mjs). The
// allowlist must include every host contacted: the staging app,
// the photo URL host if different, and the staging Supabase host.
// Tokens are only ever sent to allowlisted hosts, and token/key
// values (and any emails returned) are never printed.
//
// Extra safety, all checked before any request: the production
// app host and production Supabase host are refused even if
// allowlisted, targets must be https (localhost excepted, so
// tokens never cross the network in clear text), A and B tokens
// must differ, requests time out after 30s and never follow
// redirects (a redirect could carry credentials to a host that
// was never allowlisted), and the B-deletes-A-scan attempt only
// runs once A is confirmed to own the scan and B is confirmed
// not to — if the fixtures point at B's own scan, the script
// fails instead of deleting it. Dry-run prints these as
// warnings (no network, still exits 0) so a misconfiguration is
// visible before a live run.
//
// Setup: docs/staging-isolation.md.
import { assertStagingTarget } from './staging-guard.mjs';

const args = process.argv.slice(2);
const unknown = args.filter((a) => !['--live', '--dry-run', '--help', '-h'].includes(a));
if (unknown.length > 0 || (args.includes('--live') && args.includes('--dry-run'))) {
  console.error('usage: node tests/cross-account-isolation.mjs [--live | --dry-run]');
  process.exit(2);
}
if (args.includes('--help') || args.includes('-h')) {
  console.log('usage: node tests/cross-account-isolation.mjs [--live | --dry-run]');
  console.log('default is dry-run (plan only, no network); --live or ECOVATE_STAGING_REQUIRED=1 runs the checks.');
  process.exit(0);
}

const required = process.env.ECOVATE_STAGING_REQUIRED === '1';
const live = args.includes('--live') || required;

const REQUIRED_ENV = [
  'ECOVATE_STAGING_URL',
  'ECOVATE_TOKEN_A',
  'ECOVATE_TOKEN_B',
  'ECOVATE_SCAN_ID',
  'ECOVATE_STAGING_HOSTS',
  'ECOVATE_STAGING_CONFIRM',
];
const OPTIONAL_ENV = [
  'ECOVATE_PHOTO_URL',
  'ECOVATE_COOKIE_A',
  'ECOVATE_COOKIE_B',
  'ECOVATE_STAGING_SUPABASE_URL',
  'ECOVATE_STAGING_SUPABASE_ANON_KEY',
];
const present = (name) => Boolean(process.env[name]);
const missing = REQUIRED_ENV.filter((name) => !present(name));
const rlsConfigured = present('ECOVATE_STAGING_SUPABASE_URL') && present('ECOVATE_STAGING_SUPABASE_ANON_KEY');
const rlsPartial = present('ECOVATE_STAGING_SUPABASE_URL') !== present('ECOVATE_STAGING_SUPABASE_ANON_KEY');

// Production is refused outright, allowlist or not (same rule as
// scripts/concurrency-staging.mjs / validate-db-config.mjs).
const PROD_HOSTS = new Set([
  'ecovate.sumitkc74.com.np',
  'bbjyzqowxnanwpplxogl.supabase.co', // production Supabase project
]);
const allowlist = (process.env.ECOVATE_STAGING_HOSTS || '')
  .split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);

/**
 * Offline configuration checks (no network, no values printed —
 * hostnames only, never a full URL: the photo URL carries a
 * signature). Returns warning strings; in live mode any warning
 * aborts before the first request.
 */
function preflightWarnings() {
  const warnings = [];
  const checkUrl = (name, { originOnly = false } = {}) => {
    const value = process.env[name];
    if (!value) return;
    let url;
    try { url = new URL(value); } catch {
      warnings.push(`${name} is not a valid URL`);
      return;
    }
    const host = url.hostname.toLowerCase();
    if (PROD_HOSTS.has(host)) {
      warnings.push(`${name} points at production host ${host} - refused even if allowlisted`);
    }
    const local = host === 'localhost' || host === '127.0.0.1';
    if (url.protocol !== 'https:' && !local) {
      warnings.push(`${name} is not https - tokens would cross the network in clear text`);
    }
    if (originOnly && (url.pathname !== '/' || url.search)) {
      warnings.push(`${name} must be an origin only (https://<ref>.supabase.co, no path/query)`);
    }
    if (allowlist.length > 0 && !allowlist.includes(host)) {
      warnings.push(`${name} host ${host} is not in ECOVATE_STAGING_HOSTS`);
    }
  };
  checkUrl('ECOVATE_STAGING_URL');
  checkUrl('ECOVATE_STAGING_SUPABASE_URL', { originOnly: true });
  if (present('ECOVATE_PHOTO_URL') && !process.env.ECOVATE_PHOTO_URL.startsWith('/')) {
    checkUrl('ECOVATE_PHOTO_URL');
  }
  if (present('ECOVATE_TOKEN_A') && process.env.ECOVATE_TOKEN_A === process.env.ECOVATE_TOKEN_B) {
    warnings.push('ECOVATE_TOKEN_A and ECOVATE_TOKEN_B are identical - two different accounts are required');
  }
  if (rlsPartial) {
    warnings.push('set both ECOVATE_STAGING_SUPABASE_URL and ECOVATE_STAGING_SUPABASE_ANON_KEY, or neither');
  }
  return warnings;
}
const warnings = preflightWarnings();

function printPlan() {
  console.log('cross-account isolation plan (staging only, never production):');
  console.log('  1. History: A sees the seeded scan; B history/actions exclude it');
  console.log('  2. Dashboard: A and B are different accounts; B recent lists exclude A scan');
  if (rlsConfigured) {
    console.log('  3. Direct Supabase RLS: as B, users returns at most B own row, scans and');
    console.log('     user_actions exclude A scan; anon key only, users/scans/user_actions');
    console.log('     return empty or 401/403 and rate_limit_buckets is empty/denied/hidden');
  } else if (rlsPartial) {
    console.log('  3. Direct Supabase RLS: MISCONFIGURED - set both ECOVATE_STAGING_SUPABASE_URL');
    console.log('     and ECOVATE_STAGING_SUPABASE_ANON_KEY, or neither (live mode fails)');
  } else {
    console.log('  3. Direct Supabase RLS: skipped (set ECOVATE_STAGING_SUPABASE_URL and');
    console.log('     ECOVATE_STAGING_SUPABASE_ANON_KEY to enable)');
  }
  console.log('  4. Photo: A signed photo URL blocked for B and anon (404)');
  console.log(present('ECOVATE_COOKIE_A')
    ? '     plus: photo opens for the owner session (ECOVATE_COOKIE_A set)'
    : '     owner-opens-photo skipped (set ECOVATE_COOKIE_A; proxy is cookie-session based)');
  console.log('  5. Write isolation: B deleting A scan is refused (404) and A scan survives');
  console.log('env (values never printed):');
  for (const name of REQUIRED_ENV) {
    let note = '';
    if (name === 'ECOVATE_STAGING_CONFIRM' && present(name) && process.env[name] !== 'staging') {
      note = " (set, but not 'staging' - live mode would refuse)";
    }
    console.log(`  ${present(name) ? 'present' : 'missing'}  ${name} (required for live)${note}`);
  }
  for (const name of OPTIONAL_ENV) {
    console.log(`  ${present(name) ? 'present' : 'missing'}  ${name} (optional)`);
  }
  for (const warning of warnings) {
    console.log(`  warning - ${warning} (live mode would refuse before any request)`);
  }
}

if (!live) {
  printPlan();
  console.log('live checks skipped: dry-run is the default and no network calls were made.');
  console.log('run live with: node tests/cross-account-isolation.mjs --live');
  console.log('(or set ECOVATE_STAGING_REQUIRED=1; CI=true alone does not force a live run)');
  process.exit(0);
}

if (missing.length > 0) {
  console.error(`FAIL - cross-account isolation fixtures missing: ${missing.join(', ')}`);
  console.error(required
    ? 'ECOVATE_STAGING_REQUIRED=1 requires all fixtures; see docs/staging-isolation.md'
    : '--live requires all fixtures; see docs/staging-isolation.md');
  process.exit(1);
}

if (warnings.length > 0) {
  for (const warning of warnings) console.error(`FAIL - ${warning}`);
  console.error('refusing to run live with this configuration; no requests were made');
  process.exit(1);
}

const base = process.env.ECOVATE_STAGING_URL.replace(/\/$/, '');
assertStagingTarget(base, 'staging target');
const scanId = process.env.ECOVATE_SCAN_ID;
const headers = (token, cookie) => ({
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
  ...(cookie ? { Cookie: cookie } : {}),
});
const headersA = headers(process.env.ECOVATE_TOKEN_A, process.env.ECOVATE_COOKIE_A);
const headersB = headers(process.env.ECOVATE_TOKEN_B, process.env.ECOVATE_COOKIE_B);

let ran = 0;
let failures = 0;
function expect(name, cond) {
  ran += 1;
  if (!cond) {
    failures += 1;
    console.error(`FAIL - ${name}`);
  } else {
    console.log(`ok - ${name}`);
  }
}
// Every request: 30s timeout, redirects never followed (the
// expected status must come from the allowlisted host itself,
// and credentials must not be forwarded elsewhere). A network
// error becomes status 0 so it is reported as a failed
// assertion with a summary, not an unhandled stack trace.
async function safeFetch(url, options = {}) {
  try {
    return await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(30000), ...options });
  } catch {
    return null;
  }
}
async function getJson(path, hdrs) {
  const res = await safeFetch(`${base}${path}`, { headers: hdrs });
  if (!res) return { status: 0, body: {} };
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}
const idsOf = (rows) => (Array.isArray(rows) ? rows.map((r) => r?.id) : []);

// --- History: A sees the seeded scan, B never does. Paged at the
// route max (50); the seeded scan must be in A's first page, so
// seed it recently on a quiet staging account.
const historyA = await getJson('/api/history?limit=50', headersA);
expect('A history loads', historyA.status === 200);
const scanA = (historyA.body.scans || []).find((s) => s.id === scanId);
expect('A history contains own seeded scan', Boolean(scanA));

const historyB = await getJson('/api/history?limit=50', headersB);
expect('B history loads', historyB.status === 200);
expect('B history does not contain A scan', !idsOf(historyB.body.scans).includes(scanId));
expect(
  'B history actions do not reference A scan',
  !(historyB.body.actions || []).some((a) => a.scan_id === scanId),
);

// --- Dashboard: distinct profiles, B's recent lists exclude A.
const dashA = await getJson('/api/dashboard', headersA);
const dashB = await getJson('/api/dashboard', headersB);
expect('A dashboard loads', dashA.status === 200);
expect('B dashboard loads', dashB.status === 200);
expect(
  'dashboards are different accounts',
  Boolean(dashA.body.profile?.id) && dashA.body.profile.id !== dashB.body.profile?.id,
);
expect('B dashboard recentScans exclude A scan', !idsOf(dashB.body.recentScans).includes(scanId));
expect(
  'B dashboard recentActions do not reference A scan',
  !(dashB.body.recentActions || []).some((a) => a.scan_id === scanId),
);

// --- Direct Supabase RLS (PostgREST), bypassing the app API.
// The app routes use the service-role key, so only a direct query
// with B's own JWT (plus the anon key as apikey) proves the
// policies in docs/rls-fix.sql hold. Row contents and emails are
// never printed, only counts are checked.
if (rlsPartial) {
  expect('staging Supabase URL and anon key are set together', false);
} else if (!rlsConfigured) {
  console.log('skip - direct Supabase RLS checks (set ECOVATE_STAGING_SUPABASE_URL and ECOVATE_STAGING_SUPABASE_ANON_KEY)');
} else {
  const supabaseBase = process.env.ECOVATE_STAGING_SUPABASE_URL.replace(/\/$/, '');
  // B's token goes to this host too, so it must pass the same
  // staging allowlist as the app and photo hosts.
  assertStagingTarget(supabaseBase, 'staging Supabase URL');
  const anonKey = process.env.ECOVATE_STAGING_SUPABASE_ANON_KEY;
  const restAsB = {
    apikey: anonKey,
    Authorization: `Bearer ${process.env.ECOVATE_TOKEN_B}`,
  };
  // Anon means the anon key only: no user token anywhere.
  const restAsAnon = { apikey: anonKey, Authorization: `Bearer ${anonKey}` };
  async function restGet(path, hdrs) {
    const res = await safeFetch(`${supabaseBase}/rest/v1${path}`, { headers: hdrs });
    if (!res) return { status: 0, body: null };
    const body = await res.json().catch(() => null);
    return { status: res.status, body };
  }
  const profileAId = dashA.body.profile?.id;
  const profileBId = dashB.body.profile?.id;

  const usersB = await restGet('/users?select=id,email', restAsB);
  const userRowsB = Array.isArray(usersB.body) ? usersB.body : null;
  expect('RLS: B users query loads', usersB.status === 200 && userRowsB !== null);
  expect(
    'RLS: B sees at most own users row (no other users\' emails)',
    userRowsB !== null
      && userRowsB.length <= 1
      && !idsOf(userRowsB).includes(profileAId)
      && (!profileBId || userRowsB.every((r) => r?.id === profileBId)),
  );

  const scansB = await restGet('/scans?select=id,user_id', restAsB);
  const scanRowsB = Array.isArray(scansB.body) ? scansB.body : null;
  expect('RLS: B scans query loads', scansB.status === 200 && scanRowsB !== null);
  expect(
    'RLS: B scans do not contain A scan',
    scanRowsB !== null
      && !idsOf(scanRowsB).includes(scanId)
      && (!profileBId || scanRowsB.every((r) => r?.user_id === profileBId)),
  );

  // Targeted lookups too: the list queries above are subject to
  // PostgREST row limits, so ask for A's exact rows as B — RLS
  // must hide those specific rows, not just keep them off page 1.
  if (profileAId) {
    const userAAsB = await restGet(`/users?select=id&id=eq.${encodeURIComponent(profileAId)}`, restAsB);
    expect(
      'RLS: B cannot fetch A users row by id',
      userAAsB.status === 200 && Array.isArray(userAAsB.body) && userAAsB.body.length === 0,
    );
  }
  const scanAsB = await restGet(`/scans?select=id&id=eq.${encodeURIComponent(scanId)}`, restAsB);
  expect(
    'RLS: B cannot fetch A scan by id',
    scanAsB.status === 200 && Array.isArray(scanAsB.body) && scanAsB.body.length === 0,
  );

  // B must not reach A's saved-scan actions either: targeted
  // lookup by A's scan id (list queries are row-limited).
  const actionsAsB = await restGet(
    `/user_actions?select=id,scan_id&scan_id=eq.${encodeURIComponent(scanId)}`, restAsB);
  expect(
    'RLS: B cannot fetch A user_actions by scan id',
    actionsAsB.status === 200 && Array.isArray(actionsAsB.body) && actionsAsB.body.length === 0,
  );

  const emptyOr401 = ({ status, body }) =>
    status === 401 || status === 403
    || (status === 200 && Array.isArray(body) && body.length === 0);
  const usersAnon = await restGet('/users?select=id,email', restAsAnon);
  expect('RLS: anon users query is empty or 401/403', emptyOr401(usersAnon));
  const scansAnon = await restGet('/scans?select=id,user_id', restAsAnon);
  expect('RLS: anon scans query is empty or 401/403', emptyOr401(scansAnon));
  const actionsAnon = await restGet('/user_actions?select=id,scan_id', restAsAnon);
  expect('RLS: anon user_actions query is empty or 401/403', emptyOr401(actionsAnon));
  // Rate-limit buckets are server-only (0009 revokes anon), so
  // PostgREST may hide the table entirely (404). Any row at all
  // is a leak: bucket keys must never be anon-readable.
  const bucketsAnon = await restGet('/rate_limit_buckets?select=bucket_key', restAsAnon);
  expect(
    'RLS: anon rate_limit_buckets is empty, 401/403, or hidden (404)',
    bucketsAnon.status === 404 || emptyOr401(bucketsAnon),
  );
}

// --- Image: A's signed photo URL must not open for B or anon.
// A signature alone is a bearer link; the route also requires
// the owning session, and answers 404 (never 403) otherwise.
let photoUrl = process.env.ECOVATE_PHOTO_URL || scanA?.image_url || null;
if (photoUrl && photoUrl.startsWith('/')) photoUrl = `${base}${photoUrl}`;
if (!photoUrl) {
  expect('seeded scan has a photo URL to test', false);
} else {
  assertStagingTarget(photoUrl, 'photo URL');
  if (process.env.ECOVATE_COOKIE_A) {
    const owner = await safeFetch(photoUrl, { headers: headersA });
    expect('photo opens for owner session', owner?.status === 200);
  } else {
    // Without the owner check, a 404 below could also mean the
    // signed URL simply expired — say so instead of implying
    // the blocked result alone proves isolation.
    console.log('skip - photo opens for owner (set ECOVATE_COOKIE_A; without it, a blocked 404 could also be an expired signature)');
  }
  const other = await safeFetch(photoUrl, { headers: headersB });
  expect('photo blocked for second account (404)', other?.status === 404);
  const anon = await safeFetch(photoUrl);
  expect('photo blocked without a session (404)', anon?.status === 404);
}

// --- Write isolation: B cannot delete A's scan, and it survives.
// Only attempt the delete once ownership is established: if the
// fixtures were mixed up and the scan is actually B's, an
// unguarded attempt would really delete it.
const ownershipEstablished = Boolean(scanA)
  && !idsOf(historyB.body.scans).includes(scanId)
  && Boolean(dashA.body.profile?.id)
  && dashA.body.profile.id !== dashB.body.profile?.id;
if (!ownershipEstablished) {
  expect('delete attempt skipped: A ownership of seeded scan not established (fix fixtures first)', false);
} else {
  const del = await safeFetch(`${base}/api/history`, {
    method: 'DELETE',
    headers: headersB,
    body: JSON.stringify({ type: 'scan', id: scanId }),
  });
  expect('B deleting A scan is refused (404)', del?.status === 404);
  const historyAfter = await getJson('/api/history?limit=50', headersA);
  expect(
    'A scan survives B delete attempt',
    idsOf(historyAfter.body.scans).includes(scanId),
  );
}

console.log(`cross-account isolation done: ${ran} assertions, ${failures} failures`);
if (failures > 0) process.exitCode = 1;
