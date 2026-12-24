// Cross-account isolation checks (staging only, never production).
//
// Two staging accounts: A owns a seeded scan, B must not see,
// open, or delete any of it through History, Dashboard, or the
// signed image proxy. Non-destructive when isolation holds: the
// only write attempted is B deleting A's scan, which must 404,
// after which A must still have it.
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
// Plus the staging guard: ECOVATE_STAGING_HOSTS allowlist and
// ECOVATE_STAGING_CONFIRM=staging (tests/staging-guard.mjs).
// Tokens are only ever sent to allowlisted hosts.
//
// Locally, missing fixtures skip with exit 0. In CI
// (CI=true or ECOVATE_STAGING_REQUIRED=1) missing fixtures FAIL.
import { assertStagingTarget } from './staging-guard.mjs';

const required = process.env.CI === 'true' || process.env.ECOVATE_STAGING_REQUIRED === '1';
const fixtures = {
  ECOVATE_STAGING_URL: process.env.ECOVATE_STAGING_URL,
  ECOVATE_TOKEN_A: process.env.ECOVATE_TOKEN_A,
  ECOVATE_TOKEN_B: process.env.ECOVATE_TOKEN_B,
  ECOVATE_SCAN_ID: process.env.ECOVATE_SCAN_ID,
};
const missing = Object.entries(fixtures).filter(([, v]) => !v).map(([k]) => k);
if (missing.length > 0) {
  const msg = `cross-account isolation fixtures missing: ${missing.join(', ')}`;
  if (required) {
    console.error(`FAIL - ${msg}`);
    process.exit(1);
  }
  console.log(`cross-account isolation skipped: ${msg}`);
  process.exit(0);
}

const base = fixtures.ECOVATE_STAGING_URL.replace(/\/$/, '');
assertStagingTarget(base, 'staging target');
const scanId = fixtures.ECOVATE_SCAN_ID;
const headers = (token, cookie) => ({
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
  ...(cookie ? { Cookie: cookie } : {}),
});
const headersA = headers(fixtures.ECOVATE_TOKEN_A, process.env.ECOVATE_COOKIE_A);
const headersB = headers(fixtures.ECOVATE_TOKEN_B, process.env.ECOVATE_COOKIE_B);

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
async function getJson(path, hdrs) {
  const res = await fetch(`${base}${path}`, { headers: hdrs });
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
    const owner = await fetch(photoUrl, { headers: headersA });
    expect('photo opens for owner session', owner.status === 200);
  } else {
    console.log('skip - photo opens for owner (set ECOVATE_COOKIE_A; image proxy is cookie-session based)');
  }
  const other = await fetch(photoUrl, { headers: headersB });
  expect('photo blocked for second account (404)', other.status === 404);
  const anon = await fetch(photoUrl);
  expect('photo blocked without a session (404)', anon.status === 404);
}

// --- Write isolation: B cannot delete A's scan, and it survives.
const del = await fetch(`${base}/api/history`, {
  method: 'DELETE',
  headers: headersB,
  body: JSON.stringify({ type: 'scan', id: scanId }),
});
expect('B deleting A scan is refused (404)', del.status === 404);
const historyAfter = await getJson('/api/history?limit=50', headersA);
expect(
  'A scan survives B delete attempt',
  idsOf(historyAfter.body.scans).includes(scanId),
);

console.log(`cross-account isolation done: ${ran} assertions, ${failures} failures`);
if (failures > 0) process.exitCode = 1;
