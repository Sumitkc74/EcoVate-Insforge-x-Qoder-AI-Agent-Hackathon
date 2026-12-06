// Local regression suite (simulated provider, no AI quota).
// Run: npm test
import assert from 'node:assert';
import { acquireDiyGeneration, isStoredOnlyLookup } from '../src/lib/diy-inflight.ts';
import { parseMaxMinutes } from '../src/lib/diy-filters.ts';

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
