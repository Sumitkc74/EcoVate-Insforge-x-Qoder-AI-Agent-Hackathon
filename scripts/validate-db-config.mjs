#!/usr/bin/env node
/**
 * DB config validation — offline by default, live is opt-in,
 * staging-only and read-only (GET requests only, never writes).
 *
 *   node scripts/validate-db-config.mjs            # offline
 *   ECOVATE_STAGING_SUPABASE_URL=https://ppdtwqmpnrvstnksmdkb.supabase.co \
 *   ECOVATE_STAGING_SUPABASE_ANON_KEY=<staging anon key> \
 *   ECOVATE_STAGING_HOSTS=ppdtwqmpnrvstnksmdkb.supabase.co \
 *   ECOVATE_STAGING_CONFIRM=staging \
 *     node scripts/validate-db-config.mjs --live
 *
 * Offline checks parse supabase/migrations/ and require: every
 * created table has RLS enabled (directly or via the 0004 loop),
 * every RPC function has EXECUTE revoked from
 * PUBLIC/anon/authenticated and granted to service_role, the
 * permissive users policy is dropped, and the concurrency /
 * opt-out / double-count objects exist.
 *
 * Live checks are stricter than "HTTP < 500": each probe has an
 * exact expected outcome.
 *   - no apikey            -> 401 (auth is enforced)
 *   - invalid apikey       -> 401 (keys are validated)
 *   - staging anon key     -> 200 + OpenAPI document at /rest/v1/
 *   - each table, anon     -> 200 with [] (RLS hides rows) or
 *                             401/403 (no anon grant); 200 with
 *                             rows is a leak and FAILS, 404 is a
 *                             missing table and FAILS
 *   - each read RPC, anon  -> 401/403 (exists, not anon-callable);
 *                             200 FAILS (anon can execute a
 *                             SECURITY DEFINER function), 404
 *                             FAILS (function missing)
 *   - optional ECOVATE_TOKEN_B: signed-in B reads at most its own
 *     users row and only its own scans (RLS), and never the
 *     ECOVATE_SCAN_ID scan owned by A when that is set.
 * check_rate_limit / prune_rate_limit_buckets are never called:
 * they write. Their grants are checked offline instead.
 *
 * Production is refused outright in live mode. The old
 * DB_VALIDATE_ALLOW_PROD_READ escape hatch is gone on purpose:
 * this validator proves staging matches the migrations, and a
 * production probe with the anon key proves little while
 * risking confusion about which project was checked.
 * Key/token values and row contents are never printed.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertStagingTarget } from '../tests/staging-guard.mjs';

export const STAGING_REF = 'ppdtwqmpnrvstnksmdkb';
export const PROD_REF = 'bbjyzqowxnanwpplxogl';

// table -> a column that must exist; selecting it proves both the
// table and the column are in the PostgREST schema cache.
export const TABLE_PROBES = {
  users: 'email_normalized', // 0017 generated column: proves opt-out migration live
  scans: 'material_condition', // 0016 column: proves table + disposal migration live
  user_actions: 'id',
  usage_attempts: 'id',
  diy_idea_cache: 'cache_key',
  project_checklists: 'user_id',
  user_supplies: 'user_id',
  alert_events: 'id',
  provider_circuit: 'provider',
  ai_metrics: 'id',
  rate_limit_buckets: 'bucket_key',
};
// Explicitly revoked from anon in 0009, so PostgREST may hide it
// entirely (404) instead of answering 401/403. Rows are still a
// failure; every other table must not 404.
export const HIDDEN_OK_TABLES = new Set(['rate_limit_buckets']);

// Read-only (STABLE) RPCs safe to probe with GET. Args are inert.
export const RPC_PROBES = [
  ['leaderboard_top20', ''],
  ['leaderboard_period_top20', '?p_since=1970-01-01T00:00:00Z'],
  ['user_analytics', '?p_user_id=00000000-0000-0000-0000-000000000000'],
];
export const ALL_FUNCTIONS = [
  'leaderboard_top20',
  'leaderboard_period_top20',
  'user_analytics',
  'check_rate_limit',
  'prune_rate_limit_buckets',
  'leaderboard_opted_out', // 0017; grants checked offline, not RPC-probed (array args)
];

/** Classify an anon table probe. Returns {ok, reason}. */
export function classifyTableProbe(table, status, body) {
  if (status === 200) {
    if (!Array.isArray(body)) return { ok: false, reason: '200 but body is not a row array' };
    if (body.length > 0) return { ok: false, reason: `anon read ${body.length} row(s) — RLS/grant leak` };
    return { ok: true, reason: '200 [] (RLS hides rows; empty staging alone cannot prove RLS)' };
  }
  if (status === 401 || status === 403) return { ok: true, reason: `${status} (no anon grant)` };
  if (status === 404 && HIDDEN_OK_TABLES.has(table)) {
    return { ok: true, reason: '404 (revoked from anon, hidden by PostgREST)' };
  }
  if (status === 404) return { ok: false, reason: '404 — table missing from staging schema cache' };
  return { ok: false, reason: `unexpected HTTP ${status}` };
}

/** Classify an anon RPC probe: exists but not anon-executable. */
export function classifyRpcProbe(status) {
  if (status === 401 || status === 403) return { ok: true, reason: `${status} (exists, anon execute denied)` };
  if (status === 404) return { ok: false, reason: '404 — function missing on staging' };
  if (status === 200) return { ok: false, reason: '200 — anon can execute this SECURITY DEFINER function' };
  return { ok: false, reason: `unexpected HTTP ${status}` };
}

/** Offline migration analysis. Pure: takes [{name, sql}]. */
export function analyzeMigrations(files) {
  const failures = [];
  const all = files.map((f) => f.sql).join('\n');
  const tables = new Set(
    [...all.matchAll(/create table if not exists public\.(\w+)/gi)].map((m) => m[1].toLowerCase()),
  );
  const rls = new Set(
    [...all.matchAll(/alter table (?:public\.)?(\w+) enable row level security/gi)].map((m) => m[1].toLowerCase()),
  );
  // 0004 enables RLS for server-only tables in a DO loop over an array.
  for (const loop of all.matchAll(/foreach t in array array\[([^\]]+)\]/gi)) {
    if (!/enable row level security/i.test(all.slice(loop.index, loop.index + 600))) continue;
    for (const name of loop[1].matchAll(/'(\w+)'/g)) rls.add(name[1].toLowerCase());
  }
  for (const table of tables) {
    if (!rls.has(table)) failures.push(`table ${table} is created but RLS is never enabled`);
  }
  for (const table of Object.keys(TABLE_PROBES)) {
    if (!tables.has(table)) failures.push(`expected table ${table} is never created by the migrations`);
  }
  for (const fn of ALL_FUNCTIONS) {
    if (!new RegExp(`create (or replace )?function public\\.${fn}\\b`, 'i').test(all)) {
      failures.push(`function ${fn} is never created`);
      continue;
    }
    for (const role of ['PUBLIC', 'anon', 'authenticated']) {
      if (!new RegExp(`revoke all on function public\\.${fn}\\([^)]*\\) from ${role}`, 'i').test(all)) {
        failures.push(`function ${fn}: EXECUTE not revoked from ${role}`);
      }
    }
    if (!new RegExp(`grant execute on function public\\.${fn}\\([^)]*\\) to service_role`, 'i').test(all)) {
      failures.push(`function ${fn}: EXECUTE not granted to service_role`);
    }
  }
  const required = [
    ['permissive users policy dropped', /drop policy if exists "users_read_own_or_any"/i],
    ['own-row users policy', /create policy "users_read_own" on public\.users[\s\S]{0,120}auth\.uid\(\) = id/i],
    ['one completed verification index', /create unique index if not exists user_actions_one_completed/i],
    ['leaderboard opt-out column', /leaderboard_opt_out/],
    ['completion double-count guard', /completion_rank/i],
    ['verify photo hash column', /verify_photo_hash/],
    ['0016 material_condition column', /material_condition/],
    ['0016 disposal_recommendation column', /disposal_recommendation/],
    ['0016 opt-out index', /users_leaderboard_opt_out_idx/],
    ['0016 lower-email index', /users_email_lower_idx/],
    ['0015 fail-closed trigger', /duplicate-photo check unavailable, retry/],
    ['0017 email_normalized column', /email_normalized/],
    ['0017 leaderboard_opted_out function', /leaderboard_opted_out/],
    ['0017 packaging_size_band column', /packaging_size_band/],
  ];
  for (const [label, re] of required) if (!re.test(all)) failures.push(`missing: ${label}`);
  return { failures, tables: [...tables].sort(), rlsTables: [...rls].sort() };
}

async function main() {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => !['--live', '--offline', '--help', '-h'].includes(a));
  if (unknown.length || (args.includes('--live') && args.includes('--offline'))) {
    console.error('usage: node scripts/validate-db-config.mjs [--offline | --live]');
    process.exit(2);
  }
  if (args.includes('--help') || args.includes('-h')) {
    console.log('usage: node scripts/validate-db-config.mjs [--offline | --live]  (default: offline, no network)');
    return;
  }
  let fail = 0;
  const ok = (cond, msg) => { console.log(`${cond ? 'OK' : 'FAIL'} ${msg}`); if (!cond) fail += 1; };

  ok(STAGING_REF !== PROD_REF, 'staging and production refs distinct');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const dir = path.join(root, 'supabase', 'migrations');
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
    .map((name) => ({ name, sql: readFileSync(path.join(dir, name), 'utf8') }));
  ok(files.length >= 11, `migrations present: ${files.length}`);
  const { failures, tables } = analyzeMigrations(files);
  for (const f of failures) ok(false, f);
  if (!failures.length) {
    ok(true, `offline: ${tables.length} tables all RLS-enabled, ${ALL_FUNCTIONS.length} functions service_role-only, guards present`);
  }

  if (!args.includes('--live')) {
    console.log('Offline mode: no network. Live staging probe: --live (see header).');
    process.exit(fail ? 1 : 0);
  }

  const url = (process.env.ECOVATE_STAGING_SUPABASE_URL || process.env.DB_VALIDATE_URL || '').replace(/\/$/, '');
  const anonKey = process.env.ECOVATE_STAGING_SUPABASE_ANON_KEY || process.env.DB_VALIDATE_ANON_KEY || '';
  if (!url || !anonKey) {
    console.error('FAIL live mode needs ECOVATE_STAGING_SUPABASE_URL and ECOVATE_STAGING_SUPABASE_ANON_KEY');
    process.exit(2);
  }
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { /* refused below */ }
  if (host === `${PROD_REF}.supabase.co`) {
    console.error('FAIL refusing production live check: this validator is staging-only (no override).');
    process.exit(1);
  }
  // Staging, or an explicit scratch project for DR drills:
  // DB_VALIDATE_SCRATCH_HOST=<ref>.supabase.co + confirm word.
  // Production is refused above with no override either way.
  const scratch = (process.env.DB_VALIDATE_SCRATCH_HOST || '').toLowerCase();
  const isScratch = scratch && host === scratch &&
    process.env.DB_VALIDATE_SCRATCH_CONFIRM === 'scratch';
  if (host !== `${STAGING_REF}.supabase.co` && !isScratch) {
    console.error(`FAIL refusing live check: host must be staging ${STAGING_REF}.supabase.co or DB_VALIDATE_SCRATCH_HOST with DB_VALIDATE_SCRATCH_CONFIRM=scratch`);
    process.exit(1);
  }
  assertStagingTarget(url, 'staging Supabase URL');

  // Redirects are never followed (same rule as the other
  // staging scripts): the apikey must only ever go to the
  // allowlisted staging host, and a 3xx is reported as itself
  // instead of being masked by wherever it points. A network
  // error becomes status 0 so every probe fails cleanly with a
  // summary instead of an unhandled stack trace.
  const get = async (pathSuffix, headers) => {
    try {
      const res = await fetch(`${url}/rest/v1/${pathSuffix}`, {
        headers, redirect: 'manual', signal: AbortSignal.timeout(15000),
      });
      const body = await res.json().catch(() => null);
      return { status: res.status, body };
    } catch {
      return { status: 0, body: null };
    }
  };

  const noKey = await get('', {});
  ok(noKey.status === 401, `live: no apikey -> 401 (got ${noKey.status})`);
  const badKey = await get('', { apikey: 'invalid-key-for-validation-probe' });
  ok(badKey.status === 401, `live: invalid apikey -> 401 (got ${badKey.status})`);
  const rootDoc = await get('', { apikey: anonKey });
  ok(rootDoc.status === 200, `live: staging anon key -> 200 at /rest/v1/ (got ${rootDoc.status})`);
  ok(
    Boolean(rootDoc.body && typeof rootDoc.body === 'object' && rootDoc.body.paths),
    'live: root document is an OpenAPI spec with paths',
  );

  for (const [table, column] of Object.entries(TABLE_PROBES)) {
    const probe = await get(`${table}?select=${column}&limit=1`, { apikey: anonKey });
    const verdict = classifyTableProbe(table, probe.status, probe.body);
    ok(verdict.ok, `live: anon ${table} ${verdict.reason}`);
  }
  for (const [fn, query] of RPC_PROBES) {
    const probe = await get(`rpc/${fn}${query}`, { apikey: anonKey });
    const verdict = classifyRpcProbe(probe.status);
    ok(verdict.ok, `live: anon rpc ${fn} ${verdict.reason}`);
  }
  console.log('note: check_rate_limit/prune_rate_limit_buckets not called live (they write); grants checked offline.');

  const tokenB = process.env.ECOVATE_TOKEN_B;
  if (tokenB) {
    const headers = { apikey: anonKey, Authorization: `Bearer ${tokenB}` };
    const bUsers = await get('users?select=id', headers);
    ok(
      bUsers.status === 200 && Array.isArray(bUsers.body) && bUsers.body.length <= 1,
      `live: B reads at most own users row (HTTP ${bUsers.status}, rows ${Array.isArray(bUsers.body) ? bUsers.body.length : 'n/a'})`,
    );
    const bScans = await get('scans?select=id,user_id&limit=50', headers);
    ok(bScans.status === 200 && Array.isArray(bScans.body), `live: B scans query succeeds (HTTP ${bScans.status})`);
    if (Array.isArray(bScans.body) && Array.isArray(bUsers.body) && bUsers.body.length === 1) {
      ok(bScans.body.every((s) => s.user_id === bUsers.body[0].id), 'live: B scans all belong to B');
    }
    const scanId = process.env.ECOVATE_SCAN_ID;
    if (scanId && Array.isArray(bScans.body)) {
      ok(bScans.body.every((s) => s.id !== scanId), 'live: B scans exclude A seeded scan');
    } else if (!scanId) {
      console.log('skip - ECOVATE_SCAN_ID unset, A-scan exclusion not checked');
    }
  } else {
    console.log('skip - ECOVATE_TOKEN_B unset, signed-in RLS checks not run');
  }

  console.log(fail ? `validate-db-config: ${fail} failure(s)` : 'validate-db-config: OK (live staging, read-only)');
  process.exit(fail ? 1 : 0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  await main();
}
