// Staging regression checks. Requires a staging deployment with
// simulated AI responses and two test accounts.
// Fixtures: ECOVATE_STAGING_URL, ECOVATE_TOKEN_A, ECOVATE_TOKEN_B,
// ECOVATE_SCAN_ID (seeded scan owned by A), ECOVATE_PHOTO_URL
// (completion photo on that scan), ECOVATE_SCAN_PAYLOAD_JSON
// (a valid POST /api/scan body for the retry-dedupe check),
// ECOVATE_AI_CALLS_URL (staging AI stub counter, returns {calls}).
// Token A must be a guest so dashboard scan usage is readable.
// Locally, missing fixtures skip with exit 0. In CI
// (CI=true or ECOVATE_STAGING_REQUIRED=1) missing fixtures FAIL.
const required = process.env.CI === 'true' || process.env.ECOVATE_STAGING_REQUIRED === '1';
const fixtures = {
  ECOVATE_STAGING_URL: process.env.ECOVATE_STAGING_URL,
  ECOVATE_TOKEN_A: process.env.ECOVATE_TOKEN_A,
  ECOVATE_TOKEN_B: process.env.ECOVATE_TOKEN_B,
  ECOVATE_SCAN_ID: process.env.ECOVATE_SCAN_ID,
  ECOVATE_PHOTO_URL: process.env.ECOVATE_PHOTO_URL,
  ECOVATE_SCAN_PAYLOAD_JSON: process.env.ECOVATE_SCAN_PAYLOAD_JSON,
  ECOVATE_AI_CALLS_URL: process.env.ECOVATE_AI_CALLS_URL,
};
const missing = Object.entries(fixtures).filter(([, v]) => !v).map(([k]) => k);
if (missing.length > 0) {
  const msg = `staging fixtures missing: ${missing.join(', ')}`;
  if (required) {
    console.error(`FAIL - ${msg}`);
    process.exit(1);
  }
  console.log(`staging regression skipped: ${msg}`);
  process.exit(0);
}
const base = fixtures.ECOVATE_STAGING_URL;
// Refuse production: known live host, or any host not explicitly
// confirmed as staging.
const PROD_HOSTS = ['ecovate-insforge-x-qoder-ai-agent-hackathon-sumit-70ea.vercel.app'];
let host = '';
try { host = new URL(base).hostname; } catch { /* handled below */ }
if (!host || PROD_HOSTS.includes(host) || process.env.ECOVATE_STAGING_CONFIRM !== 'staging') {
  console.error('FAIL - refusing to run: set ECOVATE_STAGING_CONFIRM=staging and point ECOVATE_STAGING_URL at staging, never production');
  process.exit(1);
}
const tokenA = fixtures.ECOVATE_TOKEN_A;
const tokenB = fixtures.ECOVATE_TOKEN_B;
const scanId = fixtures.ECOVATE_SCAN_ID;
const photoUrl = fixtures.ECOVATE_PHOTO_URL;
const headers = (t) => ({ Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' });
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
  const d = await fetch(`${base}/api/dashboard`, { headers: headers(tokenA) }).then((r) => r.json()).catch(() => ({}));
  return typeof d.guestUsage?.scans === 'number' ? d.guestUsage.scans : null;
}
async function aiCalls() {
  const d = await fetch(fixtures.ECOVATE_AI_CALLS_URL).then((r) => r.json()).catch(() => ({}));
  return typeof d.calls === 'number' ? d.calls : null;
}
const usageBefore = await scanUsage();
const first = await fetch(`${base}/api/scan`, { method: 'POST', headers: headers(tokenA), body: payload });
const firstJson = await first.json().catch(() => ({}));
const retry = await fetch(`${base}/api/scan`, { method: 'POST', headers: headers(tokenA), body: payload });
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
const owner = await fetch(photoUrl, { headers: headers(tokenA) });
expect('completion photo opens for owner', owner.status === 200);
const other = await fetch(photoUrl, { headers: headers(tokenB) });
expect('completion photo blocked for second account', other.status === 404);
const del = await fetch(`${base}/api/history`, {
  method: 'DELETE',
  headers: headers(tokenA),
  body: JSON.stringify({ type: 'scan', id: scanId }),
});
expect('seeded scan deletion succeeded', del.status === 200);
// Clean up this run's disposable scan too.
if (firstId) {
  const cleanup = await fetch(`${base}/api/history`, {
    method: 'DELETE',
    headers: headers(tokenA),
    body: JSON.stringify({ type: 'scan', id: firstId }),
  });
  expect('disposable scan cleanup succeeded', cleanup.status === 200);
}
const after = await fetch(photoUrl, { headers: headers(tokenA) });
expect('completion photo unavailable after deletion', after.status === 404);

console.log(`staging checks done: ${ran} assertions ran`);
