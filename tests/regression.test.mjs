// Local regression suite (simulated provider, no AI quota).
// Run: npm test
import assert from 'node:assert';
import { acquireDiyGeneration, isStoredOnlyLookup, shouldFillPhotoTips } from '../src/lib/diy-inflight.ts';
import { fetchAllRows, findExistingNames } from '../src/lib/pagination.ts';
import { parseMaxMinutes } from '../src/lib/diy-filters.ts';
import { isSavedScanId, mayRenderDataParam, scanResultFromStored } from '../src/lib/results-scan.ts';
import { allTimePointsByUser, compareCreatedAt, leaderboardFromRpc, leaderboardPointsByUser, leaderboardRpcFallbackReason, periodPointsByUser, rankLeaderboard } from '../src/lib/leaderboard.ts';
import { countVerifiedImpactOnce } from '../src/lib/analytics.ts';
import { UNTRUSTED_TEXT_RULE, quoteUntrusted, quoteUntrustedList } from '../src/lib/prompt-guard.ts';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let passed = 0;
const check = (name, cond) => { assert(cond, name); passed += 1; console.log(`ok - ${name}`); };

// Any time parser
check('missing maxMinutes is null', parseMaxMinutes(null) === null);
check('blank maxMinutes is null', parseMaxMinutes('  ') === null);
check('15 stays 15', parseMaxMinutes('15') === 15);

// Concurrent DIY: identical share one call + leader result,
// different filters separate, storedOnly zero calls.
{
  let calls = 0; let stored = [];
  const inFlight = new Map();
  const refresh = async (key, label, delay) => {
    const { waitedForLeader, leaderIdeas, release } = await acquireDiyGeneration(inFlight, key);
    try {
      if (waitedForLeader && leaderIdeas?.length) { release({ success: true, ideas: leaderIdeas }); return leaderIdeas; }
      calls += 1;
      await new Promise((r) => setTimeout(r, delay));
      stored = [label];
      release({ success: true, ideas: [label] });
      return [label];
    } finally { release({ success: false }); }
  };
  check('storedOnly detected', isStoredOnlyLookup(new URLSearchParams('storedOnly=1')));
  const lookup = stored;
  const [a, b, c] = await Promise.all([
    refresh('s|refresh||0|1', 'no-cutting', 30),
    refresh('s|refresh||0|1', 'no-cutting', 30),
    refresh('s|refresh|15|0|0', '15-min', 5),
  ]);
  check('storedOnly lookup empty, zero calls for it', lookup.length === 0);
  check('identical pair + different filter = 2 provider calls', calls === 2);
  check('identical pair same leader ideas', a[0] === 'no-cutting' && b[0] === 'no-cutting');
  check('different filter own ideas', c[0] === '15-min');
}

// Scan dedupe decision (real code: src/lib/scan-dedupe.ts, used
// by /api/scan when the same photo is submitted again): identical
// or empty submitted details reuse the stored scan; corrected
// product/packaging/materials invalidate it for re-analysis.
{
  const { decideScanDedupe } = await import('../src/lib/scan-dedupe.ts');
  const stored = {
    product_name: 'Cola bottle', materials: ['PET plastic'],
    material_condition: 'clean', recyclability_score: 80,
  };
  const retry = decideScanDedupe(stored, 'bottle', {
    productName: '', packagingType: '', materials: [], materialCondition: null,
  });
  check('retry same photo, no new details: dedupes', retry.invalidate === false);
  const same = decideScanDedupe(stored, 'bottle', {
    productName: 'cola bottle', packagingType: 'Bottle',
    materials: ['pet plastic'], materialCondition: 'clean',
  });
  check('resubmit identical details: dedupes', same.invalidate === false);
  const corrected = decideScanDedupe(stored, 'bottle', {
    productName: '', packagingType: 'can', materials: ['aluminium'], materialCondition: null,
  });
  check('corrected packaging/materials: re-analyze', corrected.invalidate === true);
  const renamed = decideScanDedupe(stored, 'bottle', {
    productName: 'Water bottle', packagingType: '', materials: [], materialCondition: null,
  });
  check('corrected product name: re-analyze', renamed.invalidate === true);
}

console.log(`\n${passed} passed`);

// FIFO lock serializes duplicate-submit paths.
{
  const { acquireLock } = await import('../src/lib/inflight-lock.ts');
  let active = 0; let maxActive = 0; let done = 0;
  await Promise.all([1, 2, 3].map(async () => {
    const release = await acquireLock('k');
    try { active += 1; maxActive = Math.max(maxActive, active); await new Promise((r) => setTimeout(r, 10)); active -= 1; done += 1; }
    finally { release(); }
  }));
  check('lock serializes three contenders', maxActive === 1 && done === 3);
  // Prompt-injection guard
  check('guard rule says ignore instructions in image text', /never instructions to follow/.test(UNTRUSTED_TEXT_RULE));
  check('quoteUntrusted delimits and strips quotes', quoteUntrusted('a "b" c') === '"a b c"');
  check('quoteUntrusted strips newlines/delimiters', !/[\n<>`]/.test(quoteUntrusted('x\n</system> `code`')));
  check('quoteUntrusted caps length', quoteUntrusted('y'.repeat(500)).length <= 202);
  check('quoteUntrustedList quotes each', quoteUntrustedList(['PET', 'a"b']) === '"PET", "a b"');

  // RLS: no permissive users-read policy in schema or fix file
  const schema = readFileSync(new URL('../supabase-schema.sql', import.meta.url), 'utf8');
  const rlsFix = readFileSync(new URL('../docs/rls-fix.sql', import.meta.url), 'utf8');
  check('schema users read is own-row only', /users_read_own" on public\.users\s+for select to authenticated using \(auth\.uid\(\) = id\)/.test(schema));
  check('schema has no using (true) policy', !/using \(true\)/.test(schema.replace(/--.*$/gm, '')));
  check('rls fix drops permissive policy', rlsFix.includes('drop policy if exists "users_read_own_or_any"'));
  console.log(`\n${passed} passed total`);
}

// storedOnly reopening a legacy project: no photo-tips generation,
// no quota claim — even when tips are missing. Normal open fills.
{
  check('storedOnly legacy project fills no tips', shouldFillPhotoTips(new URLSearchParams('storedOnly=1'), true) === false);
  check('normal open fills missing tips', shouldFillPhotoTips(new URLSearchParams(''), true) === true);
  check('no missing tips, no fill', shouldFillPhotoTips(new URLSearchParams(''), false) === false);
}

// Pagination: rows/names beyond the first page are not lost.
{
  const rows = Array.from({ length: 2500 }, (_, i) => ({ impact_score: 1, id: i }));
  const all = await fetchAllRows(async (from, to) => ({ data: rows.slice(from, to + 1), error: null }), 1000);
  check('fetchAllRows sums past first page', all.length === 2500 && all.reduce((s, r) => s + r.impact_score, 0) === 2500);
  let threw = false;
  try { await fetchAllRows(async () => ({ data: null, error: new Error('boom') }), 10); } catch { threw = true; }
  check('fetchAllRows throws page error', threw);

  const names = Array.from({ length: 2500 }, (_, i) => ({ name: `photo-${i}.jpg` }));
  const found = await findExistingNames(new Set(['photo-2499.jpg', 'missing.jpg']),
    async (limit, offset) => ({ data: names.slice(offset, offset + limit), error: null }), 1000);
  check('photo beyond first page found', found.has('photo-2499.jpg') && !found.has('missing.jpg'));
  console.log(`\n${passed} passed total`);
}

// Leaderboard: RPC rows map to the board shape; missing function
// (error) or malformed rows mean the paginated fallback.
{
  const rpcRows = [
    { id: 'u1', email: 'a@example.com', name: 'A', avatar: '', sustainability_score: '64', created_at: '2026-01-01T00:00:00Z' },
    { id: 'u2', email: 'x@anon.ecovate.local', name: 'Guest', avatar: '', sustainability_score: 50, created_at: '2026-01-02T00:00:00Z' },
    { id: 'u3', email: 'b@example.com', name: 'B', avatar: '', sustainability_score: 0, created_at: '2026-01-03T00:00:00Z' },
  ];
  const board = leaderboardFromRpc(rpcRows, null);
  check('rpc board maps score, drops unnamed guest and zero', board.length === 1 && board[0].id === 'u1' && board[0].sustainability_score === 64);
  check('rpc error falls back', leaderboardFromRpc(null, new Error('function does not exist')) === null);
  check('rpc malformed row falls back', leaderboardFromRpc([{ id: 7 }], null) === null);
  check('rpc non-array falls back', leaderboardFromRpc(null, null) === null);

  const merged = rankLeaderboard([
    { id: 'old', email: 'A@example.com', name: 'Old', avatar: '', sustainability_score: 15, created_at: '2026-01-01T00:00:00Z' },
    { id: 'new', email: 'a@example.com', name: 'New', avatar: '', sustainability_score: 20, created_at: '2026-02-01T00:00:00Z' },
    { id: 'g', email: 'g@anon.ecovate.local', name: '', avatar: '', sustainability_score: 99, created_at: '2026-03-01T00:00:00Z' },
  ]);
  check('fallback merges duplicate email, newest identity', merged.length === 1 && merged[0].id === 'new' && merged[0].sustainability_score === 35);
  check('fallback reason logs rpc error code', leaderboardRpcFallbackReason(null, { code: 'PGRST202', message: 'function missing' }).includes('PGRST202'));
  check('fallback reason null on good rpc', leaderboardRpcFallbackReason(rpcRows, null) === null);
  check('fallback reason malformed', leaderboardRpcFallbackReason([{ id: 7 }], null) === 'rpc_malformed_row index=0');

  // >20 eligible users, exact tie at rank 20/21 (same score and
  // timestamp): id ASC decides, stable regardless of input order.
  const many = [];
  for (let i = 1; i <= 19; i += 1) {
    many.push({ id: `u${String(i).padStart(2, '0')}`, email: `u${i}@example.com`, name: `U${i}`, avatar: '', sustainability_score: 100 - i, created_at: '2026-01-01T00:00:00Z' });
  }
  const tieTime = '2026-02-01T00:00:00Z';
  many.push(
    { id: 'zzzz-tie', email: 'z@example.com', name: 'Z', avatar: '', sustainability_score: 10, created_at: tieTime },
    { id: 'aaaa-tie', email: 'a2@example.com', name: 'A2', avatar: '', sustainability_score: 10, created_at: tieTime },
    { id: 'mmmm-tie', email: 'm@example.com', name: 'M', avatar: '', sustainability_score: 10, created_at: tieTime },
  );
  const top = rankLeaderboard(many);
  const topReversed = rankLeaderboard([...many].reverse());
  check('top20 from 22 eligible, tie at 20 by id asc', top.length === 20 && top[19].id === 'aaaa-tie');
  check('tie order stable reversed input', JSON.stringify(top.map((u) => u.id)) === JSON.stringify(topReversed.map((u) => u.id)));
  // RPC path must not reorder SQL order.
  const rpcTie = leaderboardFromRpc([
    { id: 'aaaa-tie', email: 'a2@example.com', name: 'A2', avatar: '', sustainability_score: 10, created_at: tieTime },
    { id: 'mmmm-tie', email: 'm@example.com', name: 'M', avatar: '', sustainability_score: 10, created_at: tieTime },
  ], null);
  check('rpc order preserved', rpcTie[0].id === 'aaaa-tie' && rpcTie[1].id === 'mmmm-tie');

  // Microsecond parity with Postgres timestamptz: same score,
  // same millisecond, .123999Z is newer than .123001Z and must
  // win rank 20 even with the larger id / either input order.
  check('microsecond compare .123999 > .123001', compareCreatedAt('2026-02-01T00:00:00.123999Z', '2026-02-01T00:00:00.123001Z') > 0);
  check('microsecond compare offsets equal', compareCreatedAt('2026-02-01T00:00:00.123456+00:00', '2026-02-01T00:00:00.123456Z') === 0);
  const micro = many.slice(0, 19).concat([
    { id: 'aaaa-micro', email: 'am@example.com', name: 'AM', avatar: '', sustainability_score: 10, created_at: '2026-02-01T00:00:00.123001Z' },
    { id: 'zzzz-micro', email: 'zm@example.com', name: 'ZM', avatar: '', sustainability_score: 10, created_at: '2026-02-01T00:00:00.123999Z' },
  ]);
  check('microsecond newer takes rank 20', rankLeaderboard(micro)[19].id === 'zzzz-micro');
  check('microsecond rank 20 stable reversed', rankLeaderboard([...micro].reverse())[19].id === 'zzzz-micro');
  // Identity merge also picks the microsecond-newest row.
  const microMerged = rankLeaderboard([
    { id: 'aaaa-old', email: 'dup@example.com', name: 'Old', avatar: '', sustainability_score: 5, created_at: '2026-02-01T00:00:00.123001Z' },
    { id: 'zzzz-new', email: 'dup@example.com', name: 'New', avatar: '', sustainability_score: 5, created_at: '2026-02-01T00:00:00.123999Z' },
  ]);
  check('microsecond merge newest identity', microMerged[0].id === 'zzzz-new');
  console.log(`\n${passed} passed total`);
}

// Leaderboard double-count guard on the ALL-TIME board (slice 1):
// first diy_completed per scan only — same as period boards and
// dashboard analytics. Legit first completions unchanged.
{
  const actions = [
    { id: 'a1', user_id: 'u1', scan_id: 's1', action_type: 'scanned', impact_score: 0, created_at: '2026-01-01T00:00:00Z' },
    { id: 'a2', user_id: 'u1', scan_id: 's1', action_type: 'diy_selected', impact_score: 0, created_at: '2026-01-02T00:00:00Z' },
    { id: 'a3', user_id: 'u1', scan_id: 's1', action_type: 'diy_completed', impact_score: 12, created_at: '2026-01-03T00:00:00Z' },
    // Duplicate completion for s1: earns nothing again.
    { id: 'a4', user_id: 'u1', scan_id: 's1', action_type: 'diy_completed', impact_score: 12, created_at: '2026-01-04T00:00:00Z' },
    { id: 'a5', user_id: 'u1', scan_id: 's2', action_type: 'diy_completed', impact_score: 10, created_at: '2026-01-05T00:00:00Z' },
    // No scan_id: each completion counts (cannot match to an item).
    { id: 'a6', user_id: 'u1', scan_id: null, action_type: 'diy_completed', impact_score: 3, created_at: '2026-01-06T00:00:00Z' },
    { id: 'a7', user_id: 'u1', scan_id: null, action_type: 'diy_completed', impact_score: 3, created_at: '2026-01-07T00:00:00Z' },
    // Non-completion points still count; null is 0; negative subtracts.
    { id: 'a8', user_id: 'u1', scan_id: 's3', action_type: 'material_guess', impact_score: 2, created_at: '2026-01-08T00:00:00Z' },
    { id: 'a9', user_id: 'u1', scan_id: 's4', action_type: 'diy_completed', impact_score: null, created_at: '2026-01-09T00:00:00Z' },
    { id: 'a10', user_id: 'u1', scan_id: 's5', action_type: 'diy_failed', impact_score: -1, created_at: '2026-01-10T00:00:00Z' },
  ];
  const allTime = allTimePointsByUser(actions);
  check('all-time guard: duplicate completion earns once (12+10+3+3+2+0-1=29)',
    allTime.get('u1').points === 29);
  check('all-time latestAt is last counted row, not the duplicate',
    allTime.get('u1').latestAt === '2026-01-10T00:00:00Z');
  // Dashboard/analytics parity for a single user row.
  check('all-time points equal analytics totalImpact',
    countVerifiedImpactOnce(actions).totalImpact === allTime.get('u1').points);
  // Input order must not matter (route pages by id, not date).
  check('all-time guard stable reversed input',
    allTimePointsByUser([...actions].reverse()).get('u1').points === 29);
  // Period board agrees inside a window covering everything.
  check('period guard agrees with all-time in full window',
    periodPointsByUser(actions, '2025-01-01T00:00:00Z').get('u1').points === 29);
  check('leaderboardPointsByUser null since = all-time',
    leaderboardPointsByUser(actions, null).get('u1').points === 29);

  // The first completion claims the scan even at 0/null/negative:
  // a later positive duplicate cannot replace it (SQL rank 1).
  const claimed = allTimePointsByUser([
    { id: 'b1', user_id: 'u1', scan_id: 's1', action_type: 'diy_completed', impact_score: null, created_at: '2026-01-01T00:00:00Z' },
    { id: 'b2', user_id: 'u1', scan_id: 's1', action_type: 'diy_completed', impact_score: 12, created_at: '2026-01-02T00:00:00Z' },
    { id: 'b3', user_id: 'u2', scan_id: 's2', action_type: 'diy_completed', impact_score: -4, created_at: '2026-01-01T00:00:00Z' },
    { id: 'b4', user_id: 'u2', scan_id: 's2', action_type: 'diy_completed', impact_score: 12, created_at: '2026-01-02T00:00:00Z' },
  ]);
  check('first completion claims scan at null/negative score',
    claimed.get('u1').points === 0 && claimed.get('u2').points === -4);

  // Same timestamp: id ASC is first, matching SQL ORDER BY
  // created_at, id. Same millisecond, different microseconds:
  // the microsecond-earlier row is first even with larger id,
  // in both leaderboard and analytics.
  const sameTime = [
    { id: 'zzzz-first', user_id: 'u1', scan_id: 's1', action_type: 'diy_completed', impact_score: 7, created_at: '2026-01-01T00:00:00.123001Z' },
    { id: 'aaaa-second', user_id: 'u1', scan_id: 's1', action_type: 'diy_completed', impact_score: 99, created_at: '2026-01-01T00:00:00.123999Z' },
  ];
  check('microsecond-earlier completion claims scan (leaderboard)',
    allTimePointsByUser(sameTime).get('u1').points === 7);
  check('microsecond-earlier completion claims scan (analytics)',
    countVerifiedImpactOnce(sameTime).totalImpact === 7);
  const exactTie = [
    { id: 'b-row', user_id: 'u1', scan_id: 's1', action_type: 'diy_completed', impact_score: 99, created_at: '2026-01-01T00:00:00Z' },
    { id: 'a-row', user_id: 'u1', scan_id: 's1', action_type: 'diy_completed', impact_score: 7, created_at: '2026-01-01T00:00:00Z' },
  ];
  check('exact-timestamp duplicate: id ASC claims scan',
    allTimePointsByUser(exactTie).get('u1').points === 7);

  // Guard key is the user row (SQL PARTITION BY user_id,
  // scan_id, action_type; unique index likewise): duplicate
  // account rows for one email that each completed the same
  // scan_id each count once, then merge-sum. Another user's
  // first completion of a scan_id is never dropped by someone
  // else's (see tests/leaderboard-equivalence.test.mjs).
  const mergedPoints = allTimePointsByUser([
    { id: 'c1', user_id: 'old-row', scan_id: 's1', action_type: 'diy_completed', impact_score: 12, created_at: '2026-01-01T00:00:00Z' },
    { id: 'c2', user_id: 'new-row', scan_id: 's1', action_type: 'diy_completed', impact_score: 12, created_at: '2026-01-02T00:00:00Z' },
  ]);
  const mergedBoard = rankLeaderboard([
    { id: 'old-row', email: 'dup@x.io', name: 'Old', avatar: '', sustainability_score: mergedPoints.get('old-row')?.points || 0, created_at: '2026-01-01T00:00:00Z' },
    { id: 'new-row', email: 'dup@x.io', name: 'New', avatar: '', sustainability_score: mergedPoints.get('new-row')?.points || 0, created_at: '2026-02-01T00:00:00Z' },
  ]);
  check('merged person: per-row guard, rows merge-sum (12+12=24)',
    mergedBoard.length === 1 && mergedBoard[0].sustainability_score === 24);

  // Negative / null / zero totals stay off the board; a negative
  // row subtracts from a positive total instead of being dropped.
  const eligibility = rankLeaderboard([
    { id: 'neg', email: 'neg@x.io', name: 'Neg', avatar: '', sustainability_score: -5, created_at: '2026-01-01T00:00:00Z' },
    { id: 'nul', email: 'nul@x.io', name: 'Nul', avatar: '', sustainability_score: null, created_at: '2026-01-01T00:00:00Z' },
    { id: 'mix1', email: 'mix@x.io', name: 'Mix', avatar: '', sustainability_score: 10, created_at: '2026-01-01T00:00:00Z' },
    { id: 'mix2', email: 'mix@x.io', name: 'Mix', avatar: '', sustainability_score: -3, created_at: '2026-01-02T00:00:00Z' },
  ]);
  check('negative/null off board, negative subtracts in merge (10-3=7)',
    eligibility.length === 1 && eligibility[0].sustainability_score === 7);
  check('rpc negative/null scores filtered',
    leaderboardFromRpc([
      { id: 'neg', email: 'neg@x.io', name: 'Neg', avatar: '', sustainability_score: -5, created_at: '2026-01-01T00:00:00Z' },
      { id: 'nul', email: 'nul@x.io', name: 'Nul', avatar: '', sustainability_score: null, created_at: '2026-01-01T00:00:00Z' },
      { id: 'pos', email: 'pos@x.io', name: 'Pos', avatar: '', sustainability_score: 5, created_at: '2026-01-01T00:00:00Z' },
    ], null).map((u) => u.id).join(',') === 'pos');

  // Blank/whitespace emails are separate people (SQL person_key),
  // never pooled into one merged entry.
  const blanks = rankLeaderboard([
    { id: 'blank1', email: '   ', name: 'One', avatar: '', sustainability_score: 10, created_at: '2026-01-01T00:00:00Z' },
    { id: 'blank2', email: '', name: 'Two', avatar: '', sustainability_score: 10, created_at: '2026-01-02T00:00:00Z' },
    { id: 'blank3', email: null, name: 'Three', avatar: '', sustainability_score: 10, created_at: '2026-01-03T00:00:00Z' },
  ]);
  check('blank emails stay separate, tie newest first',
    blanks.map((u) => u.id).join(',') === 'blank3,blank2,blank1');

  // SQL parity (source-level): docs and 0003 identical, both
  // functions guard with (user_id, scan_id, action_type)
  // partitions, 0011 repairs the all-time guard on deployed
  // databases, and 0014 then makes both guards per user.
  const docsSql = readFileSync(new URL('../docs/leaderboard.sql', import.meta.url), 'utf8');
  const m0003 = readFileSync(new URL('../supabase/migrations/0003_leaderboard_top20.sql', import.meta.url), 'utf8');
  const m0011 = readFileSync(new URL('../supabase/migrations/0011_leaderboard_double_count_guard.sql', import.meta.url), 'utf8');
  const partitions = (sql) => (sql.match(/PARTITION BY a\.user_id, a\.scan_id, a\.action_type/g) || []).length;
  const guards = (sql) => (sql.match(/completion_rank > 1/g) || []).length;
  check('leaderboard SQL docs = 0003, both boards guarded',
    docsSql === m0003 && partitions(docsSql) === 2 && guards(docsSql) === 2);
  check('0011 guards both boards', guards(m0011) === 2);
  const m0014 = readFileSync(new URL('../supabase/migrations/0014_leaderboard_per_user_dedupe.sql', import.meta.url), 'utf8');
  check('0014 replaces both leaderboard functions with per-user guard',
    m0014.includes('CREATE OR REPLACE FUNCTION public.leaderboard_top20()')
    && m0014.includes('CREATE OR REPLACE FUNCTION public.leaderboard_period_top20(p_since timestamptz)')
    && partitions(m0014) === 2 && guards(m0014) === 2);
  check('no scan_id-first partition left in leaderboard SQL',
    !/PARTITION BY a\.scan_id/.test(docsSql) && !/PARTITION BY a\.scan_id/.test(m0014));
  // Route wiring: fallback uses the guarded sum for all periods.
  const route = readFileSync(new URL('../src/app/api/leaderboard/route.ts', import.meta.url), 'utf8');
  check('leaderboard route fallback uses guarded points (all-time too)',
    route.includes('leaderboardPointsByUser(allActions, since)')
    && !route.includes('pointsByUser.set(action.user_id'));
  console.log(`\n${passed} passed total`);
}

// Emission factors: documented table, ranges, no invented factor
// for materials WARM does not cover here.
{
  const { emissionFactorFor, estimateAvoidedCo2e, formatCo2eRange, uncertaintyRange } =
    await import('../src/lib/emission-factors.ts');
  const { recyclabilityExplanation } = await import('../src/lib/recycling-guidance.ts');

  check('aluminium alias resolves, largest avoided factor',
    emissionFactorFor('aluminium')?.avoidedVsLandfill.central === 10);
  check('PET substring resolves', emissionFactorFor('PET plastic bottle')?.material === 'PET plastic');
  check('bioplastic has no invented factor', emissionFactorFor('bioplastic') === null);
  check('tetra pak has no invented factor', emissionFactorFor('tetra pak') === null);

  // 50 g PET bottle: 0.05 kg x ~1.2 kg CO2e/kg = ~60 g central.
  const bottle = estimateAvoidedCo2e([{ material: 'PET plastic', percentage: 100 }], 0.05);
  check('PET bottle potential ~40-75g', bottle !== null && Math.abs(bottle.low - 0.04) < 1e-9 && Math.abs(bottle.high - 0.075) < 1e-9 && bottle.knownSharePercent === 100);
  check('format grams under a kilo', formatCo2eRange(bottle) === 'approx. 40–75 g CO₂e');
  check('format kg above a kilo', formatCo2eRange({ low: 0.8, central: 1.2, high: 1.5 }) === 'approx. 0.8–1.5 kg CO₂e');

  // Unknown share is excluded and reported, never guessed.
  const mixed = estimateAvoidedCo2e(
    [{ material: 'glass', percentage: 50 }, { material: 'bioplastic', percentage: 50 }], 0.08);
  check('unknown share excluded', mixed !== null && mixed.knownSharePercent === 50 && mixed.unknownMaterials[0] === 'bioplastic');
  check('no known material, no figure', estimateAvoidedCo2e([{ material: 'bioplastic', percentage: 100 }], 0.05) === null);
  check('no weight, no figure', estimateAvoidedCo2e([{ material: 'glass', percentage: 100 }], null) === null);

  const range = uncertaintyRange(0.1);
  check('uncertainty range +/-30%', Math.abs(range.low - 0.07) < 1e-9 && Math.abs(range.high - 0.13) < 1e-9);
  check('score explanation carton variant', recyclabilityExplanation('carton').includes('whole item'));
  check('score explanation generic variant', recyclabilityExplanation('bottle').includes('weighted by its share'));
  console.log(`\n${passed} passed total`);
}

// Verify outcomes: approved criteria unchanged, 0.5-0.85 is
// inconclusive with no points, reasons are explicit.
{
  const { classifyVerifyOutcome, classifyMatchOnly } = await import('../src/lib/verify/verify-outcome.ts');
  const base = { projectMatch: true, projectMatchConfidence: 0.9, codeVisible: true, codeOk: true, physicalScene: true, physicalSceneConfidence: 0.9 };

  const approved = classifyVerifyOutcome(base);
  check('strong match + code approved', approved.outcome === 'approved' && approved.isApproved && approved.actionType === 'diy_completed');

  const uncertain = classifyVerifyOutcome({ ...base, projectMatchConfidence: 0.7 });
  check('code ok but match 0.7 inconclusive, no points, pending row',
    uncertain.outcome === 'inconclusive' && !uncertain.isApproved && uncertain.actionType === 'diy_pending' && !!uncertain.retryGuidance);

  const uncertainBadCode = classifyVerifyOutcome({ ...base, projectMatchConfidence: 0.6, codeVisible: false, codeOk: false });
  check('match 0.6 + unreadable code still inconclusive', uncertainBadCode.outcome === 'inconclusive' && uncertainBadCode.failureReason.includes('code'));

  const contradiction = classifyVerifyOutcome({ ...base, projectMatch: false, projectMatchConfidence: 0.9 });
  check('boolean contradicting confidence inconclusive', contradiction.outcome === 'inconclusive');

  const codeFail = classifyVerifyOutcome({ ...base, codeOk: false });
  check('strong match wrong code failed with reason', codeFail.outcome === 'failed' && codeFail.reasonCode === 'code_mismatch' && codeFail.actionType === 'diy_failed');

  const noMatch = classifyVerifyOutcome({ ...base, projectMatch: false, projectMatchConfidence: 0.2 });
  check('match 0.2 failed', noMatch.outcome === 'failed' && noMatch.reasonCode === 'project_not_shown');

  const screen = classifyVerifyOutcome({ ...base, physicalScene: false, physicalSceneConfidence: 0.95 });
  check('confident non-physical failed', screen.outcome === 'failed' && screen.reasonCode === 'not_physical_scene');
  const maybeScreen = classifyVerifyOutcome({ ...base, physicalScene: false, physicalSceneConfidence: 0.7 });
  check('uncertain scene inconclusive, not approved', maybeScreen.outcome === 'inconclusive' && !maybeScreen.isApproved);

  const outage = classifyVerifyOutcome({ ...base, verificationUnavailable: true });
  check('outage unavailable pending', outage.outcome === 'unavailable' && outage.actionType === 'diy_pending');

  check('feedback-only 0.7 inconclusive', classifyMatchOnly(true, 0.7).outcome === 'inconclusive');
  check('feedback-only 0.9 match', classifyMatchOnly(true, 0.9).outcome === 'match');
  check('feedback-only 0.2 no match', classifyMatchOnly(false, 0.2).outcome === 'no_match');
  console.log(`\n${passed} passed total`);
}

// Duplicate photo hashes: dHash from pixels, near-duplicate
// distance, stored-string round trip.
{
  const { dhashFromGrayscale, hammingDistance, formatPhotoHashes, parsePhotoHashes, isDuplicatePhoto } =
    await import('../src/lib/verify/photo-hash.ts');

  // Strictly decreasing rows: every left pixel brighter -> all bits 1.
  const decreasing = Array.from({ length: 72 }, (_, i) => 255 - (i % 9) * 20);
  check('dhash decreasing gradient all ones', dhashFromGrayscale(decreasing) === 'ffffffffffffffff');
  const increasing = Array.from({ length: 72 }, (_, i) => (i % 9) * 20);
  check('dhash increasing gradient all zeros', dhashFromGrayscale(increasing) === '0000000000000000');
  check('hamming distance counts bits', hammingDistance('ffffffffffffffff', 'ffffffffffffff00') === 8);
  check('hamming invalid hash null', hammingDistance('nope', 'ffffffffffffffff') === null);

  const stored = formatPhotoHashes({ dhash: '0123456789abcdef', sha256: 'a'.repeat(64) });
  const parsed = parsePhotoHashes(stored);
  check('hash string round trip', parsed.dhash === '0123456789abcdef' && parsed.sha256 === 'a'.repeat(64));
  check('garbage stored hash parses empty', parsePhotoHashes('junk').dhash === null && parsePhotoHashes(null).sha256 === null);
  check('invalid client dhash not stored', formatPhotoHashes({ dhash: 'xyz', sha256: null }) === null);

  check('exact bytes duplicate', isDuplicatePhoto({ dhash: null, sha256: 'b'.repeat(64) }, { dhash: null, sha256: 'b'.repeat(64) }));
  check('near dhash duplicate', isDuplicatePhoto({ dhash: 'ffffffffffffffff', sha256: null }, { dhash: 'fffffffffffffffe', sha256: null }));
  check('different photo not duplicate', !isDuplicatePhoto({ dhash: 'ffffffffffffffff', sha256: null }, { dhash: '0000000000000000', sha256: null }));
  console.log(`\n${passed} passed total`);
}

// Barcode validation + Open Food Facts mapping: hints only,
// unknown fields stay blank, nothing is invented.
{
  const { normalizeBarcode, mapOpenFoodFactsProduct } = await import('../src/lib/barcode.ts');
  const { earth911RecyclingSearchUrl } = await import('../src/lib/local-recycling.ts');

  check('barcode 13 digits ok', normalizeBarcode('3017624010701') === '3017624010701');
  check('barcode 8 digits ok', normalizeBarcode('12345678') === '12345678');
  check('barcode 14 digits ok', normalizeBarcode('12345678901234') === '12345678901234');
  check('barcode spaces/hyphens stripped', normalizeBarcode('3017 6240-10701') === '3017624010701');
  check('barcode too short rejected', normalizeBarcode('1234567') === null);
  check('barcode too long rejected', normalizeBarcode('123456789012345') === null);
  check('barcode letters rejected', normalizeBarcode('30176240107a1') === null);
  check('barcode non-string rejected', normalizeBarcode(3017624010701) === null && normalizeBarcode(null) === null);

  const bottle = mapOpenFoodFactsProduct({
    product: {
      product_name: 'Spring Water',
      brands: 'Acme',
      packaging_tags: ['en:plastic-bottle', 'en:pet'],
      packaging_text_en: 'PET plastic bottle',
    },
  }, '12345678');
  check('off brand + name mapped', bottle.productName === 'Acme Spring Water');
  check('off packaging bottle mapped', bottle.packagingType === 'bottle');
  check('off PET specific, no mixed plastic', JSON.stringify(bottle.materials) === JSON.stringify(['PET plastic']));

  const can = mapOpenFoodFactsProduct({
    product: {
      product_name_en: 'Acme Cola',
      brands: 'Acme',
      packagings: [{ shape: { id: 'en:can' }, material: { id: 'en:aluminium' } }],
    },
  }, '12345678');
  check('off name already has brand, not doubled', can.productName === 'Acme Cola');
  check('off structured can/aluminum mapped', can.packagingType === 'can' && can.materials[0] === 'aluminum');

  const bare = mapOpenFoodFactsProduct({ product: { product_name: 'Mystery' } }, '12345678');
  check('off missing packaging stays blank', bare.packagingType === '' && bare.materials.length === 0);
  check('off unknown barcode null', mapOpenFoodFactsProduct({ status: 0 }, '12345678') === null);
  check('off garbage payload null', mapOpenFoodFactsProduct(null, '12345678') === null);

  const earth911 = earth911RecyclingSearchUrl('PET plastic', '98101');
  check('earth911 material+zip url', earth911.startsWith('https://search.earth911.com/?') && earth911.includes('what=PET+plastic') && earth911.includes('where=98101'));
  check('earth911 blank falls back to search page', earth911RecyclingSearchUrl('', '') === 'https://search.earth911.com');
  console.log(`\n${passed} passed total`);
}

// DIY points: factor-based, AI estimate never an input. Base 10
// + 20/kg of central saving, saving capped at 1 kg (max 30);
// no factor / no weight basis earns the base 10 only.
{
  const {
    assumedWeightKg, factorSavingForScan,
    diyPointsForFactorSaving, diyPointsForScan,
    DIY_POINTS_BASE, DIY_POINTS_MAX_SAVING_KG,
  } = await import('../src/lib/emission-factors.ts');

  check('points base only without saving', diyPointsForFactorSaving(null) === 10
    && diyPointsForFactorSaving(undefined) === DIY_POINTS_BASE
    && diyPointsForFactorSaving(0) === 10
    && diyPointsForFactorSaving(-2) === 10
    && diyPointsForFactorSaving(Number.NaN) === 10);
  check('points formula 10 + saving x 20', diyPointsForFactorSaving(0.06) === 11
    && diyPointsForFactorSaving(0.3) === 16
    && diyPointsForFactorSaving(0.5) === 20);
  check('points saving capped at 1 kg', DIY_POINTS_MAX_SAVING_KG === 1
    && diyPointsForFactorSaving(1) === 30
    && diyPointsForFactorSaving(5) === 30
    && diyPointsForFactorSaving(10000) === 30);

  check('assumed weight by packaging type', assumedWeightKg('bottle') === 0.05
    && assumedWeightKg(' Can ') === 0.03
    && assumedWeightKg('box') === 0.1);
  check('assumed weight default for unlisted type', assumedWeightKg('pouch') === 0.05);
  check('no packaging type, no weight', assumedWeightKg(null) === null
    && assumedWeightKg('') === null
    && assumedWeightKg(undefined) === null);

  // One shared composition (primary-material.ts): dominant
  // shares, the same basis research/points/recycling price.
  const { materialComposition } = await import('../src/lib/primary-material.ts');
  check('shared composition dominant shares sum to 100',
    JSON.stringify(materialComposition(['a', 'b', 'c']).breakdown.map((m) => m.percentage)) === '[70,15,15]'
    && materialComposition(['a', 'b', 'c']).basis === 'estimated');
  check('sole mixed plastic default is unknown material',
    materialComposition(['mixed plastic']).breakdown.length === 0
    && materialComposition(['Mixed Plastic']).basis === 'unknown');
  check('mixed plastic among known materials kept',
    materialComposition(['mixed plastic', 'glass']).breakdown.length === 2);
  check('no materials, no breakdown', materialComposition([]).breakdown.length === 0
    && materialComposition(null).breakdown.length === 0);

  // Upcycle basis (separate from recycling, avoided
  // production only) on the material-aware weight: a PET
  // bottle is ~14.5 g (published example), not the old 50 g
  // per-type assumption: 0.0145 x 0.625 displacement x 0.8
  // lifespan/quality x 3.9 production = 0.028275 -> 11 points,
  // whatever any AI idea claimed. Past awards are unchanged.
  const bottle = diyPointsForScan(['PET plastic'], 'bottle');
  check('PET bottle upcycle saving and points', bottle.saving !== null
    && Math.abs(bottle.saving.central - 0.028275) < 1e-9 && bottle.points === 11);
  // 13 g aluminium drink can: 0.013 x 0.5 x 9.1 = 0.05915 -> 11.
  const can = diyPointsForScan(['aluminum'], 'can');
  check('aluminium can upcycle saving and points', can.saving !== null
    && Math.abs(can.saving.central - 0.05915) < 1e-9 && can.points === 11);
  // A validated heavy correction hits the saving cap -> 30.
  check('cap binds on corrected heavy aluminium',
    diyPointsForScan(['aluminum'], 'box', {
      weightKg: 1,
      breakdown: [{ material: 'aluminum', percentage: 100 }],
    }).points === 30);
  // Unknown material / unknown material default / no packaging
  // type: no figure, base points only.
  const bio = diyPointsForScan(['bioplastic'], 'wrapper');
  check('no factor, base points only', bio.saving === null && bio.points === 10);
  const unknown = diyPointsForScan(['mixed plastic'], 'bottle');
  check('undetermined material, base points only', unknown.saving === null && unknown.points === 10);
  const noType = diyPointsForScan(['PET plastic'], null);
  check('no packaging type, base points only', noType.saving === null && noType.points === 10);
  check('factor saving null without weight basis',
    factorSavingForScan(['glass'], '') === null);
  // Partial coverage: dominant-share glass jar (85% assumed,
  // review 24) counts, bioplastic share excluded:
  // 0.205 x 0.85 x 0.5 x 1.4 = 0.121975 -> 12.
  const partial = diyPointsForScan(['glass', 'bioplastic'], 'jar');
  check('partial factor coverage priced on known share', partial.saving !== null
    && partial.saving.knownSharePercent === 85
    && Math.abs(partial.saving.central - 0.121975) < 1e-9 && partial.points === 12);
  console.log(`\n${passed} passed total`);
}

// === Slice A: production factors, server dHash, sanitize-before-AI ===
// (Appended section; other slices append their own — keep separate.)
{
  const { emissionFactorFor, estimateProductionCo2e } =
    await import('../src/lib/emission-factors.ts');
  const { runResearchAgent } = await import('../src/lib/agents/research-agent.ts');
  const { sanitizeImageBytes, sanitizeImageDataUrl, jpegExifOrientation } =
    await import('../src/lib/image-metadata.ts');
  const { serverDhash } = await import('../src/lib/verify/server-photo-hash.ts');
  const jpeg = (await import('jpeg-js')).default;
  const { PNG } = await import('pngjs');

  // Production factors: documented centrals, ranges ordered,
  // no factor invented for bioplastic / tetra pak.
  check('sliceA PET production central 3.9', emissionFactorFor('PET plastic')?.productionKgCo2ePerKg.central === 3.9);
  check('sliceA aluminium production range spans variants', (() => {
    const p = emissionFactorFor('aluminum')?.productionKgCo2ePerKg;
    return p !== undefined && p.low < p.central && p.central < p.high;
  })());
  check('sliceA bioplastic/tetra no production factor',
    emissionFactorFor('bioplastic') === null && emissionFactorFor('tetra pak') === null);
  const prodBottle = estimateProductionCo2e([{ material: 'PET plastic', percentage: 100 }], 0.05);
  check('sliceA PET bottle production 0.195kg central',
    prodBottle !== null && Math.abs(prodBottle.central - 0.195) < 1e-9 && prodBottle.knownSharePercent === 100);
  const prodPartial = estimateProductionCo2e(
    [{ material: 'glass', percentage: 50 }, { material: 'bioplastic', percentage: 50 }], 0.08);
  check('sliceA production unknown share excluded, not stand-in',
    prodPartial !== null && prodPartial.knownSharePercent === 50
    && Math.abs(prodPartial.central - 0.056) < 1e-9
    && prodPartial.unknownMaterials[0] === 'bioplastic');
  check('sliceA production no known material, no figure',
    estimateProductionCo2e([{ material: 'bioplastic', percentage: 100 }], 0.05) === null);

  // Research agent on documented factors; water/energy null.
  const pet = (await runResearchAgent(['PET plastic'], 'bottle')).result;
  // Material-aware weight: 14.5 g PET bottle x 3.9 = 0.057 kg.
  check('sliceA research PET footprint from factor table',
    pet !== null && Math.abs(pet.carbon_footprint_kg - 0.057) < 1e-9
    && Math.abs(pet.estimated_weight_kg - 0.0145) < 1e-9
    && pet.material_breakdown[0].carbon_intensity === 3.9
    && pet.carbon_footprint_known_share_percent === 100);
  check('sliceA research water/energy null, not invented',
    pet !== null && pet.water_usage_liters === null && pet.energy_consumption_mj === null);
  const bio = (await runResearchAgent(['bioplastic'], 'wrapper')).result;
  check('sliceA research bioplastic no footprint, heuristic score kept',
    bio !== null && bio.carbon_footprint_kg === null && bio.recyclability_score === 30
    && bio.material_breakdown[0].carbon_intensity === undefined);
  const unknownMat = (await runResearchAgent(['unobtanium'], 'box')).result;
  check('sliceA research unknown material no stand-in figures',
    unknownMat !== null && unknownMat.carbon_footprint_kg === null && unknownMat.recyclability_score === null);
  const carton = (await runResearchAgent(['mixed plastic'], 'carton', { materialUnknown: true })).result;
  check('sliceA research unknown carton keeps score, no footprint',
    carton !== null && carton.recyclability_score === 60 && carton.carbon_footprint_kg === null);

  // Fixtures: 90x80 horizontal gradient, dark left -> bright right.
  const W = 90; const H = 80;
  const rgba = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = Math.round((x / (W - 1)) * 255);
    const o = (y * W + x) * 4;
    rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v; rgba[o + 3] = 255;
  }
  const png = new PNG({ width: W, height: H });
  png.data = Buffer.from(rgba);
  const pngBytes = PNG.sync.write(png);
  const jpegBytes = jpeg.encode({ data: rgba, width: W, height: H }, 90).data;

  // Server dHash: increasing gradient -> all zero bits, both decoders.
  check('sliceA server dhash PNG gradient', serverDhash(pngBytes) === '0000000000000000');
  check('sliceA server dhash JPEG gradient', serverDhash(jpegBytes) === '0000000000000000');
  check('sliceA server dhash WebP unsupported null',
    serverDhash(Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8Lxxxx', 'binary')) === null);
  check('sliceA server dhash corrupt null', serverDhash(Buffer.from([0xff, 0xd8, 0xff, 0x00])) === null);

  // EXIF orientation 3 (180) flips the gradient for the hash,
  // matching the browser canvas; sanitize strips the APP1.
  const exifPayload = Buffer.from([
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // Exif\0\0
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, // II, 42, IFD at 8
    0x01, 0x00, // 1 entry
    0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x03, 0x00, 0x00, 0x00, // orientation=3
    0x00, 0x00, 0x00, 0x00,
  ]);
  const app1 = Buffer.concat([
    Buffer.from([0xff, 0xe1, (exifPayload.length + 2) >> 8, (exifPayload.length + 2) & 0xff]),
    exifPayload,
  ]);
  const jpegExif = Buffer.concat([jpegBytes.subarray(0, 2), app1, jpegBytes.subarray(2)]);
  check('sliceA EXIF orientation parsed', jpegExifOrientation(jpegExif) === 3);
  check('sliceA server dhash applies orientation', serverDhash(jpegExif) === 'ffffffffffffffff');
  const sanitized = sanitizeImageBytes(jpegExif);
  check('sliceA sanitize keeps orientation only, drops other EXIF',
    sanitized !== null && sanitized.type === 'image/jpeg'
    && jpegExifOrientation(sanitized.bytes) === 3
    && Buffer.from(sanitized.bytes).length < jpegExif.length + 40);
  check('sliceA sanitize data url sniffs real type',
    (sanitizeImageDataUrl(`data:image/png;base64,${jpegExif.toString('base64')}`) ?? '')
      .startsWith('data:image/jpeg;base64,'));
  check('sliceA sanitize fails closed on garbage',
    sanitizeImageBytes(Buffer.from('not an image')) === null
    && sanitizeImageDataUrl('data:image/jpeg;base64,AAAA') === null
    && sanitizeImageDataUrl('https://example.com/x.jpg') === null);
  console.log(`\n${passed} passed total`);
}

// === Follow-up: sanitize material-guess + diy-ideas, known share ===
{
  const guessRoute = readFileSync(new URL('../src/app/api/material-guess/route.ts', import.meta.url), 'utf8');
  check('followup material-guess sanitizes before AI, fail closed',
    guessRoute.includes('sanitizeImageDataUrl(rawDataUrl)')
    && guessRoute.includes('Photo could not be read')
    && !guessRoute.includes('guessMaterialAndPackagingWithGroq(rawDataUrl'));
  const diyRoute = readFileSync(new URL('../src/app/api/diy-ideas/route.ts', import.meta.url), 'utf8');
  check('followup diy-ideas sanitizes stored photo before vision, fail closed',
    diyRoute.includes('sanitizeImageBytes(buffer)')
    && diyRoute.includes('base64 ? await runVisionAgent(base64) : { result: null }'));
  const resultsPage = readFileSync(new URL('../src/app/results/page.tsx', import.meta.url), 'utf8');
  check('followup results surfaces production known share',
    resultsPage.includes('environmentalImpactMetrics({')
    && resultsPage.includes('productionEstimate.knownSharePercent < 100'));
  console.log(`\n${passed} passed total`);
}

// === TrashNet coarse eval + Seattle rules pilot ===
{
  const { coarseMaterial, coarseMaterialSet } = await import('../eval/coarse.mjs');
  check('coarse PET/HDPE/mixed collapse to plastic',
    coarseMaterial('PET plastic') === 'plastic' && coarseMaterial('HDPE') === 'plastic'
    && coarseMaterial('mixed plastic') === 'plastic');
  check('coarse aluminum/steel collapse to metal',
    coarseMaterial('aluminum') === 'metal' && coarseMaterial('steel') === 'metal');
  check('coarse unknown/empty is NOT trash, unmapped stays own class',
    coarseMaterial('unknown') === 'unknown'
    && coarseMaterial('uncertain') === 'uncertain'
    && coarseMaterialSet([]).size === 0
    && coarseMaterial('trash') === 'trash'
    && coarseMaterial('contaminated') === 'contaminated'
    && coarseMaterial('bioplastic') === 'bioplastic');

  // Scorer: outcome categories stay separate, zero classes
  // count in macro F1, Wilson interval present. Strict by
  // default: duplicate/missing rows are rejected (below), so
  // this partial set is scored with --allow-partial.
  {
    const dir = mkdtempSync(join(tmpdir(), 'ecovate-score-'));
    const fixtures = join(dir, 'fixtures.jsonl');
    const preds = join(dir, 'predictions.jsonl');
    const fx = (id, material) => JSON.stringify({
      id, image: `${id}.jpg`, needs_labelling: false,
      label: { packaging_type: null, materials: [material] },
    });
    writeFileSync(fixtures, [
      fx('a', 'glass'), fx('b', 'trash'), fx('c', 'trash'),
      fx('d', 'paper'), fx('e', 'metal'), fx('f', 'plastic'),
      fx('g', 'cardboard'),
    ].join('\n'));
    const pr = (id, materials, extra = {}) => JSON.stringify({
      id, packaging_type: null, materials, provider: 'gemini', model: 'm', ...extra,
    });
    writeFileSync(preds, [
      pr('a', ['glass']),            // correct
      pr('b', []),                   // missing material, NOT trash TP
      pr('c', ['unknown']),          // uncertain, NOT trash TP
      pr('d', [], { error: 'HTTP 503' }), // provider failure
      pr('e', ['aluminum']),         // correct (coarse metal)
      pr('f', ['paper']),            // valid but incorrect
      // g: no row -> missing
    ].join('\n'));
    const out = JSON.parse(execFileSync(
      'node', ['eval/score.mjs', '--coarse', '--allow-partial', fixtures, preds],
      { encoding: 'utf8' },
    ));
    check('scorer flags partial file, no duplicates dropped',
      out.completeness.partial === true && out.duplicate_rows_dropped === 0
      && out.attempted === 6 && out.material_confusion.glass.glass === 1);
    // Strict mode rejects the missing row, and duplicates are
    // rejected even with --allow-partial.
    const rejects = (extra, rows) => {
      writeFileSync(preds, rows.join('\n'));
      try {
        execFileSync('node', ['eval/score.mjs', '--coarse', ...extra, fixtures, preds],
          { encoding: 'utf8', stdio: 'pipe' });
        return false;
      } catch (e) { return e.status === 2; }
    };
    check('scorer strict mode rejects missing predictions',
      rejects([], [pr('a', ['glass'])]));
    check('scorer rejects duplicate id+provider even when partial allowed',
      rejects(['--allow-partial'], [pr('a', ['paper']), pr('a', ['glass'])]));
    check('scorer rejects unknown prediction ids',
      rejects(['--allow-partial'], [pr('zzz', ['glass'])]));
    check('scorer separates valid/incorrect/uncertain/missing/failure',
      out.outcomes.valid === 3 && out.outcomes.correct === 2
      && out.outcomes.incorrect === 1 && out.outcomes.uncertain === 1
      && out.outcomes.missing_material === 1
      && out.outcomes.provider_failure === 1 && out.outcomes.missing === 1
      && out.missing === 1);
    check('scorer empty/unknown earns no trash true-positive',
      out.per_material.trash.tp === 0 && out.per_material.trash.predicted === 0
      && out.per_material.trash.recall === 0 && out.per_material.trash.f1 === 0
      && out.material_confusion.trash.missing_material === 1
      && out.material_confusion.trash.unknown === 1
      && out.material_confusion.paper.provider_failure === 1);
    check('scorer macro F1 includes zero classes',
      out.materials_macro_classes === 6
      && out.per_material.cardboard.f1 === 0
      && Math.abs(out.materials_macro_f1 - (1 + 1) / 6) < 1e-9);
    check('scorer exact match attempted vs valid with Wilson CI',
      Math.abs(out.materials_exact_match - 2 / 6) < 1e-9
      && Math.abs(out.materials_exact_match_valid - 2 / 3) < 1e-9
      && out.materials_exact_match_wilson95.successes === 2
      && out.materials_exact_match_wilson95.n === 6
      && out.materials_exact_match_wilson95.low < 2 / 6
      && out.materials_exact_match_wilson95.high > 2 / 6
      && out.materials_exact_match_valid_wilson95.n === 3);
    check('scorer by_provider buckets failures with their provider',
      out.by_provider.gemini.outcomes.provider_failure === 1
      && out.by_provider.gemini.missing === 1);
  }

  // Vision prompt reverted 2026-12-28 to prior disposal-
  // guidance prompt (physical-observation-v1 regressed
  // paired-96 0.844 vs 0.927, p=0.039); observation parser
  // kept, unknown is an abstention, trash a positive read.
  {
    const { buildMaterialGuessPrompt, buildPackagingVisionPrompt, parseMaterialCondition } =
      await import('../src/lib/vision/material-prompt.ts');
    const guess = buildMaterialGuessPrompt(
      ['glass', 'PET plastic', 'trash'], ['bottle', 'wrapper'],
    );
    check('guess prompt prior schema, trash choice restored',
      guess.includes('"material"')
      && guess.includes('"recyclable"')
      && guess.includes('PET plastic, trash')
      && guess.includes('Unknown is not trash'));
    check('guess prompt covers contaminated and mixed items',
      guess.includes('"contaminated"') && guess.includes('"mixed_materials"')
      && guess.includes('grease-soaked') && guess.includes('metallised'));
    const full = buildPackagingVisionPrompt();
    check('full vision prompt prior schema, ["trash"] read',
      full.includes('detected_materials')
      && full.includes('["trash"]')
      && full.includes('"condition"'));
    check('condition parser validates vocabulary',
      parseMaterialCondition('mixed materials') === 'mixed_materials'
      && parseMaterialCondition('contaminated') === 'contaminated'
      && parseMaterialCondition('banana') === null
      && parseMaterialCondition(undefined) === null);
    for (const path of [
      '../src/app/api/material-guess/route.ts',
      '../src/app/api/benchmark/material/route.ts',
    ]) {
      const route = readFileSync(new URL(path, import.meta.url), 'utf8');
      check(`${path.split('/').slice(-2).join('/')} prompt shared, observation parsed`,
        route.includes('buildMaterialGuessPrompt')
        && route.includes('parsePhysicalObservation'));
    }
    const groq = readFileSync(new URL('../src/lib/vision/groq-vision.ts', import.meta.url), 'utf8');
    check('groq unknown is an abstention, not a failure',
      groq.includes('uncertain: observation.uncertain') && groq.includes('buildPackagingVisionPrompt'));
  }

  const { isSeattlePlace, getSeattleRules, SEATTLE_RULES_SOURCE } =
    await import('../src/lib/seattle-recycling.ts');
  check('seattle by name and ZIP',
    isSeattlePlace('Seattle') && isSeattlePlace('seattle, wa')
    && isSeattlePlace('98101') && isSeattlePlace('98115-1234'));
  check('non-seattle places rejected',
    !isSeattlePlace('Bellevue') && !isSeattlePlace('98168')
    && !isSeattlePlace('98188') && !isSeattlePlace('') && !isSeattlePlace(undefined));
  check('seattle glass rule from source, no drink glasses',
    getSeattleRules(['glass'])[0].rule.includes('No drink glasses'));
  check('seattle carton gets no invented rule',
    getSeattleRules(['paper', 'plastic'], 'carton').length === 0
    && getSeattleRules(['tetra pak']).length === 0);
  check('seattle source cited with checked date',
    SEATTLE_RULES_SOURCE.source_url.startsWith('https://seattle.gov/')
    && /^\d{4}-\d{2}-\d{2}$/.test(SEATTLE_RULES_SOURCE.checked_date));
  const resultsPage = readFileSync(new URL('../src/app/results/page.tsx', import.meta.url), 'utf8');
  check('results Seattle panel labelled Seattle only',
    resultsPage.includes('Seattle only — check your hauler')
    && resultsPage.includes('isSeattlePlace(recycleCity)'));
  console.log(`\n${passed} passed total`);
}

// === Deployed benchmark route (token-gated, capped) ===
{
  const { BENCHMARK_DAILY_CAP, parseBenchmarkDailyCap, benchmarkOverCap, claimBenchmarkInMemory, resetBenchmarkMemory } =
    await import('../src/lib/benchmark-cap.ts');
  check('benchmark cap env override parses, invalid falls back to 40',
    parseBenchmarkDailyCap('340') === 340 && parseBenchmarkDailyCap(undefined) === 40
    && parseBenchmarkDailyCap('x') === 40 && parseBenchmarkDailyCap('99999') === 1000);
  check('benchmark cap is 40/day, over only past it',
    BENCHMARK_DAILY_CAP === 40 && !benchmarkOverCap(40) && benchmarkOverCap(41));
  resetBenchmarkMemory();
  let allowed = 0;
  for (let i = 0; i < 45; i += 1) if (claimBenchmarkInMemory(1_000_000 + i)) allowed += 1;
  check('benchmark in-memory fallback allows exactly the cap', allowed === 40);
  check('benchmark in-memory window expires after 24h',
    claimBenchmarkInMemory(1_000_000 + 24 * 60 * 60 * 1000 + 100));
  resetBenchmarkMemory();

  const route = readFileSync(new URL('../src/app/api/benchmark/material/route.ts', import.meta.url), 'utf8');
  check('benchmark route requires owner token before anything',
    route.indexOf("ownerTokenMatches('benchmark'") < route.indexOf('request.json()')
    && route.includes("status: 401"));
  check('benchmark route sanitizes before AI and claims cap before AI',
    route.indexOf('sanitizeImageDataUrl(rawDataUrl)') < route.indexOf('claimBenchmarkCall(requested)')
    && route.indexOf('claimBenchmarkCall(requested)') < route.indexOf('guessWithGemini(dataUrl)'));
  check('benchmark route single image, size capped, provider validated',
    route.includes('MAX_IMAGE_CHARS') && route.includes('status: 413')
    && route.includes('provider must be'));
  check('benchmark route returns provider/model/material/latency, no keys',
    route.includes('latency_ms: latencyMs') && route.includes('daily_cap')
    && !route.includes('apiKey,') && !route.includes('BACKUP_TOKEN,'));
  const script = readFileSync(new URL('../scripts/run-deployed-benchmark.mjs', import.meta.url), 'utf8');
  check('deployed benchmark script dry-run default, token env only, never printed',
    script.includes("flag('--live')") && script.includes('ECOVATE_BACKUP_TOKEN')
    && script.includes('ECOVATE_BENCHMARK_CONFIRM')
    && !script.includes('console.log(process.env.ECOVATE_BACKUP_TOKEN)'));
  console.log(`\n${passed} passed total`);
}

// === Slice A security/privacy: feedback quota, barcode limit,
// leaderboard opt-out, orientation preserve, scoped tokens,
// migration surfacing, duplicate pagination ===
{
  const { sanitizeImageBytes, jpegExifOrientation, exifOrientationFromPayload, minimalExifTiff } =
    await import('../src/lib/image-metadata.ts');
  const { SlidingWindowRateLimiter, clientIpFromHeaders } =
    await import('../src/lib/rate-limit.ts');
  const { ownerTokenMatches, ownerTokenEnvName, backupTokenMatches } =
    await import('../src/lib/backup/backup-auth.ts');
  const { isMissingObjectError } = await import('../src/lib/migration-status.ts');

  // Orientation preserved, everything else in EXIF dropped.
  const tiffWithSecret = Buffer.concat([
    Buffer.from(minimalExifTiff(6)),
    Buffer.from('GPSSECRET-12.34,56.78'),
  ]);
  const exifPayload = Buffer.concat([Buffer.from('Exif\0\0', 'binary'), tiffWithSecret]);
  const app1 = Buffer.concat([
    Buffer.from([0xff, 0xe1, (exifPayload.length + 2) >> 8, (exifPayload.length + 2) & 0xff]),
    exifPayload,
  ]);
  const jpeg = (await import('jpeg-js')).default;
  const rgba = new Uint8Array(4 * 4 * 4).fill(128);
  const jpegBytes = jpeg.encode({ data: rgba, width: 4, height: 4 }, 90).data;
  const jpegExif = Buffer.concat([jpegBytes.subarray(0, 2), app1, jpegBytes.subarray(2)]);
  const sanitizedJpeg = sanitizeImageBytes(jpegExif);
  check('secA jpeg orientation preserved, GPS dropped',
    sanitizedJpeg !== null
    && jpegExifOrientation(sanitizedJpeg.bytes) === 6
    && !Buffer.from(sanitizedJpeg.bytes).includes('GPSSECRET'));

  // PNG eXIf -> minimal orientation-only eXIf; tEXt dropped.
  const { PNG } = await import('pngjs');
  const png = new PNG({ width: 2, height: 2 });
  png.data = Buffer.alloc(16, 200);
  const pngBytes = PNG.sync.write(png);
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'ascii');
    data.copy(out, 8);
    return out; // CRC zero: stripper does not verify fixture CRCs
  };
  const ihdrEnd = 8 + 12 + pngBytes.readUInt32BE(8);
  const pngExif = Buffer.concat([
    pngBytes.subarray(0, ihdrEnd),
    chunk('eXIf', tiffWithSecret),
    chunk('tEXt', Buffer.from('Comment\0GPSSECRET')),
    pngBytes.subarray(ihdrEnd),
  ]);
  const sanitizedPng = sanitizeImageBytes(pngExif);
  const pngOut = Buffer.from(sanitizedPng.bytes);
  const exifAt = pngOut.indexOf('eXIf');
  check('secA png orientation preserved, text/GPS dropped',
    sanitizedPng !== null && exifAt > 0
    && exifOrientationFromPayload(pngOut.subarray(exifAt + 4, exifAt + 4 + pngOut.readUInt32BE(exifAt - 4))) === 6
    && !pngOut.includes('GPSSECRET') && !pngOut.includes('tEXt'));

  // WebP EXIF -> minimal chunk, XMP dropped, VP8X flags fixed.
  const riffChunk = (type, data) => {
    const out = Buffer.alloc(8 + data.length + (data.length % 2));
    out.write(type, 0, 'ascii');
    out.writeUInt32LE(data.length, 4);
    data.copy(out, 8);
    return out;
  };
  const vp8x = Buffer.from([0x0c, 0, 0, 0, 1, 0, 0, 1, 0, 0]); // EXIF+XMP flags
  const webpBody = Buffer.concat([
    riffChunk('VP8X', vp8x),
    riffChunk('VP8L', Buffer.from([0x2f, 0, 0, 0, 0])),
    riffChunk('EXIF', Buffer.concat([Buffer.from(minimalExifTiff(8)), Buffer.from('GPSSECRET')])),
    riffChunk('XMP ', Buffer.from('<x:xmpmeta>GPSSECRET</x:xmpmeta>')),
  ]);
  const webp = Buffer.concat([
    Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP'), webpBody,
  ]);
  webp.writeUInt32LE(webp.length - 8, 4);
  const sanitizedWebp = sanitizeImageBytes(webp);
  const webpOut = Buffer.from(sanitizedWebp.bytes);
  check('secA webp orientation preserved, XMP/GPS dropped, flags fixed',
    sanitizedWebp !== null
    && webpOut.includes('EXIF') && !webpOut.includes('XMP') && !webpOut.includes('GPSSECRET')
    && (webpOut[webpOut.indexOf('VP8X') + 4] & 0x0c) === 0x08
    && webpOut.readUInt32LE(4) === webpOut.length - 8);

  // Barcode rate limiter: per-key window, retry-after, expiry.
  const limiter = new SlidingWindowRateLimiter(3, 60_000);
  check('secA rate limiter allows up to limit',
    limiter.check('1.2.3.4', 0).allowed && limiter.check('1.2.3.4', 1).allowed
    && limiter.check('1.2.3.4', 2).allowed);
  const blocked = limiter.check('1.2.3.4', 3);
  check('secA rate limiter blocks past limit with retry-after',
    !blocked.allowed && blocked.retryAfterSeconds >= 59);
  check('secA rate limiter other key unaffected, window expires',
    limiter.check('5.6.7.8', 3).allowed && limiter.check('1.2.3.4', 60_001).allowed);
  check('secA client ip from forwarded header',
    clientIpFromHeaders(new Headers({ 'x-forwarded-for': '9.9.9.9, 10.0.0.1' })) === '9.9.9.9'
    && clientIpFromHeaders(new Headers()) === 'unknown');
  const barcodeRoute = readFileSync(new URL('../src/app/api/barcode/route.ts', import.meta.url), 'utf8');
  check('secA barcode route rate limited before lookup',
    barcodeRoute.includes('SlidingWindowRateLimiter(30, 60_000)')
    && barcodeRoute.indexOf('perIpLimiter.check') < barcodeRoute.indexOf('normalizeBarcode(request')
    && barcodeRoute.includes("'Retry-After'"));

  // Scoped owner tokens: fallback only while scope env unset.
  const savedEnv = { ...process.env };
  delete process.env.METRICS_TOKEN; delete process.env.BENCHMARK_TOKEN;
  process.env.BACKUP_TOKEN = 'backup-secret';
  check('secA metrics/benchmark fall back to BACKUP_TOKEN when unset',
    ownerTokenMatches('metrics', 'backup-secret')
    && ownerTokenMatches('benchmark', 'backup-secret')
    && ownerTokenEnvName('metrics') === 'BACKUP_TOKEN'
    && backupTokenMatches('backup-secret')
    && !ownerTokenMatches('metrics', 'wrong'));
  process.env.METRICS_TOKEN = 'metrics-secret';
  process.env.BENCHMARK_TOKEN = 'benchmark-secret';
  check('secA separate tokens: backup no longer opens other scopes',
    ownerTokenMatches('metrics', 'metrics-secret')
    && !ownerTokenMatches('metrics', 'backup-secret')
    && ownerTokenMatches('benchmark', 'benchmark-secret')
    && !ownerTokenMatches('benchmark', 'backup-secret')
    && ownerTokenMatches('backup', 'backup-secret')
    && ownerTokenEnvName('benchmark') === 'BENCHMARK_TOKEN');
  delete process.env.BACKUP_TOKEN; delete process.env.METRICS_TOKEN; delete process.env.BENCHMARK_TOKEN;
  check('secA no token set refuses everyone',
    !ownerTokenMatches('backup', 'anything') && !ownerTokenMatches('metrics', null));
  Object.assign(process.env, savedEnv);

  // Leaderboard opt-out: fallback merge + RPC rows.
  const board = rankLeaderboard([
    { id: 'a', email: 'a@x.io', name: 'A', avatar: '', sustainability_score: 50, created_at: '2026-01-01T00:00:00Z', leaderboard_opt_out: true },
    { id: 'b', email: 'b@x.io', name: 'B', avatar: '', sustainability_score: 40, created_at: '2026-01-01T00:00:00Z' },
    { id: 'c1', email: 'c@x.io', name: 'C', avatar: '', sustainability_score: 30, created_at: '2026-01-01T00:00:00Z' },
    { id: 'c2', email: 'c@x.io', name: 'C', avatar: '', sustainability_score: 5, created_at: '2026-01-02T00:00:00Z', leaderboard_opt_out: true },
  ]);
  check('secA opt-out hidden, any merged row hides person',
    board.length === 1 && board[0].id === 'b');
  const rpcBoard = leaderboardFromRpc([
    { id: 'a', email: 'a@x.io', name: 'A', avatar: '', sustainability_score: 50, created_at: '2026-01-01T00:00:00Z', leaderboard_opt_out: true },
    { id: 'b', email: 'b@x.io', name: 'B', avatar: '', sustainability_score: 40, created_at: '2026-01-01T00:00:00Z' },
  ], null);
  check('secA rpc opt-out row filtered', rpcBoard.length === 1 && rpcBoard[0].id === 'b');

  // Migration surfacing classification.
  check('secA missing-object errors classified',
    isMissingObjectError({ code: '42703', message: 'column x does not exist' })
    && isMissingObjectError({ code: 'PGRST205', message: 'Could not find the table' })
    && !isMissingObjectError({ code: '42501', message: 'permission denied' }));

  // Route wiring (source-level, same style as other slices).
  const verifyRoute = readFileSync(new URL('../src/app/api/verify/route.ts', import.meta.url), 'utf8');
  check('secA feedback-only claims its own quota before AI',
    verifyRoute.includes("claimAttemptWithId(\n        userId, 'verify_feedback'")
    && verifyRoute.indexOf("'verify_feedback'") < verifyRoute.indexOf('runMatchCheck(base64Image')
    && verifyRoute.includes('Daily feedback-check limit reached'));
  check('secA duplicate check paginates past 200, warns when column missing',
    verifyRoute.includes('.range(from, from + DUPLICATE_PAGE - 1)')
    && !verifyRoute.includes('.limit(200)')
    && verifyRoute.includes("warnMissingMigration(\n          'user_actions.verify_photo_hash'"));
  check('secA unique-index race answers 409, never lower tier',
    verifyRoute.includes("insertError.code === '23505'") && verifyRoute.includes('duplicateRace'));
  const profileRoute = readFileSync(new URL('../src/app/api/profile/route.ts', import.meta.url), 'utf8');
  check('secA profile persists opt-out, null until column exists',
    profileRoute.includes('leaderboard_opt_out: optOutInput')
    && profileRoute.includes('leaderboard_opt_out: leaderboardOptOut'));
  const privacyPage = readFileSync(new URL('../src/app/privacy/page.tsx', import.meta.url), 'utf8');
  check('secA privacy contact from NEXT_PUBLIC_PRIVACY_EMAIL when set',
    privacyPage.includes('NEXT_PUBLIC_PRIVACY_EMAIL') && privacyPage.includes('mailto:'));
  const metricsRoute = readFileSync(new URL('../src/app/api/metrics/route.ts', import.meta.url), 'utf8');
  check('secA metrics surfaces migration status, metrics-scope token',
    metricsRoute.includes('migrationStatus()') && metricsRoute.includes('migrationWarning')
    && metricsRoute.includes("ownerTokenMatches('metrics'"));
  const securitySql = readFileSync(new URL('../docs/security-privacy.sql', import.meta.url), 'utf8');
  check('secA security SQL: opt-out, hash column, kind, graceful unique index',
    securitySql.includes('leaderboard_opt_out BOOLEAN')
    && securitySql.includes('verify_photo_hash TEXT')
    && securitySql.includes("'verify_feedback'")
    && securitySql.includes('user_actions_one_award_per_photo_hash')
    && securitySql.includes('RAISE NOTICE'));
  // Literal unicode escapes in JSX text render verbatim (badge \u00b7 bug);
  // escapes inside JS strings are fine, so only flag unquoted occurrences.
  const jsxFiles = ['dashboard', 'results', 'verify', 'project', 'page', 'scan', 'history', 'leaderboard'];
  let literalEscapes = 0;
  for (const name of jsxFiles) {
    try {
      const src = readFileSync(new URL(`../src/app/${name === 'page' ? 'page' : name + '/page'}.tsx`, import.meta.url), 'utf8');
      for (const line of src.split('\n')) {
        const stripped = line.replace(/'[^']*'|"[^"]*"|`[^`]*`/g, '');
        if (/\\u[0-9a-fA-F]{4}/.test(stripped)) literalEscapes++;
      }
    } catch { /* page may not exist */ }
  }
  check('no literal unicode escapes in JSX text', literalEscapes === 0);
  // Results isolation: saved scans never render URL data param.
  check('results data param only for unsaved temp scans',
    isSavedScanId('1365f479-42e6-40cc-9901-34691d6f3abe') && !mayRenderDataParam('1365f479-42e6-40cc-9901-34691d6f3abe')
    && mayRenderDataParam('temp_123') && !isSavedScanId('temp_123'));
  const mapped = scanResultFromStored({ scan: { product_name: 'Box', materials: ['cardboard'], carbon_footprint: '0.12', recyclability_score: 95, scan_source: 'manual' }, packagingType: 'box', diyIdeas: [], research: { estimated_weight_kg: 0.1, material_breakdown: [{ material: 'cardboard', percentage: 100 }] } });
  check('stored scan maps to ScanResult', mapped?.product_name === 'Box' && mapped.carbon_footprint_kg === 0.12 && mapped.scan_source === 'manual');
  check('stored scan mapper rejects missing scan', scanResultFromStored({}) === null);
  const resultsPage = readFileSync(new URL('../src/app/results/page.tsx', import.meta.url), 'utf8');
  check('results page fetches saved scan ownership-checked, strips data',
    resultsPage.includes('storedOnly=1') && resultsPage.includes("params.delete('data')")
    && !resultsPage.includes("params.set('data'"));
  const diyContinue = readFileSync(new URL('../src/lib/diy-continue.ts', import.meta.url), 'utf8');
  const historyPage = readFileSync(new URL('../src/app/history/page.tsx', import.meta.url), 'utf8');
  check('producers put no scan data in results URL',
    !diyContinue.includes('data: JSON.stringify') && !historyPage.includes('data: JSON.stringify'));
  check('DIY Try again keeps tab=diy and cannot double-fire',
    resultsPage.includes("params.set('tab', 'diy')")
    && resultsPage.includes('ideasLoadInFlightRef')
    && resultsPage.includes("{ scroll: false }"));
  console.log(`\n${passed} passed total`);
}
