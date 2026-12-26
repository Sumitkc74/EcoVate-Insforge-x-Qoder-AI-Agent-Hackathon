#!/usr/bin/env node
/**
 * Backup-restore + concurrency simulation — in-memory, DRY RUN
 * always. Nothing is written, no network, no database.
 *
 *   node scripts/backup-concurrency-sim.mjs [--parallel 50] [--json]
 *
 * Models the guarantees the live schema is meant to enforce,
 * exercised against a synchronous check-and-set that stands in
 * for the unique indexes / RPC claims:
 *   1. Restore parents-first: FK checks, exact counts, rows a
 *      current unique index would reject quarantined, not
 *      inserted — a second diy_completed for one (user, scan)
 *      and a second awarded row reusing a verify_photo_hash.
 *   2. Leaderboard recompute with the per-scan double-count
 *      guard; a leaderboard_opt_out user is off the board but
 *      keeps their own score.
 *   3. Parallel duplicate completions for one scan -> one award.
 *   4. Parallel awarded rows reusing one photo hash -> one award.
 *   5. Parallel daily-cap claims -> exactly the cap allowed
 *      (signed-in 30, guest 2 — the app's scan caps).
 *   6. Parallel identical scan submissions -> one scan id,
 *      quota charged once (scan dedupe).
 *   7. Parallel DIY refreshes for one scan -> one provider
 *      call, identical ideas for every caller (single-flight).
 *
 * Honest scope: this proves the model and the expected counts.
 * It does NOT prove the deployed database honours them — that
 * is scripts/concurrency-staging.mjs --live against staging,
 * and a real restore is scripts/backup-restore-isolated.mjs
 * plus a scratch Supabase project. No --live/--apply mode here
 * on purpose; passing one is refused.
 */

const args = process.argv.slice(2);
const json = args.includes('--json');
const parallelArg = args.indexOf('--parallel');
const parallel = parallelArg >= 0 ? Number(args[parallelArg + 1]) : 50;
const unknown = args.filter(
  (a, i) => a !== '--json' && a !== '--parallel' && !(parallelArg >= 0 && i === parallelArg + 1),
);
if (unknown.length || !Number.isInteger(parallel) || parallel < 2 || parallel > 500) {
  console.error(
    'usage: node scripts/backup-concurrency-sim.mjs [--parallel 2..500] [--json]\n' +
      'In-memory dry run only: there is no --live or --apply mode.',
  );
  process.exit(2);
}

const checks = [];
const ok = (cond, name, detail = '') => {
  checks.push({ name, ok: Boolean(cond), detail });
  if (!json) console.log(`${cond ? 'OK' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

// --- 1+2. Restore simulation -------------------------------------
const backup = {
  users: [
    { id: 'u1', leaderboard_opt_out: false },
    { id: 'u2', leaderboard_opt_out: false },
    { id: 'u3', leaderboard_opt_out: true },
  ],
  scans: [
    { id: 's1', user_id: 'u1' },
    { id: 's2', user_id: 'u2' },
    { id: 's3', user_id: 'u3' },
  ],
  user_actions: [
    { id: 'a1', user_id: 'u1', scan_id: 's1', action_type: 'diy_completed', impact_score: 12, verify_photo_hash: 'hash-1', created_at: '2026-01-01' },
    { id: 'a2', user_id: 'u1', scan_id: 's1', action_type: 'diy_completed', impact_score: 12, verify_photo_hash: 'hash-2', created_at: '2026-01-02' },
    { id: 'a3', user_id: 'u2', scan_id: 's2', action_type: 'diy_completed', impact_score: 13, verify_photo_hash: 'hash-3', created_at: '2026-01-01' },
    { id: 'a4', user_id: 'u3', scan_id: 's3', action_type: 'diy_completed', impact_score: 99, verify_photo_hash: 'hash-1', created_at: '2026-01-03' },
    { id: 'a5', user_id: 'u3', scan_id: 's3', action_type: 'diy_completed', impact_score: 7, verify_photo_hash: 'hash-4', created_at: '2026-01-04' },
  ],
};

const db = { users: new Map(), scans: new Map(), user_actions: new Map() };
for (const u of backup.users) db.users.set(u.id, u);
for (const s of backup.scans) {
  ok(db.users.has(s.user_id), `restore scan ${s.id} FK to user`);
  db.scans.set(s.id, s);
}
const completedScans = new Set();
const awardedHashes = new Set();
const quarantined = [];
for (const a of [...backup.user_actions].sort((x, y) => x.created_at.localeCompare(y.created_at))) {
  ok(db.users.has(a.user_id) && db.scans.has(a.scan_id), `restore action ${a.id} FK to user+scan`);
  const scanKey = `${a.user_id}:${a.scan_id}`;
  if (a.action_type === 'diy_completed' && completedScans.has(scanKey)) {
    quarantined.push({ id: a.id, reason: 'second diy_completed for user+scan' });
    continue;
  }
  if (a.verify_photo_hash && awardedHashes.has(a.verify_photo_hash)) {
    quarantined.push({ id: a.id, reason: 'reused awarded verify_photo_hash' });
    continue;
  }
  completedScans.add(scanKey);
  if (a.verify_photo_hash) awardedHashes.add(a.verify_photo_hash);
  db.user_actions.set(a.id, a);
}
ok(
  db.users.size === 3 && db.scans.size === 3 && db.user_actions.size === 3,
  'restore counts exact after quarantine',
  `users ${db.users.size}, scans ${db.scans.size}, actions ${db.user_actions.size}`,
);
ok(
  quarantined.map((q) => q.id).join(',') === 'a2,a4',
  'quarantined rows are the duplicate completion and reused photo',
  quarantined.map((q) => `${q.id} (${q.reason})`).join('; '),
);

const scores = {};
const seenScans = new Set();
for (const a of db.user_actions.values()) {
  if (a.action_type === 'diy_completed' && a.scan_id) {
    if (seenScans.has(a.scan_id)) continue;
    seenScans.add(a.scan_id);
  }
  scores[a.user_id] = (scores[a.user_id] || 0) + a.impact_score;
}
const board = Object.entries(scores)
  .filter(([id]) => !db.users.get(id)?.leaderboard_opt_out)
  .sort((a, b) => b[1] - a[1]);
ok(
  scores.u1 === 12 && scores.u2 === 13 && scores.u3 === 7,
  'leaderboard recompute guarded (no double count, quarantined 99 excluded)',
  JSON.stringify(scores),
);
ok(
  board.map(([id]) => id).join(',') === 'u2,u1',
  'opted-out user excluded from board, own score kept',
  board.map(([id, s]) => `${id}:${s}`).join(', '),
);

// --- 3-7. Concurrency models --------------------------------------
// Synchronous check-and-set after an await point models the atomic
// claim a unique index / RPC makes; exactly one caller can win.
async function race(claim) {
  return Promise.all(
    Array.from({ length: parallel }, async () => {
      await Promise.resolve();
      return claim();
    }),
  );
}

{
  const claimed = new Set();
  const results = await race(() => {
    if (claimed.has('s1')) return 'conflict';
    claimed.add('s1');
    return 'awarded';
  });
  const awards = results.filter((r) => r === 'awarded').length;
  ok(awards === 1, `${parallel} parallel completions -> 1 award`, `${awards} awarded, ${parallel - awards} conflict`);
}
{
  const hashes = new Set();
  const results = await race(() => {
    if (hashes.has('hash-1')) return 'conflict';
    hashes.add('hash-1');
    return 'awarded';
  });
  ok(results.filter((r) => r === 'awarded').length === 1, `${parallel} parallel awards reusing one photo hash -> 1 award`);
}
for (const [label, cap] of [['signed-in', 30], ['guest', 2]]) {
  let used = 0;
  const results = await race(() => {
    if (used >= cap) return 'capped';
    used += 1;
    return 'allowed';
  });
  const allowed = results.filter((r) => r === 'allowed').length;
  ok(allowed === Math.min(cap, parallel), `${parallel} parallel ${label} cap claims (cap ${cap}) -> ${Math.min(cap, parallel)} allowed`);
}
{
  const byKey = new Map();
  let quotaCharges = 0;
  const results = await race(() => {
    if (!byKey.has('same-photo')) {
      byKey.set('same-photo', 'scan-1');
      quotaCharges += 1;
    }
    return byKey.get('same-photo');
  });
  ok(new Set(results).size === 1 && quotaCharges === 1, `${parallel} parallel identical scans -> one scanId, quota charged once`);
}
{
  let providerCalls = 0;
  let inflight = null;
  const results = await Promise.all(
    Array.from({ length: parallel }, async () => {
      await Promise.resolve();
      if (!inflight) {
        providerCalls += 1;
        inflight = Promise.resolve(['idea-a', 'idea-b']);
      }
      return inflight;
    }),
  );
  ok(
    providerCalls === 1 && results.every((r) => r === results[0]),
    `${parallel} parallel DIY refreshes -> one provider call, identical ideas`,
  );
}

const failures = checks.filter((c) => !c.ok).length;
if (json) {
  console.log(JSON.stringify({
    mode: 'in-memory-dry-run',
    parallel,
    checks,
    quarantined,
    scores,
    board: board.map(([id, score]) => ({ id, score })),
    failures,
    note: 'Model only: proves expected counts, not the deployed DB. Live proof is scripts/concurrency-staging.mjs --live on staging.',
  }, null, 2));
} else {
  console.log(
    failures
      ? `FAILED: ${failures} check(s)`
      : 'backup-restore + concurrency simulation: OK (in-memory model, nothing written; live proof needs staging)',
  );
}
process.exit(failures ? 1 : 0);
