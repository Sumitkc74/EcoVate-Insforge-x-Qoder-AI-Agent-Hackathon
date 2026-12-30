// Latency: cap counts must not fetch row payloads, post-claim
// counts run in parallel, and attempt logs keep the claim split.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const auth = read('src/lib/auth/server-auth.ts');
const bench = read('src/app/api/benchmark/material/route.ts');
const scan = read('src/app/api/scan/route.ts');
const attemptLog = read('scripts/attempt-log.mjs');

// Exact head counts, no cap+1 row fetches on the critical path.
assert.ok(!auth.includes('.limit(GLOBAL_AI_DAILY_CAP + 1)'));
assert.ok(!auth.includes('.limit(GUEST_DAILY_POOL + 1)'));
assert.ok(!bench.includes('.limit(BENCHMARK_DAILY_CAP + 1)'));
assert.match(bench, /count: 'exact', head: true/);
assert.match(auth, /const \[attempts, guestPool, globalUsed\] = await Promise\.all/);
assert.match(scan, /const \[scanOverCap, guestPool\] = await Promise\.all/);
// Claim/provider/wall split survives the attempt log.
assert.match(attemptLog, /claim_ms: fields\.claim_ms/);
console.log('latency tests passed');
