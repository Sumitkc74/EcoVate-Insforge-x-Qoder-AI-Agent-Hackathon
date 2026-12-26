#!/usr/bin/env node
/**
 * Load test — DRY RUN by default.
 *
 *   node scripts/load-test.mjs                 # print the plan, send nothing
 *   node scripts/load-test.mjs --json          # plan as JSON, send nothing
 *   LOAD_TEST_CONFIRM=yes node scripts/load-test.mjs --run [--json]
 *
 * Even with --run it only GETs public, read-only pages of the
 * target (default http://localhost:3000) at a small fixed rate.
 * It never calls scan/verify/barcode/AI routes: those spend real
 * provider quota and daily caps, so load-testing them would burn
 * the budget it is meant to protect. Point it at a local or
 * staging build, not production — the production host is refused
 * in dry-run too, so a copied plan cannot quietly point at it.
 *
 * Env (all validated, out-of-range values are refused, not
 * silently clamped into a different test than the one asked for):
 *   LOAD_TEST_URL          base URL, http(s), no credentials
 *   LOAD_TEST_PATHS        comma list of public paths
 *                          (default /,/login,/privacy,/terms;
 *                          /api/* and query strings refused)
 *   LOAD_TEST_CONCURRENCY  1..10 (default 4)
 *   LOAD_TEST_ROUNDS       1..20 (default 5)
 *   LOAD_TEST_TIMEOUT_MS   per-request timeout (default 10000)
 *   LOAD_TEST_WARMUP       1 = one uncounted GET / first
 *
 * A run reports per-path and overall count, failures, status
 * breakdown, and min/mean/p50/p95/p99/max latency. Latency is
 * recorded for every completed response including HTTP errors;
 * a network/timeout failure has no latency and is counted only
 * as a failure (the old summary double-counted HTTP failures).
 */

const args = process.argv.slice(2);
const json = args.includes('--json');
const run = args.includes('--run');
const unknown = args.filter((a) => !['--json', '--run', '--help', '-h'].includes(a));
if (args.includes('--help') || args.includes('-h')) {
  console.log('usage: node scripts/load-test.mjs [--json] [--run]  (dry run unless --run + LOAD_TEST_CONFIRM=yes)');
  process.exit(0);
}
if (unknown.length) {
  console.error(`Refusing: unknown argument(s) ${unknown.join(', ')}`);
  process.exit(2);
}

function intEnv(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    console.error(`Refusing: ${name} must be an integer ${min}..${max}, got "${raw}"`);
    process.exit(2);
  }
  return value;
}

const rawTarget = (process.env.LOAD_TEST_URL || 'http://localhost:3000').replace(/\/$/, '');
let target;
try {
  target = new URL(rawTarget);
} catch {
  console.error(`Refusing: LOAD_TEST_URL is not a valid URL: "${rawTarget}"`);
  process.exit(2);
}
if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
  console.error('Refusing: LOAD_TEST_URL must be http(s) with no embedded credentials.');
  process.exit(2);
}
if (target.hostname === 'ecovate.sumitkc74.com.np' || target.hostname.endsWith('.sumitkc74.com.np')) {
  console.error('Refusing: production target. Use a local or staging build.');
  process.exit(1);
}

const paths = (process.env.LOAD_TEST_PATHS || '/,/login,/privacy,/terms')
  .split(',').map((p) => p.trim()).filter(Boolean);
for (const p of paths) {
  if (!p.startsWith('/') || p.startsWith('//') || p.startsWith('/api/') || p === '/api' || p.includes('?') || p.includes('#')) {
    console.error(`Refusing: LOAD_TEST_PATHS entry "${p}" is not a plain public path (no /api/*, no query strings).`);
    process.exit(2);
  }
}
if (!paths.length) {
  console.error('Refusing: LOAD_TEST_PATHS is empty.');
  process.exit(2);
}

const concurrency = intEnv('LOAD_TEST_CONCURRENCY', 4, 1, 10);
const rounds = intEnv('LOAD_TEST_ROUNDS', 5, 1, 20);
const timeoutMs = intEnv('LOAD_TEST_TIMEOUT_MS', 10000, 100, 60000);
const warmup = intEnv('LOAD_TEST_WARMUP', 0, 0, 1) === 1;
const total = rounds * paths.length;
const plan = {
  mode: run ? 'run' : 'dry-run',
  target: target.origin,
  method: 'GET',
  paths,
  rounds,
  concurrency,
  timeout_ms: timeoutMs,
  warmup,
  requests: total,
  excluded: 'scan/verify/barcode/AI routes (provider quota + daily caps)',
};

if (!run) {
  if (json) {
    console.log(JSON.stringify({ ...plan, note: 'Dry run: nothing sent. Run with LOAD_TEST_CONFIRM=yes node scripts/load-test.mjs --run' }, null, 2));
  } else {
    console.log('load-test (dry run): nothing sent.');
    console.log(`  target: ${plan.target}`);
    console.log(`  GET ${paths.join(', ')}`);
    console.log(`  ${rounds} rounds x ${paths.length} paths, concurrency ${concurrency} (${total} requests), timeout ${timeoutMs}ms${warmup ? ', 1 warmup GET / (uncounted)' : ''}`);
    console.log('  To run against local/staging: LOAD_TEST_CONFIRM=yes node scripts/load-test.mjs --run');
  }
  process.exit(0);
}
if (process.env.LOAD_TEST_CONFIRM !== 'yes') {
  console.error('Refusing: set LOAD_TEST_CONFIRM=yes to actually send requests.');
  process.exit(1);
}

const results = []; // {path, status|null, ms|null, error|null}
async function hit(path) {
  const start = performance.now();
  try {
    const res = await fetch(`${plan.target}${path}`, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'manual',
    });
    await res.text();
    results.push({ path, status: res.status, ms: performance.now() - start, error: null });
    if (res.status >= 400) console.error(`${path}: HTTP ${res.status}`);
  } catch (error) {
    results.push({ path, status: null, ms: null, error: error.name === 'TimeoutError' ? `timeout after ${timeoutMs}ms` : error.message });
    console.error(`${path}: ${results[results.length - 1].error}`);
  }
}

if (warmup) {
  try {
    const res = await fetch(`${plan.target}/`, { signal: AbortSignal.timeout(timeoutMs) });
    await res.text();
  } catch { /* warmup failure surfaces again in the counted run */ }
}
const queue = Array.from({ length: rounds }, () => paths).flat();
await Promise.all(
  Array.from({ length: concurrency }, async () => {
    while (queue.length) await hit(queue.shift());
  }),
);

function stats(rows) {
  const lat = rows.filter((r) => r.ms !== null).map((r) => r.ms).sort((a, b) => a - b);
  const pct = (p) => (lat.length
    ? Math.round(lat[Math.min(lat.length - 1, Math.ceil((p / 100) * lat.length) - 1)])
    : null);
  const statuses = {};
  for (const r of rows) {
    const key = r.status === null ? 'network/timeout' : String(r.status);
    statuses[key] = (statuses[key] || 0) + 1;
  }
  return {
    requests: rows.length,
    failures: rows.filter((r) => r.error !== null || r.status >= 400).length,
    statuses,
    latency_ms: lat.length ? {
      min: Math.round(lat[0]),
      mean: Math.round(lat.reduce((a, b) => a + b, 0) / lat.length),
      p50: pct(50), p95: pct(95), p99: pct(99),
      max: Math.round(lat[lat.length - 1]),
    } : null,
  };
}

const overall = stats(results);
const perPath = Object.fromEntries(paths.map((p) => [p, stats(results.filter((r) => r.path === p))]));
if (json) {
  console.log(JSON.stringify({ ...plan, overall, per_path: perPath }, null, 2));
} else {
  const l = overall.latency_ms;
  console.log(
    `load-test: ${overall.requests} requests, ${overall.failures} failures, ` +
    (l ? `p50 ${l.p50}ms, p95 ${l.p95}ms, p99 ${l.p99}ms, max ${l.max}ms` : 'no completed responses'),
  );
  for (const p of paths) {
    const s = perPath[p];
    console.log(
      `  ${p}: ${s.requests} req, ${s.failures} fail, statuses ${JSON.stringify(s.statuses)}` +
      (s.latency_ms ? `, p50 ${s.latency_ms.p50}ms, p95 ${s.latency_ms.p95}ms` : ''),
    );
  }
}
process.exit(overall.failures ? 1 : 0);
