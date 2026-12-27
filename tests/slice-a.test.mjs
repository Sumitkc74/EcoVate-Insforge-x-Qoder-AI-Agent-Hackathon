// Slice A checks: analytics completion-ranking parity, privacy
// fail-closed fixes, durable rate limiting (standalone; no
// network, no AI quota). Run: npx tsx tests/slice-a.test.mjs
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

let passed = 0;
const check = (name, cond) => { assert(cond, name); passed += 1; console.log(`ok - ${name}`); };
const read = (p) => readFileSync(p, 'utf8');

// --- Analytics ranking: SQL shape in every copy
{
  const docs = read('docs/analytics.sql');
  const m0007 = read('supabase/migrations/0007_analytics.sql');
  const m0008 = read('supabase/migrations/0008_analytics_rank_fix.sql');
  check('docs/analytics.sql and 0007 stay byte-identical', docs === m0007);
  for (const [name, sql] of [['docs', docs], ['0007', m0007], ['0008', m0008]]) {
    check(`${name}: completions rank only among completions`,
      /PARTITION BY a\.scan_id, a\.action_type/.test(sql));
    check(`${name}: old scan_id-only partition gone`,
      !/PARTITION BY a\.scan_id\s*\n\s*ORDER BY/.test(sql));
  }
  check('0008 replaces user_analytics and re-grants service_role only',
    m0008.includes('CREATE OR REPLACE FUNCTION public.user_analytics(p_user_id uuid)') &&
    m0008.includes('GRANT EXECUTE ON FUNCTION public.user_analytics(uuid) TO service_role') &&
    m0008.includes('REVOKE ALL ON FUNCTION public.user_analytics(uuid) FROM anon'));
}

// --- JS parity: scanned/selected before the first completion
// still counts that completion (the case the old SQL dropped).
{
  const { countVerifiedImpactOnce } = await import('../src/lib/analytics.ts');
  const totals = countVerifiedImpactOnce([
    { id: '1', scan_id: 's1', action_type: 'scanned', impact_score: 0, estimated_co2_saved: 9, created_at: '2026-12-01T00:00:00Z' },
    { id: '2', scan_id: 's1', action_type: 'diy_selected', impact_score: 0, estimated_co2_saved: 9, created_at: '2026-12-02T00:00:00Z' },
    { id: '3', scan_id: 's1', action_type: 'diy_completed', impact_score: 12, estimated_co2_saved: 0.1, created_at: '2026-12-03T00:00:00Z' },
  ]);
  check('scanned+selected before completed: completion counts once',
    totals.completedProjects === 1 && totals.totalImpact === 12 &&
    Math.abs(totals.verifiedEstimatedCo2Kg - 0.1) < 1e-9 &&
    totals.duplicateCompletionsIgnored === 0);
  const dup = countVerifiedImpactOnce([
    { id: '1', scan_id: 's1', action_type: 'scanned', impact_score: 0, created_at: '2026-12-01T00:00:00Z' },
    { id: '2', scan_id: 's1', action_type: 'diy_completed', impact_score: 12, estimated_co2_saved: 0.1, created_at: '2026-12-02T00:00:00Z' },
    { id: '3', scan_id: 's1', action_type: 'diy_completed', impact_score: 12, estimated_co2_saved: 0.1, created_at: '2026-12-03T00:00:00Z' },
  ]);
  check('second completion for same scan is the duplicate',
    dup.completedProjects === 1 && dup.duplicateCompletionsIgnored === 1 && dup.totalImpact === 12);
}

// --- Durable rate limiting with a mock RPC client
{
  const { checkDurableRateLimit, hashRateLimitKey } = await import('../src/lib/durable-rate-limit.ts');
  const { SlidingWindowRateLimiter } = await import('../src/lib/rate-limit.ts');
  const sql = read('supabase/migrations/0009_durable_rate_limit.sql');
  check('0009 creates bucket table + RPC, service-role only',
    sql.includes('CREATE TABLE IF NOT EXISTS public.rate_limit_buckets') &&
    sql.includes('CREATE OR REPLACE FUNCTION public.check_rate_limit') &&
    sql.includes('ENABLE ROW LEVEL SECURITY') &&
    sql.includes('GRANT EXECUTE ON FUNCTION public.check_rate_limit(text, integer, integer) TO service_role') &&
    sql.includes('REVOKE ALL ON TABLE public.rate_limit_buckets FROM anon'));

  const calls = [];
  const okClient = {
    rpc: async (fn, args) => {
      calls.push([fn, args]);
      return { data: [{ allowed: true, retry_after_seconds: 0, remaining: 29 }], error: null };
    },
  };
  let fallbackCalls = 0;
  const allowed = await checkDurableRateLimit({
    key: 'barcode:ip:203.0.113.7', limit: 30, windowSeconds: 60,
    fallback: () => { fallbackCalls += 1; return { allowed: true, retryAfterSeconds: 0 }; },
    client: okClient, hashSecret: 'test-secret',
  });
  check('durable allowed, fallback untouched',
    allowed.allowed && allowed.source === 'durable' && allowed.remaining === 29 && fallbackCalls === 0);
  check('raw IP never sent to DB (hashed bucket key)',
    calls[0][0] === 'check_rate_limit' &&
    /^[0-9a-f]{64}$/.test(calls[0][1].p_bucket_key) &&
    !JSON.stringify(calls[0][1]).includes('203.0.113.7') &&
    calls[0][1].p_limit === 30 && calls[0][1].p_window_seconds === 60);
  check('hash is deterministic per secret, differs without',
    (await hashRateLimitKey('k', 's')) === (await hashRateLimitKey('k', 's')) &&
    (await hashRateLimitKey('k', 's')) !== (await hashRateLimitKey('k')));

  const denied = await checkDurableRateLimit({
    key: 'barcode:ip:203.0.113.7', limit: 30, windowSeconds: 60,
    fallback: () => ({ allowed: true, retryAfterSeconds: 0 }),
    client: { rpc: async () => ({ data: [{ allowed: false, retry_after_seconds: 42, remaining: 0 }], error: null }) },
    hashSecret: 'test-secret',
  });
  check('durable denied carries retry-after',
    !denied.allowed && denied.retryAfterSeconds === 42 && denied.source === 'durable');

  // DB error / missing migration / malformed: in-memory brake
  // decides (bounded, not unlimited) — exhaust it to prove it.
  for (const [name, client] of [
    ['db error', { rpc: async () => ({ data: null, error: { message: 'connection reset' } }) }],
    ['missing migration', { rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }) }],
    ['malformed result', { rpc: async () => ({ data: [{ nope: 1 }], error: null }) }],
    ['client throws', { rpc: async () => { throw new Error('boom'); } }],
  ]) {
    const limiter = new SlidingWindowRateLimiter(2, 60_000);
    const opts = {
      key: 'barcode:ip:198.51.100.9', limit: 30, windowSeconds: 60,
      fallback: () => limiter.check('198.51.100.9'),
      client, hashSecret: 'test-secret',
    };
    const r1 = await checkDurableRateLimit(opts);
    const r2 = await checkDurableRateLimit(opts);
    const r3 = await checkDurableRateLimit(opts);
    check(`${name}: falls back to bounded in-memory limiter`,
      r1.allowed && r2.allowed && !r3.allowed &&
      r3.source === 'memory-fallback' && r3.retryAfterSeconds >= 1);
  }

  const barcode = read('src/app/api/barcode/route.ts');
  check('barcode route wired durable per-IP + global with memory fallback',
    barcode.includes('checkDurableRateLimit') &&
    barcode.includes('barcode:ip:') && barcode.includes('barcode:global') &&
    barcode.includes('perIpLimiter.check(ip)') && barcode.includes('globalLimiter.check'));
  const migStatus = read('src/lib/migration-status.ts');
  check('migration-status probes rate_limit_buckets',
    migStatus.includes("id: 'rate_limit_buckets'") &&
    migStatus.includes('0009_durable_rate_limit.sql'));
}

// --- Privacy fail-closed fixes (source shape)
{
  const leaderboard = read('src/app/api/leaderboard/route.ts');
  check('leaderboard opt-out re-check: non-missing error throws (board not served)',
    leaderboard.includes('throw optOutError;') && leaderboard.includes('Privacy fails closed'));
  const verify = read('src/app/api/verify/route.ts');
  check('verify duplicate check: non-missing error fails closed 503',
    verify.includes('isMissingObjectError(awardedError)') &&
    verify.includes('Duplicate-photo check failed (fail-closed)'));
  const serverAuth = read('src/lib/auth/server-auth.ts');
  check('account delete: row-delete errors throw, missing optional table tolerated',
    serverAuth.includes('Account delete failed on ${table} (fail-closed)') &&
    serverAuth.includes('if (error && !isMissingObjectError(error))'));
  const history = read('src/app/api/history/route.ts');
  check('history bulk deletes check errors',
    history.includes('if (actionsError) throw actionsError;') &&
    history.includes('if (deleteAllError) throw deleteAllError;') &&
    history.includes('if (linkedError) throw linkedError;'));
}

console.log(`\n${passed} passed total`);
