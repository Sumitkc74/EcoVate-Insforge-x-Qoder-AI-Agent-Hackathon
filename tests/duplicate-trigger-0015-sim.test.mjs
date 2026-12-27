// Migration 0015 concurrent duplicate-photo test — local
// simulated concurrency (in-memory model, no network, no DB).
// Run: npx tsx tests/duplicate-trigger-0015-sim.test.mjs
//
// Models supabase/migrations/0015_duplicate_trigger_fail_closed.sql
// statement for statement:
//   - BEFORE INSERT trigger, only for diy_completed rows with a
//     verify_photo_hash;
//   - pg_advisory_xact_lock(hashtextextended(user_id, 0)) — a
//     per-user mutex held for the whole check+insert, so
//     concurrent submissions for one user serialize while
//     different users proceed in parallel;
//   - duplicate = exact sha256 match, or dHash hamming <= 5
//     (band prefilter in SQL only narrows candidates; the
//     hamming check decides, so the model checks hamming
//     directly);
//   - duplicate -> unique_violation (23505), re-raised as-is;
//   - ANY other error inside the check -> serialization_failure
//     (40001) and NO row is inserted (fail closed; 0012/0013
//     RAISE WARNING + allow is gone);
//   - malformed hash (neither part parses) and non-award rows
//     pass unchecked, exactly as the SQL returns NEW early.
//
// Honest scope: this proves the modelled semantics and the
// app's retry guidance for 40001. It does NOT prove the live
// staging/production database runs 0015 — that needs the
// prosrc query in docs/migration-verification.md or a live
// staging run (scripts/concurrency-staging.mjs --live --verify),
// neither of which this offline test replaces.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const { verifySaveError, verifyAwardFields } =
  await import('../src/lib/verify/verify-response.ts');

let passed = 0;
const check = (name, cond) => {
  assert(cond, name);
  passed += 1;
  console.log(`ok - ${name}`);
};

// --- Static shape of the migration the model mirrors ---------
{
  const mig = readFileSync(
    new URL('../supabase/migrations/0015_duplicate_trigger_fail_closed.sql', import.meta.url),
    'utf8',
  );
  const body = mig.replace(/--[^\n]*/g, '');
  check('0015: advisory xact lock taken before the EXISTS check',
    body.indexOf('pg_advisory_xact_lock') > -1
    && body.indexOf('pg_advisory_xact_lock') < body.indexOf('IF EXISTS'));
  check('0015: unique_violation re-raised, OTHERS -> serialization_failure',
    /WHEN unique_violation THEN\s+RAISE;/.test(body)
    && /WHEN OTHERS THEN[\s\S]*?ERRCODE = 'serialization_failure'/.test(body));
  check('0015: no RAISE WARNING warn-and-allow path remains',
    !/RAISE\s+WARNING/i.test(body));
  check('0015: BEFORE INSERT trigger on user_actions',
    /CREATE TRIGGER user_actions_reject_duplicate_photo\s+BEFORE INSERT ON public\.user_actions/.test(body));
}

// --- In-memory model of the trigger --------------------------
const tick = () => new Promise((r) => setImmediate(r));

function parseHash(value) {
  // Same extraction/validation as the SQL substr + regex guards.
  let dhash = value?.startsWith('dhash:') ? value.slice(6, 22) : null;
  const shaAt = value ? value.indexOf('sha256:') : -1;
  let sha256 = shaAt > -1 ? value.slice(shaAt + 7, shaAt + 71) : null;
  if (!/^[0-9a-f]{16}$/.test(dhash || '')) dhash = null;
  if (!/^[0-9a-f]{64}$/.test(sha256 || '')) sha256 = null;
  return { dhash, sha256 };
}
const hamming = (a, b) => {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let n = 0;
  while (x) { n += Number(x & 1n); x >>= 1n; }
  return n;
};

class SimDb {
  constructor() {
    this.rows = [];
    this.locks = new Map(); // userId -> promise chain (advisory lock)
    this.fault = false; // injected unexpected error inside the check
  }

  async insert(row) {
    // Trigger early-return: not an award row, or no hash.
    if (row.action_type !== 'diy_completed' || !row.verify_photo_hash) {
      this.rows.push(row);
      return { ok: true };
    }
    // pg_advisory_xact_lock(user): queue behind prior holder.
    const prior = this.locks.get(row.user_id) || Promise.resolve();
    let release;
    const mine = new Promise((r) => { release = r; });
    this.locks.set(row.user_id, prior.then(() => mine));
    await prior;
    try {
      // BEGIN ... EXCEPTION block of the trigger function.
      await tick(); // DB latency while holding the lock
      if (this.fault) throw new Error('simulated unexpected check failure');
      const cand = parseHash(row.verify_photo_hash);
      if (!cand.dhash && !cand.sha256) {
        this.rows.push(row);
        return { ok: true };
      }
      const dup = this.rows.some((p) => {
        if (p.user_id !== row.user_id || p.action_type !== 'diy_completed'
          || !p.verify_photo_hash) return false;
        const prev = parseHash(p.verify_photo_hash);
        if (cand.sha256 && prev.sha256 === cand.sha256) return true;
        return Boolean(cand.dhash && prev.dhash && hamming(cand.dhash, prev.dhash) <= 5);
      });
      if (dup) {
        const e = new Error('duplicate awarded photo for user');
        e.code = '23505'; // unique_violation, re-raised unchanged
        throw e;
      }
      this.rows.push(row);
      return { ok: true };
    } catch (e) {
      if (e.code === '23505') return { ok: false, code: '23505' };
      // WHEN OTHERS: fail closed, retryable, nothing inserted.
      return { ok: false, code: '40001', message: 'duplicate-photo check unavailable, retry' };
    } finally {
      release(); // xact end releases the advisory lock
    }
  }
}

const hash = (dhash, sha) => `dhash:${dhash};src:server;sha256:${sha}`;
const SHA_A = 'a'.repeat(64);
const award = (user, scan, photoHash) => ({
  user_id: user, scan_id: scan, action_type: 'diy_completed',
  impact_score: 12, verify_photo_hash: photoHash,
});

// 1. Concurrent identical photo, one user, different scans:
//    exactly one award lands, the rest are 23505 duplicates.
{
  const db = new SimDb();
  const rs = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    db.insert(award('u1', `s${i}`, hash('0123456789abcdef', SHA_A)))));
  check('20x concurrent same photo/user: exactly 1 award, 19x 23505',
    rs.filter((r) => r.ok).length === 1
    && rs.filter((r) => r.code === '23505').length === 19
    && db.rows.length === 1);
}

// 2. Concurrent distinct photos, one user: the per-user lock
//    serializes but must not false-positive.
{
  const db = new SimDb();
  // Byte repeated 8x: any two differ in >= 8 bits (hamming > 5).
  const rs = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    db.insert(award('u1', `s${i}`,
      hash(((i * 37) % 256).toString(16).padStart(2, '0').repeat(8),
        String(i).padStart(64, '0'))))));
  check('20x concurrent distinct photos/user: all 20 land',
    rs.every((r) => r.ok) && db.rows.length === 20);
}

// 3. Same photo, different users: lock and check are per-user.
{
  const db = new SimDb();
  const rs = await Promise.all(Array.from({ length: 5 }, (_, i) =>
    db.insert(award(`u${i}`, 's1', hash('0123456789abcdef', SHA_A)))));
  check('same photo across 5 users concurrently: all 5 land',
    rs.every((r) => r.ok) && db.rows.length === 5);
}

// 4. Near-duplicate dHash (hamming 3) is a duplicate even with
//    a different sha; hamming 6 is a different photo.
{
  const db = new SimDb();
  await db.insert(award('u1', 's1', hash('0000000000000000', SHA_A)));
  const near = await Promise.all(Array.from({ length: 5 }, (_, i) =>
    db.insert(award('u1', `n${i}`, hash('0000000000000007', 'b'.repeat(64))))));
  check('near-dhash (hamming 3) concurrent copies: all 23505',
    near.every((r) => r.code === '23505') && db.rows.length === 1);
  const far = await db.insert(award('u1', 'f1', hash('000000000000003f', 'c'.repeat(64))));
  check('dhash hamming 6 is not a duplicate', far.ok && db.rows.length === 2);
}

// 5. Exact sha alone (no dhash part) still duplicates.
{
  const db = new SimDb();
  await db.insert(award('u1', 's1', `sha256:${SHA_A}`));
  const rs = await Promise.all(Array.from({ length: 5 }, (_, i) =>
    db.insert(award('u1', `s${i + 2}`, `sha256:${SHA_A}`))));
  check('sha-only concurrent copies: all 23505',
    rs.every((r) => r.code === '23505') && db.rows.length === 1);
}

// 6. Fail closed: unexpected check error under concurrency ->
//    every submission 40001, zero rows, zero points; the app
//    maps 40001 to retry guidance; retry after recovery awards
//    exactly once.
{
  const db = new SimDb();
  db.fault = true;
  const rs = await Promise.all(Array.from({ length: 10 }, (_, i) =>
    db.insert(award('u1', `s${i}`, hash('0123456789abcdef', SHA_A)))));
  check('fault during check: 10x concurrent all 40001, no row inserted',
    rs.every((r) => r.code === '40001') && db.rows.length === 0);
  const guidance = verifySaveError({ code: rs[0].code, message: rs[0].message });
  check('40001 maps to plain retry guidance (check History, fresh code)',
    /check History/i.test(guidance) && /retry/i.test(guidance) && /fresh code/i.test(guidance));
  check('unsaved award reports 0 points (not_saved)',
    verifyAwardFields({ aiApproved: true, saved: false, impactScore: 12 }).pointsAwarded === 0);
  db.fault = false;
  const retry = await Promise.all(Array.from({ length: 10 }, (_, i) =>
    db.insert(award('u1', `s${i}`, hash('0123456789abcdef', SHA_A)))));
  check('retry after recovery: exactly 1 award, 9x 23505',
    retry.filter((r) => r.ok).length === 1
    && retry.filter((r) => r.code === '23505').length === 9
    && db.rows.length === 1);
}

// 7. SQL early-returns: pending rows, missing hash, and
//    malformed hash pass unchecked (documented semantics —
//    the app never stores a malformed hash, formatPhotoHashes
//    only emits validated parts).
{
  const db = new SimDb();
  await db.insert(award('u1', 's1', hash('0123456789abcdef', SHA_A)));
  const pending = await db.insert({
    user_id: 'u1', scan_id: 's2', action_type: 'diy_pending',
    verify_photo_hash: hash('0123456789abcdef', SHA_A),
  });
  const noHash = await db.insert(award('u1', 's3', null));
  const malformed = await db.insert(award('u1', 's4', 'dhash:not-hex;sha256:xyz'));
  check('pending / no-hash / malformed-hash rows pass (SQL early return)',
    pending.ok && noHash.ok && malformed.ok && db.rows.length === 4);
  // ...but a malformed prior row never blocks a real award.
  const real = await db.insert(award('u2', 's5', hash('fedcba9876543210', 'd'.repeat(64))));
  check('valid award after malformed rows still lands', real.ok);
}

console.log(`duplicate-trigger-0015-sim: ${passed} checks passed (in-memory model; live DB not proven)`);
