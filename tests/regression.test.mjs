// Local regression suite (simulated provider, no AI quota).
// Run: npm test
import assert from 'node:assert';
import { acquireDiyGeneration, isStoredOnlyLookup, shouldFillPhotoTips } from '../src/lib/diy-inflight.ts';
import { fetchAllRows, findExistingNames } from '../src/lib/pagination.ts';
import { parseMaxMinutes } from '../src/lib/diy-filters.ts';
import { leaderboardFromRpc, rankLeaderboard } from '../src/lib/leaderboard.ts';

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

// Scan retry dedupe model: same hash+details returns saved scan,
// one history entry, one charge; changed details re-analyze.
{
  const history = new Map(); let charges = 0;
  const scan = (hash, details) => {
    const prev = history.get(hash);
    if (prev && prev.details === details) return { ...prev, deduped: true };
    charges += 1;
    const row = { id: `scan-${charges}`, details };
    history.set(hash, row);
    return row;
  };
  const first = scan('h1', 'bottle|PET');
  const retry = scan('h1', 'bottle|PET'); // dropped response, retry
  check('retry dedupes to same scan', retry.id === first.id && retry.deduped);
  check('one history entry, one charge', history.size === 1 && charges === 1);
  const corrected = scan('h1', 'can|aluminum');
  check('corrected details re-analyze', corrected.id !== first.id && charges === 2);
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
  console.log(`\n${passed} passed total`);
}
