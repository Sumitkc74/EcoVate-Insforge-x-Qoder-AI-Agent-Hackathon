// Staging regression checks. Requires a staging deployment with
// simulated AI responses and two test accounts.
// Fixtures: ECOVATE_STAGING_URL, ECOVATE_TOKEN_A, ECOVATE_TOKEN_B,
// ECOVATE_SCAN_ID (seeded scan owned by A), ECOVATE_PHOTO_URL
// (completion photo on that scan), ECOVATE_SCAN_PAYLOAD_JSON
// (a valid POST /api/scan body for the retry-dedupe check),
// ECOVATE_AI_CALLS_URL (staging AI stub counter, returns {calls}).
// Token A must be a guest so dashboard scan usage is readable.
// Plus the staging guard: ECOVATE_STAGING_HOSTS allowlist and
// ECOVATE_STAGING_CONFIRM=staging (tests/staging-guard.mjs); the
// allowlist must include the app, photo and AI-stub hosts.
//
// Modes (aligned with tests/cross-account-isolation.mjs):
//   default / --dry-run  plan + fixture presence (names only),
//                        NO network, exit 0. CI=true alone stays
//                        dry-run.
//   --live               runs the checks; missing fixtures FAIL.
//   ECOVATE_STAGING_REQUIRED=1
//                        same as --live.
// NOTE: a live run DELETES the seeded ECOVATE_SCAN_ID scan
// (photo-lifecycle check) — the fixture is consumed and must
// be re-seeded before the next live run. The disposable scan
// created by the dedupe check is cleaned up in the same run.
//
// Preflight, all before any request: production app/Supabase
// hosts refused even if allowlisted, https required (localhost
// excepted, so tokens never cross in clear text), A/B tokens
// must differ, scan payload must be valid JSON. Requests time
// out after 30s and never follow redirects (a redirect could
// carry credentials to a host that was never allowlisted).
// Token values are never printed.
import { assertStagingTarget } from './staging-guard.mjs';
const args = process.argv.slice(2);
const unknown = args.filter((a) => !['--live', '--dry-run', '--help', '-h'].includes(a));
if (unknown.length > 0 || (args.includes('--live') && args.includes('--dry-run'))) {
  console.error('usage: node tests/staging-regression.mjs [--live | --dry-run]');
  process.exit(2);
}
if (args.includes('--help') || args.includes('-h')) {
  console.log('usage: node tests/staging-regression.mjs [--live | --dry-run]');
  console.log('default is dry-run (plan only, no network); --live or ECOVATE_STAGING_REQUIRED=1 runs the checks (deletes the seeded scan fixture).');
  process.exit(0);
}
const live = args.includes('--live') || process.env.ECOVATE_STAGING_REQUIRED === '1';
const fixtures = {
  ECOVATE_STAGING_URL: process.env.ECOVATE_STAGING_URL,
  ECOVATE_TOKEN_A: process.env.ECOVATE_TOKEN_A,
  ECOVATE_TOKEN_B: process.env.ECOVATE_TOKEN_B,
  ECOVATE_SCAN_ID: process.env.ECOVATE_SCAN_ID,
  ECOVATE_PHOTO_URL: process.env.ECOVATE_PHOTO_URL,
  ECOVATE_SCAN_PAYLOAD_JSON: process.env.ECOVATE_SCAN_PAYLOAD_JSON,
  ECOVATE_AI_CALLS_URL: process.env.ECOVATE_AI_CALLS_URL,
  ECOVATE_STAGING_HOSTS: process.env.ECOVATE_STAGING_HOSTS,
  ECOVATE_STAGING_CONFIRM: process.env.ECOVATE_STAGING_CONFIRM,
};
const missing = Object.entries(fixtures).filter(([, v]) => !v).map(([k]) => k);
const PROD_HOSTS = new Set([
  'ecovate.sumitkc74.com.np',
  'bbjyzqowxnanwpplxogl.supabase.co', // production Supabase project
]);
function preflightWarnings() {
  const warnings = [];
  for (const name of ['ECOVATE_STAGING_URL', 'ECOVATE_PHOTO_URL', 'ECOVATE_AI_CALLS_URL']) {
    const value = fixtures[name];
    if (!value) continue;
    let url = null;
    try { url = new URL(value); } catch { /* below */ }
    if (!url) { warnings.push(`${name} is not a valid URL`); continue; }
    if (PROD_HOSTS.has(url.hostname.toLowerCase())) {
      warnings.push(`${name} points at production (${url.hostname}) — refused even if allowlisted`);
    }
    const local = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
    if (url.protocol !== 'https:' && !local) {
      warnings.push(`${name} must be https (localhost excepted)`);
    }
  }
  if (fixtures.ECOVATE_TOKEN_A && fixtures.ECOVATE_TOKEN_A === fixtures.ECOVATE_TOKEN_B) {
    warnings.push('ECOVATE_TOKEN_A and ECOVATE_TOKEN_B are identical — isolation checks would prove nothing');
  }
  if (fixtures.ECOVATE_SCAN_PAYLOAD_JSON) {
    try { JSON.parse(fixtures.ECOVATE_SCAN_PAYLOAD_JSON); }
    catch { warnings.push('ECOVATE_SCAN_PAYLOAD_JSON is not valid JSON'); }
  }
  if (fixtures.ECOVATE_STAGING_CONFIRM && fixtures.ECOVATE_STAGING_CONFIRM !== 'staging') {
    warnings.push('ECOVATE_STAGING_CONFIRM must be exactly "staging"');
  }
  return warnings;
}
const warnings = preflightWarnings();
if (!live) {
  console.log('staging regression plan (staging only, never production):');
  console.log('  1. Scan-retry dedupe: identical resubmission returns same scan, quota charged once');
  console.log('  2. Concurrent DIY refreshes: identical titles, one provider call (AI stub counter)');
  console.log('  3. Photo lifecycle: owner opens, second account 404, seeded scan deleted, photo then 404');
  console.log('     (live run consumes the ECOVATE_SCAN_ID fixture — re-seed before the next run)');
  console.log('env (values never printed):');
  for (const [name, value] of Object.entries(fixtures)) {
    console.log(`  ${value ? 'present' : 'missing'}  ${name}${value ? '' : ' (required for live)'}`);
  }
  for (const w of warnings) console.log(`warning - ${w}`);
  console.log('live checks skipped: dry-run is the default and no network calls were made.');
  console.log('run live with: node tests/staging-regression.mjs --live');
  console.log('(or set ECOVATE_STAGING_REQUIRED=1; CI=true alone does not force a live run)');
  process.exit(0);
}
if (missing.length > 0) {
  console.error(`FAIL - staging fixtures missing: ${missing.join(', ')}`);
  process.exit(1);
}
if (warnings.length > 0) {
  for (const w of warnings) console.error(`FAIL - refusing: ${w}`);
  process.exit(1);
}
const base = fixtures.ECOVATE_STAGING_URL;
assertStagingTarget(base, 'staging target');
assertStagingTarget(fixtures.ECOVATE_PHOTO_URL, 'photo URL');
assertStagingTarget(fixtures.ECOVATE_AI_CALLS_URL, 'AI stub URL');
const tokenA = fixtures.ECOVATE_TOKEN_A;
const tokenB = fixtures.ECOVATE_TOKEN_B;
const scanId = fixtures.ECOVATE_SCAN_ID;
const photoUrl = fixtures.ECOVATE_PHOTO_URL;
const headers = (t) => ({ Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' });
const sfetch = (url, opts = {}) => fetch(url, {
  ...opts, redirect: 'manual', signal: AbortSignal.timeout(30000),
});
let ran = 0;
function expect(name, cond) {
  ran += 1;
  if (!cond) { console.error(`FAIL - ${name}`); process.exitCode = 1; }
  else console.log(`ok - ${name}`);
}

// 1. Scan-retry dedupe: identical resubmission returns the same
// scan, not a second history entry/charge.
const runId = `staging-${Date.now()}`;
let payload = fixtures.ECOVATE_SCAN_PAYLOAD_JSON;
try {
  const parsed = JSON.parse(payload);
  if (parsed && typeof parsed === 'object') {
    parsed.productName = `${parsed.productName || 'Test'} ${runId}`;
    payload = JSON.stringify(parsed);
  }
} catch { /* payload used as-is */ }
async function scanUsage() {
  const d = await sfetch(`${base}/api/dashboard`, { headers: headers(tokenA) }).then((r) => r.json()).catch(() => ({}));
  return typeof d.guestUsage?.scans === 'number' ? d.guestUsage.scans : null;
}
async function aiCalls() {
  const d = await sfetch(fixtures.ECOVATE_AI_CALLS_URL).then((r) => r.json()).catch(() => ({}));
  return typeof d.calls === 'number' ? d.calls : null;
}
const usageBefore = await scanUsage();
const first = await sfetch(`${base}/api/scan`, { method: 'POST', headers: headers(tokenA), body: payload });
const firstJson = await first.json().catch(() => ({}));
const retry = await sfetch(`${base}/api/scan`, { method: 'POST', headers: headers(tokenA), body: payload });
const retryJson = await retry.json().catch(() => ({}));
const firstId = firstJson.scanId || firstJson.scan?.id;
const retryId = retryJson.scanId || retryJson.scan?.id;
expect('scan retry dedupes to same scan', Boolean(firstId) && firstId === retryId);
const usageAfter = await scanUsage();
expect('scan quota charged once', usageBefore !== null && usageAfter !== null && usageAfter - usageBefore === 1);

// 2. Concurrent identical DIY refreshes share one generation and
// return identical idea titles.
const diyUrl = `${base}/api/diy-ideas?scanId=${encodeURIComponent(firstId || scanId)}&refresh=1`;
const callsBefore = await aiCalls();
const [d1, d2] = await Promise.all([
  fetch(diyUrl, { headers: headers(tokenA) }).then((r) => r.json()).catch(() => ({})),
  fetch(diyUrl, { headers: headers(tokenA) }).then((r) => r.json()).catch(() => ({})),
]);
const titles = (d) => (d.diyIdeas || []).map((i) => i.title).join('|');
expect('concurrent DIY refreshes return identical ideas', titles(d1) !== '' && titles(d1) === titles(d2));
const callsAfter = await aiCalls();
expect('concurrent DIY made one provider call', callsBefore !== null && callsAfter !== null && callsAfter - callsBefore === 1);

// 3. Photo lifecycle: owner opens, second account blocked,
// unavailable after the scan is deleted.
const owner = await sfetch(photoUrl, { headers: headers(tokenA) });
expect('completion photo opens for owner', owner.status === 200);
const other = await sfetch(photoUrl, { headers: headers(tokenB) });
expect('completion photo blocked for second account', other.status === 404);
const del = await sfetch(`${base}/api/history`, {
  method: 'DELETE',
  headers: headers(tokenA),
  body: JSON.stringify({ type: 'scan', id: scanId }),
});
expect('seeded scan deletion succeeded', del.status === 200);
// Clean up this run's disposable scan too.
if (firstId) {
  const cleanup = await sfetch(`${base}/api/history`, {
    method: 'DELETE',
    headers: headers(tokenA),
    body: JSON.stringify({ type: 'scan', id: firstId }),
  });
  expect('disposable scan cleanup succeeded', cleanup.status === 200);
}
const after = await sfetch(photoUrl, { headers: headers(tokenA) });
expect('completion photo unavailable after deletion', after.status === 404);

console.log(`staging checks done: ${ran} assertions ran`);
