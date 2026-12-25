#!/usr/bin/env node
/**
 * Load test — DRY RUN by default.
 *
 *   node scripts/load-test.mjs                 # print the plan, send nothing
 *   LOAD_TEST_CONFIRM=yes node scripts/load-test.mjs --run
 *
 * Even with --run it only GETs public, read-only pages of the
 * target (default http://localhost:3000) at a small fixed rate.
 * It never calls scan/verify/barcode/AI routes: those spend real
 * provider quota and daily caps, so load-testing them against
 * production would burn the budget it is meant to protect.
 * Point it at a local or staging build, not production.
 */
const target = (process.env.LOAD_TEST_URL || 'http://localhost:3000').replace(/\/$/, '');
const paths = ['/', '/login', '/privacy', '/terms'];
const concurrency = Math.min(10, Math.max(1, Number(process.env.LOAD_TEST_CONCURRENCY) || 4));
const rounds = Math.min(20, Math.max(1, Number(process.env.LOAD_TEST_ROUNDS) || 5));

if (!process.argv.includes('--run')) {
  console.log('load-test (dry run): nothing sent.');
  console.log(`  target: ${target}`);
  console.log(`  GET ${paths.join(', ')}`);
  console.log(`  ${rounds} rounds x ${paths.length} paths, concurrency ${concurrency} (${rounds * paths.length} requests)`);
  console.log('  To run against local/staging: LOAD_TEST_CONFIRM=yes node scripts/load-test.mjs --run');
  process.exit(0);
}
if (process.env.LOAD_TEST_CONFIRM !== 'yes') {
  console.error('Refusing: set LOAD_TEST_CONFIRM=yes to actually send requests.');
  process.exit(1);
}
if (/ecovate\.sumitkc74\.com\.np/.test(target)) {
  console.error('Refusing: production target. Use a local or staging build.');
  process.exit(1);
}

const latencies = [];
let failures = 0;
async function hit(path) {
  const start = performance.now();
  try {
    const res = await fetch(`${target}${path}`);
    latencies.push(performance.now() - start);
    if (!res.ok) { failures += 1; console.error(`${path}: HTTP ${res.status}`); }
    await res.text();
  } catch (error) {
    failures += 1;
    console.error(`${path}: ${error.message}`);
  }
}
const queue = Array.from({ length: rounds }, () => paths).flat();
await Promise.all(
  Array.from({ length: concurrency }, async () => {
    while (queue.length) await hit(queue.shift());
  }),
);
latencies.sort((a, b) => a - b);
const pct = (p) => latencies.length
  ? `${Math.round(latencies[Math.min(latencies.length - 1, Math.ceil((p / 100) * latencies.length) - 1)])}ms`
  : 'n/a';
console.log(`load-test: ${latencies.length + failures} requests, ${failures} failures, p50 ${pct(50)}, p95 ${pct(95)}`);
process.exit(failures ? 1 : 0);
