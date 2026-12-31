// Staging DR prep checks: photo-restore prep plan (encrypted-
// only blocked state, verified batches, existing-bucket
// conflicts, prod target refusal), isolation + multi-auth
// dry-run substitute, and backup snapshot second-pass recheck
// (diff/retry/fail + offline validator marker rules).
// Synthetic data only, no network, nothing uploaded.
// Run: npx tsx tests/staging-dr-prep.test.mjs
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

let passed = 0;
const check = (name, cond) => {
  assert(cond, name); passed += 1; console.log(`ok - ${name}`);
};

const prep = await import('../scripts/staging-photo-restore-prep.mjs');
const { crc32, BUCKET } = await import('../scripts/backup-photos-restore.mjs');
const dry = await import('../scripts/isolation-multi-auth-dry-run.mjs');
const snap = await import('../src/lib/backup/snapshot-consistency.ts');
const { backupChecksums } = await import('../src/lib/backup/checksums.ts');
const { validateBackup } = await import('../scripts/backup-restore-test.mjs');

// --- staging photo prep: target guard ---
check('staging/scratch/known ref targets accepted',
  prep.checkTarget('staging') === null &&
  prep.checkTarget('scratch-2026') === null &&
  prep.checkTarget(prep.STAGING_REF) === null &&
  prep.checkTarget(`${prep.STAGING_REF}.supabase.co`) === null &&
  prep.checkTarget(`https://${prep.STAGING_REF}.supabase.co/`) === null &&
  Boolean(prep.checkTarget(`evil-${prep.STAGING_REF}.supabase.co`)));
check('production targets refused',
  Boolean(prep.checkTarget('production')) &&
  Boolean(prep.checkTarget('bbjyzqowxnanwpplxogl.supabase.co')) &&
  Boolean(prep.checkTarget('ecovate.sumitkc74.com.np')) &&
  Boolean(prep.checkTarget('somewhere-else')) &&
  Boolean(prep.checkTarget(null)));
check('no --apply/--upload mode exists',
  Boolean(prep.parseArgs(['--encrypted', 'x.age', '--apply']).error) &&
  Boolean(prep.parseArgs(['--encrypted', 'x.age', '--upload']).error));
check('batch size bounded',
  Boolean(prep.parseArgs(['--encrypted', 'x.age', '--batch-size', '0']).error));

// --- encrypted-only: blocked plan, no keys, owner steps ---
{
  const plan = prep.buildPrepPlan({
    target: 'staging',
    encrypted: { file: 'ecovate-photos-2026-12-26.zip.age', bytes: 123, sha256: 'a'.repeat(64) },
  });
  check('encrypted-only is blocked-on-owner-decrypt, not ready',
    plan.status === 'blocked-on-owner-decrypt' && !plan.ok);
  check('encrypted-only plan carries hash + checklist, no file keys',
    plan.encrypted.sha256 === 'a'.repeat(64) &&
    plan.owner_checklist.length >= 5 &&
    plan.post_verify.length >= 4 &&
    !('batches' in plan) && !('counts' in plan));
  check('owner steps name decrypt + re-run, never a key value',
    plan.owner_steps.some((s) => s.includes('age -d')) &&
    !JSON.stringify(plan).includes('AGE-SECRET'));
}

// --- decrypted ZIP: batches, existing classification, conflicts ---
function zipEntries(files) {
  const manifest = {
    exported_at: '2026-12-26T00:00:00.000Z', bucket: BUCKET,
    count: files.length, files: files.map((f) => f.name),
  };
  return [
    { name: 'manifest.json', method: 0, size: 0, crc: 0,
      data: Buffer.from(JSON.stringify(manifest)) },
    ...files.map((f) => ({
      name: f.name, method: 0, size: Buffer.byteLength(f.data),
      crc: crc32(Buffer.from(f.data)), data: Buffer.from(f.data),
    })),
  ].map((e) => (e.name === 'manifest.json'
    ? { ...e, size: e.data.length, crc: crc32(e.data) } : e));
}
const photoFiles = [
  { name: 'scans/u1/a.jpg', data: 'aaa' },
  { name: 'verifications/u1/b.png', data: 'bbbb' },
  { name: 'avatars/u2/c.webp', data: 'cc' },
];
{
  const plan = prep.buildPrepPlan({
    target: 'staging',
    encrypted: { file: 'ecovate-photos-2026-12-26.zip.age', bytes: 9, sha256: 'b'.repeat(64) },
    decrypted: { entries: zipEntries(photoFiles) },
    expectedKeys: photoFiles.map((f) => f.name),
    planExportedAt: '2026-12-26T01:00:00.000Z',
    batchSize: 2,
  });
  check('verified decrypted ZIP is ready-to-upload in batches',
    plan.ok && plan.status === 'ready-to-upload' &&
    plan.counts.to_upload === 3 && plan.batches.length === 2 &&
    plan.batches[0].count === 2 && plan.batches[1].count === 1 &&
    /^[0-9a-f]{64}$/.test(plan.batches[0].batch_sha256));
}
{
  const entries = zipEntries(photoFiles);
  const { verifyPhotoZip } = await import('../scripts/backup-photos-restore.mjs');
  const verified = verifyPhotoZip(entries);
  const existing = [
    { key: 'scans/u1/a.jpg', sha256: verified.files[0].sha256 },
    { key: 'verifications/u1/b.png', bytes: 999 },
    { key: 'avatars/u2/c.webp' },
  ];
  const plan = prep.buildPrepPlan({
    target: 'staging', encrypted: null,
    decrypted: { entries }, existing,
    expectedKeys: photoFiles.map((f) => f.name),
  });
  check('identical existing skipped; different/unverifiable conflict blocks',
    !plan.ok && plan.status === 'blocked-verification-failed' &&
    plan.counts.skip_identical === 1 && plan.counts.conflicts === 2 &&
    plan.counts.to_upload === 0);
  const resumed = prep.buildPrepPlan({
    target: 'staging', encrypted: null,
    decrypted: { entries },
    expectedKeys: photoFiles.map((f) => f.name),
    existing: photoFiles.map((f, i) => ({
      key: f.name, sha256: verified.files[i].sha256,
    })),
  });
  check('fully-uploaded staging resumes to zero to-upload',
    resumed.ok && resumed.counts.to_upload === 0 &&
    resumed.counts.skip_identical === 3);
}
{
  const plan = prep.buildPrepPlan({
    target: 'staging',
    encrypted: { file: 'ecovate-photos-2026-12-20.zip.age', bytes: 9, sha256: 'c'.repeat(64) },
    decrypted: { entries: zipEntries(photoFiles) },
    expectedKeys: [...photoFiles.map((f) => f.name), 'scans/u9/gone.jpg'],
    planExportedAt: '2026-12-20T00:00:00.000Z',
  });
  check('missing key blocks; mismatched pair dates warn',
    !plan.ok && plan.counts.missing_keys === 1 &&
    plan.warnings.some((w) => /mismatched backup pair|intended backup pair/.test(w)));
}
{
  // Decrypted ZIP alone: missing=0 would be unchecked, not proven.
  const plan = prep.buildPrepPlan({
    target: 'staging', encrypted: null,
    decrypted: { entries: zipEntries(photoFiles) },
  });
  check('decrypted without row plan is blocked, never ready',
    !plan.ok && plan.status === 'blocked-verification-failed' &&
    plan.counts.rows_need_keys === null &&
    plan.errors.some((e) => /not cross-checked/.test(e)));
}
{
  const src = readFileSync(
    new URL('../scripts/staging-photo-restore-prep.mjs', import.meta.url), 'utf8');
  check('prep script: no network, no env secrets, no key handling',
    !/fetch\(|process\.env|AGE-SECRET-KEY/.test(src));
}

// --- isolation + multi-auth dry-run substitute ---
{
  const { results, planCounts } = dry.runDryRun();
  check('dry-run substitute: all assertions pass',
    results.length >= 80 && results.every((r) => r.ok));
  check('multi-auth: 3 mapped, guest/duplicate/unverified untouched',
    planCounts.mapped === 3 && planCounts.guests === 1 &&
    planCounts.duplicates >= 2 && planCounts.unmapped >= 2);
  const src = readFileSync(
    new URL('../scripts/isolation-multi-auth-dry-run.mjs', import.meta.url), 'utf8');
  check('dry-run script: no network/env/secrets',
    !/fetch\(|process\.env/.test(src));
}

// --- snapshot second-pass recheck ---
const tablesOf = (n) => ({
  users: [{ id: 'u1', score: n }],
  scans: [{ id: 's1', user_id: 'u1' }],
});
const passOf = async (n) => {
  const tables = tablesOf(n);
  return { tables, checksums: await backupChecksums(tables) };
};
{
  let calls = 0;
  const out = await snap.exportWithSecondPassCheck(async () => {
    calls += 1; return passOf(1);
  });
  check('stable export verifies on attempt 1 (2 passes)',
    calls === 2 && out.consistency.second_pass_verified === true &&
    out.consistency.attempts === 1 &&
    out.consistency.changed_tables_on_retry.length === 0 &&
    out.consistency.method === snap.SNAPSHOT_CONSISTENCY_METHOD);
}
{
  // Write lands during attempt 1 (score changes), settles after.
  const sequence = [1, 2, 2, 2];
  let i = 0;
  const out = await snap.exportWithSecondPassCheck(
    async () => passOf(sequence[i++]));
  check('mid-export write detected, retry succeeds, change recorded',
    out.consistency.attempts === 2 &&
    out.consistency.changed_tables_on_retry.join() === 'users' &&
    out.tables.users[0].score === 2);
}
{
  let n = 0;
  let threw = null;
  try {
    await snap.exportWithSecondPassCheck(async () => passOf(++n));
  } catch (err) { threw = err; }
  check('still-changing export fails loudly, no backup handed out',
    threw instanceof snap.SnapshotChangedError &&
    threw.changedTables.join() === 'users');
}
{
  const a = await backupChecksums(tablesOf(1));
  const b = await backupChecksums({ ...tablesOf(1), extra: [] });
  check('diff names added/changed tables only',
    snap.diffTableChecksums(a, b).join() === 'extra' &&
    snap.diffTableChecksums(a, a).length === 0);
}

// --- validator marker rules ---
const baseBackup = () => ({
  exported_at: '2026-12-28T00:00:00.000Z',
  counts: { users: 1, scans: 1, user_actions: 1, usage_attempts: 0 },
  tables: {
    users: [{ id: 'u1' }],
    scans: [{ id: 's1', user_id: 'u1' }],
    user_actions: [{ id: 'a1', user_id: 'u1', scan_id: 's1' }],
    usage_attempts: [],
  },
});
{
  const good = baseBackup();
  good.snapshot_consistency = {
    method: 'second-pass-checksum-recheck-v1',
    second_pass_verified: true, attempts: 2,
    changed_tables_on_retry: ['users'],
  };
  check('validator accepts verified second-pass marker',
    validateBackup(good).failures.length === 0);
  const bad = baseBackup();
  bad.snapshot_consistency = {
    method: 'second-pass-checksum-recheck-v1',
    second_pass_verified: false, attempts: 1,
    changed_tables_on_retry: ['users'],
  };
  check('validator refuses unverified/inconsistent marker',
    validateBackup(bad).failures.length >= 2);
  const older = baseBackup();
  older.checksums = { algorithm: 'sha256-canonical-json-v1', tables: {}, overall: 'x' };
  check('validator warns (not fails) on absent marker with checksums',
    validateBackup(older).warnings.some((w) => /second-pass/.test(w)));
}

console.log(`\nstaging-dr-prep tests: ${passed} passed`);
