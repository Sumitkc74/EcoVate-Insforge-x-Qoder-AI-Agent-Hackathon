#!/usr/bin/env node
/**
 * Maintenance: retention pruning, orphan-image cleanup, and
 * migration drift detection. Dry-run by default.
 *
 *   node scripts/maintenance.mjs            # plan only, no network
 *   node scripts/maintenance.mjs --check    # offline drift checks
 *   node scripts/maintenance.mjs --alert-check # offline alert config (booleans only)
 *   node scripts/maintenance.mjs --report   # live counts, read-only
 *   node scripts/maintenance.mjs --apply    # live deletes (bounded)
 *
 * What it cleans, and why each bound is safe:
 * - rate_limit_buckets idle > 1 day, via the existing
 *   prune_rate_limit_buckets() RPC (0009). Nothing in the app
 *   called it; buckets otherwise accumulate one row per hashed
 *   key forever. An expired window resets in place anyway, so
 *   pruning never changes a limit decision.
 * - ai_metrics > 90 days, alert_events > 30 days: the same
 *   retention the app already applies opportunistically
 *   (src/lib/ai-metrics.ts, src/lib/alerts.ts); this makes it
 *   happen even in a quiet month.
 * - usage_attempts > 30 days: caps read at most a day back and
 *   the guest-expiry sweep reads 7 days of activity, so 30
 *   days cannot change a cap or expiry decision.
 * - diy_idea_cache untouched > 180 days: cache only; a miss
 *   regenerates. provider_circuit rows whose open_until is
 *   > 7 days past: the breaker is long closed.
 * - Orphan images: storage files under scans/, verifications/
 *   or avatars/ that no row references AND whose owner folder
 *   is not a live user AND that are older than a 7-day grace
 *   period. Referenced files are always kept (guest migration
 *   leaves live photos under the old guest folder), live
 *   owners' unreferenced files are kept (in-flight uploads),
 *   and files with unknown age are kept. This job is the ONLY
 *   orphan cleanup: the old in-app sweep on guest creation read
 *   users/scans/actions unpaged, so past 1000 rows a referenced
 *   photo could look orphaned and be deleted; it was removed.
 *   Every read here pages with a stable order (id / name), so
 *   no row or file is skipped or double-counted between pages.
 * User content (users, scans, user_actions, checklists,
 * supplies) has NO age retention here and never will: deleting
 * it is the user's or the guest-expiry sweep's decision.
 *
 * Live modes need the target named explicitly, so a copied
 * command cannot silently point at the wrong project:
 *   SUPABASE_URL=https://<project>.supabase.co \
 *   SUPABASE_SERVICE_ROLE_KEY=<service role key> \
 *   ECOVATE_MAINTENANCE_TARGET=<project>.supabase.co \
 *   ECOVATE_MAINTENANCE_CONFIRM=report \
 *     node scripts/maintenance.mjs --report
 * (--apply needs CONFIRM=apply.) Take a backup first
 * (docs/ops-monitoring.md); --report before --apply, always.
 * Counts only are printed: no keys, ids, emails, or file paths.
 * See docs/maintenance.md for scheduling.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DAY_MS = 24 * 60 * 60 * 1000;
export const ORPHAN_GRACE_DAYS = 7;
export const ORPHAN_PREFIXES = ['scans', 'verifications', 'avatars'];
export const STORAGE_BUCKET = 'user-uploads';

/** Retention deletes, as {table, column, days, why}. */
export const RETENTION = [
  { table: 'ai_metrics', column: 'created_at', days: 90, why: 'matches in-app retention' },
  { table: 'alert_events', column: 'created_at', days: 30, why: 'matches in-app retention' },
  { table: 'usage_attempts', column: 'created_at', days: 30, why: 'caps read 1 day, guest sweep 7 days' },
  { table: 'diy_idea_cache', column: 'updated_at', days: 180, why: 'cache only, regenerates on miss' },
  { table: 'provider_circuit', column: 'open_until', days: 7, why: 'breaker long closed' },
];

export function retentionCutoff(now, days) {
  return new Date(now - days * DAY_MS).toISOString();
}

/**
 * Which storage files are safe to delete. `files` is
 * [{key, createdAt}] with key like scans/<userId>/<file>;
 * `referenced` is a Set of keys rows still point at;
 * `liveUserIds` is a Set of existing users.id. A file is a
 * candidate only when unreferenced, owner gone, and older
 * than the grace period. Unknown age or unparseable key
 * keeps the file (fail safe, never fail destructive).
 */
export function orphanCandidates(files, referenced, liveUserIds, now = Date.now()) {
  const graceCutoff = now - ORPHAN_GRACE_DAYS * DAY_MS;
  const out = [];
  for (const file of files) {
    const m = /^(scans|verifications|avatars)\/([^/]+)\//.exec(file.key || '');
    if (!m) continue;
    if (referenced.has(file.key)) continue;
    if (liveUserIds.has(m[2])) continue;
    const created = Date.parse(file.createdAt || '');
    if (!Number.isFinite(created) || created >= graceCutoff) continue;
    out.push(file.key);
  }
  return out;
}

/** Storage key from a stored image URL, or null. Mirrors
 * storageKeyFromUrl in src/lib/data/storage.ts for the URL
 * forms rows carry (public object URL, proxy URL, bare key). */
export function storageKeyFromUrl(url) {
  if (!url || typeof url !== 'string') return null;
  const markers = [
    `/storage/v1/object/public/${STORAGE_BUCKET}/`,
    `/api/storage/buckets/${STORAGE_BUCKET}/objects/`,
    '/api/image?key=',
  ];
  for (const marker of markers) {
    const i = url.indexOf(marker);
    if (i >= 0) {
      const rest = url.slice(i + marker.length).split(/[?&#]/)[0];
      try { return decodeURIComponent(rest); } catch { return rest; }
    }
  }
  if (/^(scans|verifications|avatars)\//.test(url)) return url;
  return null;
}

export const DRIFT_CHECKS = [
  'scripts/verify-migrations.mjs',
  'scripts/verify-migrations-0008-0014.mjs', // covers 0008-0017; filename predates 0015
  'scripts/validate-db-config.mjs',
];

/** Threshold env names read by src/lib/alert-rules.ts. */
export const ALERT_THRESHOLD_ENV = [
  'ALERT_ROUTE_FAILURES', 'ALERT_GUEST_LIMIT_HITS',
  'ALERT_PROVIDER_FAILURES', 'ALERT_LATENCY_MS',
  'ALERT_LATENCY_COUNT', 'ALERT_RATE_LIMIT_FALLBACKS',
  'ALERT_DB_FAILURES', 'ALERT_DELETION_FAILURES',
];

/**
 * Offline alert-delivery config check: booleans and env NAMES
 * only, never values (no email, key, or webhook URL is
 * returned or printed). Mirrors deliver() in src/lib/alerts.ts:
 * email needs BOTH ALERT_EMAIL and RESEND_API_KEY and takes
 * precedence over the webhook; a half-set email pair silently
 * falls through to the webhook (or nowhere) — exactly the
 * misconfiguration this surfaces. Invalid thresholds are named
 * because alert-rules.ts silently substitutes defaults for
 * them, and a non-positive cost budget silently disables cost
 * alerting instead of erroring.
 */
export function alertConfigStatus(env = process.env) {
  const emailConfigured = Boolean(env.ALERT_EMAIL && env.RESEND_API_KEY);
  const webhookConfigured = Boolean(env.ALERT_WEBHOOK_URL);
  const invalidThresholds = ALERT_THRESHOLD_ENV.filter((name) => {
    const v = env[name];
    return v !== undefined && v !== '' &&
      !(Number.isInteger(Number(v)) && Number(v) > 0);
  });
  const costRaw = env.ALERT_COST_USD_PER_HOUR;
  const costAlerting = costRaw === undefined || costRaw === '' ? 'off'
    : Number.isFinite(Number(costRaw)) && Number(costRaw) > 0 ? 'on' : 'invalid';
  return {
    emailConfigured,
    webhookConfigured,
    partialEmailConfig: Boolean(env.ALERT_EMAIL) !== Boolean(env.RESEND_API_KEY),
    channel: emailConfigured ? 'email' : webhookConfigured ? 'webhook' : 'none',
    invalidThresholds,
    costAlerting,
  };
}

export function parseArgs(argv) {
  const modes = argv.filter((a) =>
    ['--check', '--alert-check', '--report', '--apply'].includes(a));
  const unknown = argv.filter((a) =>
    !['--check', '--alert-check', '--report', '--apply', '--help', '-h'].includes(a) &&
    !a.startsWith('--limit='));
  let limit = 100;
  for (const a of argv) {
    if (a.startsWith('--limit=')) limit = Number(a.slice('--limit='.length));
  }
  if (unknown.length) return { error: `unknown argument(s): ${unknown.join(', ')}` };
  if (modes.length > 1) return { error: 'pick one of --check, --alert-check, --report, --apply' };
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
    return { error: '--limit must be an integer 1-1000 (orphan deletes per run)' };
  }
  return { mode: modes[0]?.slice(2) ?? 'plan', limit };
}

function printPlan(limit) {
  console.log('maintenance plan (dry run: no network, nothing deleted)');
  console.log('- rate_limit_buckets: prune_rate_limit_buckets() (idle > 1 day)');
  for (const r of RETENTION) {
    console.log(`- ${r.table}: delete ${r.column} older than ${r.days} days (${r.why})`);
  }
  console.log(`- orphan images: unreferenced + owner gone + older than ${ORPHAN_GRACE_DAYS} days, max ${limit}/run`);
  console.log('- migration drift: node scripts/maintenance.mjs --check');
  console.log('- alert config: node scripts/maintenance.mjs --alert-check (offline, booleans only)');
  console.log('Live counts: --report. Deletes: --apply. Both need the');
  console.log('explicit target env in this file\'s header; backup first.');
}

function runAlertCheck() {
  const s = alertConfigStatus();
  console.log('alert config check (offline: nothing sent, values never printed)');
  console.log(`- email channel (ALERT_EMAIL + RESEND_API_KEY): ${s.emailConfigured ? 'configured' : 'not configured'}`);
  console.log(`- webhook channel (ALERT_WEBHOOK_URL): ${s.webhookConfigured ? 'configured' : 'not configured'}`);
  console.log(`- delivery channel used: ${s.channel}${s.channel === 'email' && s.webhookConfigured ? ' (email takes precedence; webhook is not also sent)' : ''}`);
  if (s.partialEmailConfig) {
    console.log('- WARNING: only one of ALERT_EMAIL / RESEND_API_KEY is set — email delivery is off until both are set');
  }
  console.log(`- cost alerting (ALERT_COST_USD_PER_HOUR): ${s.costAlerting}`);
  if (s.invalidThresholds.length) {
    console.log(`- WARNING: invalid threshold value(s), defaults silently used: ${s.invalidThresholds.join(', ')}`);
  }
  const ok = s.channel !== 'none' && !s.partialEmailConfig &&
    s.invalidThresholds.length === 0 && s.costAlerting !== 'invalid';
  console.log(ok
    ? 'alert-check: a delivery channel is configured. This proves config shape only — send POST /api/alerts/test to prove delivery.'
    : 'alert-check: FAILED — alerts would not deliver as configured (see above).');
  return ok ? 0 : 1;
}

function runCheck(root) {
  let failed = 0;
  for (const script of DRIFT_CHECKS) {
    const res = spawnSync(process.execPath, [path.join(root, script)], { stdio: 'inherit' });
    if (res.status !== 0) failed += 1;
  }
  console.log(failed
    ? `maintenance --check: ${failed} drift check(s) FAILED`
    : 'maintenance --check: no migration drift detected (offline)');
  return failed ? 1 : 0;
}

// --- Live modes -------------------------------------------------

/** Known project hosts behind the friendly target names. The
 * repository secret was set to "production", so the alias must
 * resolve to the exact production host — the guard still
 * refuses any URL that is not that host. */
export const TARGET_ALIASES = {
  production: 'bbjyzqowxnanwpplxogl.supabase.co',
  staging: 'ppdtwqmpnrvstnksmdkb.supabase.co',
};

export function resolveTargetHost(target) {
  const t = String(target || '').trim().toLowerCase();
  return TARGET_ALIASES[t] ?? t;
}

function liveConfig(mode) {
  const url = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  const target = resolveTargetHost(process.env.ECOVATE_MAINTENANCE_TARGET);
  const confirm = process.env.ECOVATE_MAINTENANCE_CONFIRM || '';
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { /* refused below */ }
  if (!url || !key || !host) {
    console.error('FAIL live mode needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY');
    return null;
  }
  if (target !== host) {
    console.error('FAIL ECOVATE_MAINTENANCE_TARGET must name the SUPABASE_URL host (or production/staging)');
    return null;
  }
  if (confirm !== mode) {
    console.error(`FAIL ECOVATE_MAINTENANCE_CONFIRM must be "${mode}" for --${mode}`);
    return null;
  }
  return { url, key, host };
}

async function rest(cfg, method, suffix, { body, headers = {} } = {}) {
  const res = await fetch(`${cfg.url}${suffix}`, {
    method,
    headers: {
      apikey: cfg.key,
      Authorization: `Bearer ${cfg.key}`,
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* counted below */ }
  return { status: res.status, data, range: res.headers.get('content-range') };
}

/** PostgREST "object does not exist" 404 (missing table
 * PGRST205/42P01, missing function PGRST202/42883). A bare
 * 404 without that body is NOT tolerated: it can mean a wrong
 * URL, which must stay a hard failure. Mirrors
 * isMissingObjectError in src/lib/migration-status.ts. */
export function isMissingObjectResponse(status, data) {
  if (status !== 404) return false;
  const text = [data?.code, data?.message, data?.details, data?.hint]
    .filter(Boolean).join(' ');
  return /PGRST202|PGRST205|42P01|42883|does not exist|Could not find the (table|function)/i
    .test(text);
}

function httpError(label, res) {
  const err = new Error(`${label}: HTTP ${res.status}`);
  err.missingObject = isMissingObjectResponse(res.status, res.data);
  return err;
}

function countFromRange(range) {
  const total = Number(String(range || '').split('/')[1]);
  return Number.isFinite(total) ? total : null;
}

/** Exact-count total from a PostgREST count response. With
 * limit=1, PostgREST answers 206 Partial Content (Content-Range
 * "0-0/<total>") whenever more than one row matches, and 200
 * otherwise; both carry the exact total after the slash. Any
 * other status, or a missing/non-numeric total, yields null. */
export function countFromResponse(status, range) {
  if (status !== 200 && status !== 206) return null;
  return countFromRange(range);
}

async function countRows(cfg, table, column, cutoffIso) {
  const res = await rest(cfg, 'GET',
    `/rest/v1/${table}?select=${column}&${column}=lt.${encodeURIComponent(cutoffIso)}&limit=1`,
    { headers: { Prefer: 'count=exact' } });
  if (res.status !== 200 && res.status !== 206) {
    throw httpError(`count ${table}`, res);
  }
  const total = countFromResponse(res.status, res.range);
  if (total === null) {
    throw new Error(`count ${table}: HTTP ${res.status} without exact total`);
  }
  return total;
}

async function deleteRows(cfg, table, column, cutoffIso) {
  const res = await rest(cfg, 'DELETE',
    `/rest/v1/${table}?${column}=lt.${encodeURIComponent(cutoffIso)}`,
    { headers: { Prefer: 'return=minimal,count=exact' } });
  if (res.status !== 200 && res.status !== 204) {
    throw new Error(`delete ${table}: HTTP ${res.status}`);
  }
  return countFromRange(res.range);
}

/** Page through a table's columns (1000/page) via Range. */
async function fetchAll(cfg, table, columns) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    // order=id: paging without a stable order can skip or repeat
    // rows between pages, which for the referenced-photo set
    // could mark a live photo orphaned.
    const res = await rest(cfg, 'GET', `/rest/v1/${table}?select=${columns}&order=id.asc`, {
      headers: { Range: `${from}-${from + 999}` },
    });
    if (res.status !== 200 && res.status !== 206) {
      throw new Error(`read ${table}: HTTP ${res.status}`);
    }
    if (!Array.isArray(res.data)) throw new Error(`read ${table}: unexpected body`);
    rows.push(...res.data);
    if (res.data.length < 1000) return rows;
  }
}

async function listStoragePrefix(cfg, prefix) {
  const entries = [];
  for (let offset = 0; ; offset += 1000) {
    const res = await rest(cfg, 'POST', `/storage/v1/object/list/${STORAGE_BUCKET}`, {
      body: { prefix, limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } },
    });
    if (res.status !== 200 || !Array.isArray(res.data)) {
      throw new Error(`list storage ${prefix}: HTTP ${res.status}`);
    }
    entries.push(...res.data);
    if (res.data.length < 1000) return entries;
  }
}

async function collectStorageFiles(cfg) {
  const files = [];
  for (const prefix of ORPHAN_PREFIXES) {
    const owners = await listStoragePrefix(cfg, prefix);
    for (const owner of owners) {
      if (!owner?.name) continue;
      if (owner.id !== null && owner.name.includes('.')) {
        files.push({ key: `${prefix}/${owner.name}`, createdAt: owner.created_at || owner.updated_at });
        continue;
      }
      const entries = await listStoragePrefix(cfg, `${prefix}/${owner.name}`);
      for (const f of entries) {
        if (f?.name) {
          files.push({
            key: `${prefix}/${owner.name}/${f.name}`,
            createdAt: f.created_at || f.updated_at,
          });
        }
      }
    }
  }
  return files;
}

async function runLive(mode, limit) {
  const cfg = liveConfig(mode);
  if (!cfg) return 2;
  const now = Date.now();
  console.log(`maintenance --${mode} on ${cfg.host} (counts only)`);
  try {
    // Rate-limit buckets: the RPC deletes, so --report can only
    // count idle rows; --apply calls the RPC itself. Migration
    // 0009 is optional-until-run (the app falls back to the
    // in-memory limiter and alerts via migration-status), so a
    // missing table/function means nothing to prune: warn
    // loudly and continue with the rest, never fail the whole
    // run. Any other error still aborts.
    const idleCutoff = retentionCutoff(now, 1);
    try {
      if (mode === 'report') {
        const n = await countRows(cfg, 'rate_limit_buckets', 'updated_at', idleCutoff);
        console.log(`- rate_limit_buckets idle > 1 day: ${n ?? 'unknown'}`);
      } else {
        const res = await rest(cfg, 'POST', '/rest/v1/rpc/prune_rate_limit_buckets', { body: {} });
        if (res.status !== 200) throw httpError('prune_rate_limit_buckets', res);
        console.log(`- rate_limit_buckets pruned: ${typeof res.data === 'number' ? res.data : 'unknown'}`);
      }
    } catch (err) {
      if (!err.missingObject) throw err;
      console.log('- WARNING rate_limit_buckets missing: migration 0009 not run on this project, durable rate limiting inactive (in-memory fallback), nothing to prune. Run supabase/migrations/0009_durable_rate_limit.sql.');
    }
    for (const r of RETENTION) {
      const cutoff = retentionCutoff(now, r.days);
      if (mode === 'report') {
        const n = await countRows(cfg, r.table, r.column, cutoff);
        console.log(`- ${r.table} older than ${r.days} days: ${n ?? 'unknown'}`);
      } else {
        const n = await deleteRows(cfg, r.table, r.column, cutoff);
        console.log(`- ${r.table} deleted (>${r.days} days): ${n ?? 'unknown'}`);
      }
    }
    // Orphan images: referenced set + live owners first; any
    // read failure aborts before a single delete (fail closed).
    const [scans, actions, users, files] = await Promise.all([
      fetchAll(cfg, 'scans', 'image_url'),
      fetchAll(cfg, 'user_actions', 'image_url'),
      fetchAll(cfg, 'users', 'id,avatar'),
      collectStorageFiles(cfg),
    ]);
    const referenced = new Set();
    for (const row of [...scans, ...actions]) {
      const k = storageKeyFromUrl(row.image_url ?? null);
      if (k) referenced.add(k);
    }
    for (const row of users) {
      const k = storageKeyFromUrl(row.avatar ?? null);
      if (k) referenced.add(k);
    }
    const liveIds = new Set(users.map((u) => u.id));
    const candidates = orphanCandidates(files, referenced, liveIds, now);
    console.log(`- storage files: ${files.length}, referenced: ${referenced.size}, orphan candidates: ${candidates.length}`);
    if (mode === 'apply' && candidates.length) {
      const batch = candidates.slice(0, limit);
      const res = await rest(cfg, 'DELETE', `/storage/v1/object/${STORAGE_BUCKET}`, {
        body: { prefixes: batch },
      });
      if (res.status !== 200) throw new Error(`delete orphan images: HTTP ${res.status}`);
      console.log(`- orphan images deleted: ${batch.length} of ${candidates.length} (limit ${limit})`);
    }
    console.log(mode === 'report'
      ? 'report only: nothing deleted. Re-run with --apply to clean.'
      : 'maintenance --apply done.');
    return 0;
  } catch (err) {
    console.error(`FAIL maintenance --${mode}: ${err.message}`);
    return 1;
  }
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('usage: node scripts/maintenance.mjs [--check | --alert-check | --report | --apply] [--limit=N]');
    return 0;
  }
  if (parsed.error) {
    console.error(`FAIL ${parsed.error}`);
    return 2;
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  if (parsed.mode === 'plan') { printPlan(parsed.limit); return 0; }
  if (parsed.mode === 'check') return runCheck(root);
  if (parsed.mode === 'alert-check') return runAlertCheck();
  return runLive(parsed.mode, parsed.limit);
}

const isMain = process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exit(await main());
