// Rollback check, run AFTER rolling staging back to the previous
// build. Fixtures created on the new build before rollback:
// ECOVATE_ROLLBACK_URL (previous build), ECOVATE_TOKEN_A,
// ECOVATE_SCAN_ID (scan created on new build),
// ECOVATE_PHOTO_URL (its photo), ECOVATE_PROJECT_TITLE,
// ECOVATE_CHECKED_STEP (step index checked before rollback).
// Verifies the previous build reads the new records, resumes the
// checklist, and displays the photo. Refuses production.
const required = process.env.CI === 'true' || process.env.ECOVATE_STAGING_REQUIRED === '1';
const fixtures = {
  ECOVATE_ROLLBACK_URL: process.env.ECOVATE_ROLLBACK_URL,
  ECOVATE_TOKEN_A: process.env.ECOVATE_TOKEN_A,
  ECOVATE_SCAN_ID: process.env.ECOVATE_SCAN_ID,
  ECOVATE_PHOTO_URL: process.env.ECOVATE_PHOTO_URL,
  ECOVATE_PROJECT_TITLE: process.env.ECOVATE_PROJECT_TITLE,
  ECOVATE_CHECKED_STEP: process.env.ECOVATE_CHECKED_STEP,
};
const missing = Object.entries(fixtures).filter(([, v]) => !v).map(([k]) => k);
if (missing.length > 0) {
  const msg = `rollback fixtures missing: ${missing.join(', ')}`;
  if (required) { console.error(`FAIL - ${msg}`); process.exit(1); }
  console.log(`rollback check skipped: ${msg}`);
  process.exit(0);
}
const base = fixtures.ECOVATE_ROLLBACK_URL;
let host = '';
try { host = new URL(base).hostname; } catch { /* below */ }
if (!host || host === 'ecovate-insforge-x-qoder-ai-agent-hackathon-sumit-70ea.vercel.app' || process.env.ECOVATE_STAGING_CONFIRM !== 'staging') {
  console.error('FAIL - refusing to run against production');
  process.exit(1);
}
const headers = { Authorization: `Bearer ${fixtures.ECOVATE_TOKEN_A}`, 'Content-Type': 'application/json' };
let ran = 0;
function expect(name, cond) {
  ran += 1;
  if (!cond) { console.error(`FAIL - ${name}`); process.exitCode = 1; }
  else console.log(`ok - ${name}`);
}
const diy = await fetch(`${base}/api/diy-ideas?scanId=${encodeURIComponent(fixtures.ECOVATE_SCAN_ID)}&storedOnly=1`, { headers })
  .then((r) => r.json()).catch(() => ({}));
expect('previous build reads new scan records', diy.success === true);
expect('previous build shows started project', (diy.diyIdeas || []).some((i) => i.title === fixtures.ECOVATE_PROJECT_TITLE));
const checklistRes = await fetch(`${base}/api/project-checklist?scanId=${encodeURIComponent(fixtures.ECOVATE_SCAN_ID)}&projectTitle=${encodeURIComponent(fixtures.ECOVATE_PROJECT_TITLE)}`, { headers });
const checklist = await checklistRes.json().catch(() => ({}));
const seededStep = Number(fixtures.ECOVATE_CHECKED_STEP);
expect('previous build resumes checklist with seeded step checked',
  checklistRes.status === 200 && Array.isArray(checklist.checkedSteps) && checklist.checkedSteps.includes(seededStep));
const photo = await fetch(fixtures.ECOVATE_PHOTO_URL, { headers });
expect('previous build displays photo', photo.status === 200);
console.log(`rollback checks done: ${ran} assertions ran`);
