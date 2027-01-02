/**
 * Optional-migration status: no silent degrade.
 *
 * Several features activate only after a one-time SQL file runs
 * in Supabase (leaderboard opt-out column, verify photo hash,
 * ops persistence, ...). The code falls back gracefully until
 * then, but a fallback nobody can see reads as "working" while
 * a protection is off. So:
 * - warnMissingMigration() logs once per instance per hour at
 *   each fallback point (Vercel logs), and
 * - migrationStatus() probes the known optional objects and is
 *   surfaced on the owner-only GET /api/metrics, so the state
 *   is checkable without reading logs.
 * Probes are read-only selects of one row; results are cached
 * per instance for 5 minutes. Status is 'ok' | 'missing' |
 * 'error' — an unreachable database is 'error', never 'ok'.
 */

// serverDb is imported lazily inside migrationStatus(): this
// module's pure helpers (warnMissingMigration,
// isMissingObjectError) must stay importable in tests without
// Supabase env vars, and creating the client throws without
// them.
type ServerDb = typeof import('./data/supabase').serverDb;

const warnedAt = new Map<string, number>();
const WARN_INTERVAL_MS = 60 * 60 * 1000;

export function warnMissingMigration(id: string, detail: string): void {
  const now = Date.now();
  if (now - (warnedAt.get(id) || 0) < WARN_INTERVAL_MS) return;
  warnedAt.set(id, now);
  console.warn(`[migration-missing] ${id}: ${detail}`);
  // Also alert the owner (once per object per day, claimed in
  // alert_events): a fallback staying active should not depend
  // on someone reading logs. Dynamic import keeps this
  // module's pure helpers importable in tests without Supabase
  // env vars; a failed import must never break the caller.
  void import('./alerts')
    .then((alerts) => alerts.recordMigrationAlert(id))
    .catch(() => { /* log line above still stands */ });
}

export interface MigrationCheck {
  id: string;
  /** SQL file that creates it. */
  sql: string;
  status: 'ok' | 'missing' | 'error';
  detail?: string;
}

interface Probe {
  id: string;
  sql: string;
  run: (serverDb: ServerDb) => Promise<{ error: unknown }>;
}

const PROBES: Probe[] = [
  {
    id: 'users.leaderboard_opt_out',
    sql: 'docs/leaderboard.sql (or docs/security-privacy.sql)',
    run: async (serverDb) => serverDb.from('users').select('leaderboard_opt_out').limit(1),
  },
  {
    id: 'user_actions.verify_photo_hash',
    sql: 'docs/security-privacy.sql',
    run: async (serverDb) => serverDb.from('user_actions').select('verify_photo_hash').limit(1),
  },
  {
    id: 'user_actions.verify_outcome',
    sql: 'docs/ops-persistence.sql',
    run: async (serverDb) => serverDb.from('user_actions').select('verify_outcome, verify_reason').limit(1),
  },
  {
    id: 'usage_attempts',
    sql: 'supabase-schema.sql',
    run: async (serverDb) => serverDb.from('usage_attempts').select('id').limit(1),
  },
  {
    id: 'usage_attempts.scan_id',
    sql: 'docs/concurrency-constraints.sql',
    run: async (serverDb) => serverDb.from('usage_attempts').select('scan_id').limit(1),
  },
  {
    id: 'ai_metrics',
    sql: 'docs/ops-persistence.sql',
    run: async (serverDb) => serverDb.from('ai_metrics').select('id').limit(1),
  },
  {
    id: 'provider_circuit',
    sql: 'docs/ops-persistence.sql',
    run: async (serverDb) => serverDb.from('provider_circuit').select('provider').limit(1),
  },
  {
    id: 'rate_limit_buckets',
    sql: 'supabase/migrations/0009_durable_rate_limit.sql',
    run: async (serverDb) => serverDb.from('rate_limit_buckets').select('bucket_key').limit(1),
  },
  {
    id: 'ai_metrics.cache_cost_columns',
    sql: 'supabase/migrations/0010_ai_metrics_cache_cost.sql',
    run: async (serverDb) =>
      serverDb.from('ai_metrics').select('cache_hit, cost_usd, input_tokens, output_tokens, cost_status').limit(1),
  },
  {
    id: 'user_actions.verify_photo_hash_bands',
    sql: 'supabase/migrations/0012_duplicate_photo_bands.sql',
    run: async (serverDb) => serverDb.from('user_actions').select('verify_photo_dhash, verify_photo_sha256, verify_photo_dhash_band1, verify_photo_dhash_band2, verify_photo_dhash_band3, verify_photo_dhash_band4, verify_photo_dhash_band5, verify_photo_dhash_band6').limit(1),
  },
  {
    // Crop-hash bands (0022): until it runs (prod + staging),
    // the indexed duplicate lookup errors on the missing crop
    // columns and the verify route falls back to the full
    // paged scan — correct, just slower.
    id: 'user_actions.verify_photo_crop_hash_bands',
    sql: 'supabase/migrations/0022_duplicate_photo_crop_bands.sql',
    run: async (serverDb) => serverDb.from('user_actions').select('verify_photo_crop_dhash, verify_photo_crop_dhash_band1, verify_photo_crop_dhash_band2, verify_photo_crop_dhash_band3, verify_photo_crop_dhash_band4, verify_photo_crop_dhash_band5, verify_photo_crop_dhash_band6').limit(1),
  },
  {
    id: 'leaderboard_opted_out',
    sql: 'supabase/migrations/0017_normalized_email_opt_out.sql',
    run: async (serverDb) =>
      serverDb.rpc('leaderboard_opted_out', { p_ids: [], p_emails: [] }),
  },
  {
    id: 'scans.packaging_size_band',
    sql: 'supabase/migrations/0017_normalized_email_opt_out.sql',
    run: async (serverDb) => serverDb.from('scans').select('packaging_size_band').limit(1),
  },
  {
    // Canonical disposal input (0020): until it runs, scans save
    // without disposal_input (degraded, exposed in the scan
    // response) and reopened scans recompute disposal from the
    // material/condition fallback instead of the same input.
    id: 'scans.disposal_input',
    sql: 'supabase/migrations/0020_scan_disposal_input.sql',
    run: async (serverDb) => serverDb.from('scans').select('disposal_input').limit(1),
  },
  {
    id: 'alert_events',
    sql: 'docs/concurrency-constraints.sql',
    run: async (serverDb) => serverDb.from('alert_events').select('id').limit(1),
  },
];

// PostgREST/Postgres "object does not exist" shapes: missing
// table (42P01/PGRST205), missing column (42703/PGRST204),
// missing function (42883/PGRST202).
export function isMissingObjectError(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  const text = `${e?.code || ''} ${e?.message || ''} ${String(err)}`;
  return /42P01|42703|42883|PGRST202|PGRST204|PGRST205|does not exist|Could not find the (table|column|function)/i.test(text);
}

let cached: { at: number; checks: MigrationCheck[] } | null = null;
const CACHE_MS = 5 * 60 * 1000;

export async function migrationStatus(): Promise<MigrationCheck[]> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.checks;
  const { serverDb } = await import('./data/supabase');
  const checks = await Promise.all(
    PROBES.map(async (probe): Promise<MigrationCheck> => {
      try {
        const { error } = await probe.run(serverDb);
        if (!error) return { id: probe.id, sql: probe.sql, status: 'ok' };
        if (isMissingObjectError(error)) {
          warnMissingMigration(probe.id, `not present yet; run ${probe.sql}`);
          return { id: probe.id, sql: probe.sql, status: 'missing' };
        }
        return {
          id: probe.id,
          sql: probe.sql,
          status: 'error',
          detail: String((error as { message?: unknown })?.message || error).slice(0, 200),
        };
      } catch (err) {
        return {
          id: probe.id,
          sql: probe.sql,
          status: isMissingObjectError(err) ? 'missing' : 'error',
          detail: String(err).slice(0, 200),
        };
      }
    }),
  );
  cached = { at: Date.now(), checks };
  return checks;
}
