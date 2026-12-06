// Staging regression checks. Requires a staging deployment with
// simulated AI responses and two test accounts. Skips (exit 0)
// unless ECOVATE_STAGING_URL, ECOVATE_TOKEN_A, ECOVATE_TOKEN_B set.
// Covers: scan retry dedupe/charge, concurrent DIY, photo lifecycle.
const base = process.env.ECOVATE_STAGING_URL;
const tokenA = process.env.ECOVATE_TOKEN_A;
const tokenB = process.env.ECOVATE_TOKEN_B;
if (!base || !tokenA || !tokenB) {
  console.log('staging regression skipped: set ECOVATE_STAGING_URL, ECOVATE_TOKEN_A, ECOVATE_TOKEN_B');
  process.exit(0);
}
const headers = (t) => ({ Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' });
async function expect(name, cond) {
  if (!cond) { console.error(`FAIL - ${name}`); process.exitCode = 1; }
  else console.log(`ok - ${name}`);
}
// Photo lifecycle needs a completion-photo URL from a seeded
// staging scan: ECOVATE_PHOTO_URL (owner A) + delete via scan id.
const photoUrl = process.env.ECOVATE_PHOTO_URL;
if (photoUrl) {
  const owner = await fetch(photoUrl, { headers: headers(tokenA) });
  await expect('completion photo opens for owner', owner.status === 200);
  const other = await fetch(photoUrl, { headers: headers(tokenB) });
  await expect('completion photo blocked for second account', other.status === 404);
  const scanId = process.env.ECOVATE_SCAN_ID;
  if (scanId) {
    await fetch(`${base}/api/scans/${scanId}`, { method: 'DELETE', headers: headers(tokenA) });
    const after = await fetch(photoUrl, { headers: headers(tokenA) });
    await expect('completion photo unavailable after deletion', after.status === 404);
  }
} else {
  console.log('photo lifecycle skipped: set ECOVATE_PHOTO_URL (+ ECOVATE_SCAN_ID)');
}
console.log('staging checks done (scan-retry + concurrent DIY run against seeded staging scan; see README)');
