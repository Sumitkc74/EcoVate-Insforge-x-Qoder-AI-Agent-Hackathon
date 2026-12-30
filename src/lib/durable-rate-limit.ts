/**
 * Durable, cross-instance rate limiting via the database
 * (supabase/migrations/0009_durable_rate_limit.sql).
 *
 * The in-memory limiter (lib/rate-limit.ts) is per instance: N
 * instances multiply the effective limit and a restart resets
 * it. check_rate_limit() keeps one fixed-window bucket per key
 * in Postgres, claimed atomically, so every instance shares the
 * same count.
 *
 * Fail-closed shape, graceful until the SQL runs: on ANY
 * problem — migration not run yet, service key unset, DB error,
 * malformed RPC result — the caller-supplied in-memory limiter
 * decides instead and a warning is logged. The fallback is the
 * old per-instance brake, never unlimited. A missing migration
 * logs [migration-missing] (once per instance per hour, via
 * warnMissingMigration) and shows up on GET /api/metrics
 * (lib/migration-status.ts).
 *
 * Privacy: the bucket key is hashed (HMAC-SHA256 with the
 * service key when set, else SHA-256) before it reaches the
 * database, so raw client IPs are never stored. Callers pass a
 * namespaced key like `barcode:ip:<ip>`; only the hash is sent.
 */

import { isMissingObjectError, warnMissingMigration } from './migration-status';
import { signingSecret } from './signing-secret';
import type { RateLimitResult } from './rate-limit';

/** Minimal shape of the service client this module needs (mockable). */
export interface RateLimitRpcClient {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: unknown }>;
}

export interface DurableRateLimitResult extends RateLimitResult {
  /** Which limiter decided: the shared DB bucket or the memory fallback. */
  source: 'durable' | 'memory-fallback';
  /** Hits left in the window when the DB decided; null on fallback. */
  remaining: number | null;
}

export interface DurableRateLimitOptions {
  /** Namespaced key, e.g. `barcode:ip:203.0.113.7`. Hashed before storage. */
  key: string;
  limit: number;
  windowSeconds: number;
  /**
   * In-memory decision used whenever the DB cannot decide.
   * Called at most once, and only on the fallback path, so a
   * durable hit never also spends a memory slot.
   */
  fallback: () => RateLimitResult;
  /** Injectable for tests; defaults to the service-role client. */
  client?: RateLimitRpcClient;
  /** Injectable for tests; defaults to the signing secret. */
  hashSecret?: string;
}

const SQL_FILE = 'supabase/migrations/0009_durable_rate_limit.sql';

// Generic DB errors (not missing-migration) warn at most once
// per instance per hour too: a DB outage must not turn every
// request into a log line.
let lastErrorWarnAt = 0;
const ERROR_WARN_INTERVAL_MS = 60 * 60 * 1000;
function warnDurableError(detail: string): void {
  const now = Date.now();
  if (now - lastErrorWarnAt < ERROR_WARN_INTERVAL_MS) return;
  lastErrorWarnAt = now;
  console.warn(`[rate-limit] durable check unavailable, using in-memory fallback: ${detail}`);
}

/** Hash a bucket key so raw IPs/identifiers never reach the DB. */
export async function hashRateLimitKey(key: string, secret?: string): Promise<string> {
  const data = new TextEncoder().encode(key);
  let digest: ArrayBuffer;
  if (secret) {
    const hmacKey = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    digest = await crypto.subtle.sign('HMAC', hmacKey, data);
  } else {
    digest = await crypto.subtle.digest('SHA-256', data);
  }
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function defaultClient(): Promise<RateLimitRpcClient | null> {
  // No service key: the RPC is service-role only, so there is
  // nothing to call. The route keeps its in-memory brake
  // instead of failing — barcode worked without a DB before.
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  const { serverDb } = await import('./data/supabase');
  return serverDb as unknown as RateLimitRpcClient;
}

function parseRpcResult(data: unknown): { allowed: boolean; retryAfterSeconds: number; remaining: number } | null {
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== 'object') return null;
  const r = row as Record<string, unknown>;
  if (typeof r.allowed !== 'boolean') return null;
  const retryAfterSeconds = Number(r.retry_after_seconds);
  const remaining = Number(r.remaining);
  if (!Number.isFinite(retryAfterSeconds) || !Number.isFinite(remaining)) return null;
  return {
    allowed: r.allowed,
    retryAfterSeconds: r.allowed ? 0 : Math.max(1, Math.ceil(retryAfterSeconds)),
    remaining: Math.max(0, Math.floor(remaining)),
  };
}

// Alert emission is throttled per instance (the alert rule
// counts 10 in 10 minutes across instances; emitting on every
// fallback during a DB outage would write an alert_events row
// per request into the same struggling database).
let lastFallbackAlertAt = 0;
const FALLBACK_ALERT_INTERVAL_MS = 60 * 1000;
function alertRateLimitFallback(scope: string): void {
  const now = Date.now();
  if (now - lastFallbackAlertAt < FALLBACK_ALERT_INTERVAL_MS) return;
  lastFallbackAlertAt = now;
  void import('./alerts')
    .then((alerts) => alerts.recordRateLimitFallbackAlert(scope))
    .catch(() => { /* warning log above still stands */ });
}

export async function checkDurableRateLimit(
  options: DurableRateLimitOptions,
): Promise<DurableRateLimitResult> {
  const fallback = (): DurableRateLimitResult => {
    // Scope is the key's namespace prefix only (e.g. "barcode");
    // the rest of the key can carry a client IP and never alerts.
    alertRateLimitFallback(options.key.split(':')[0] || 'unknown');
    return {
      ...options.fallback(),
      source: 'memory-fallback',
      remaining: null,
    };
  };
  try {
    const client = options.client ?? (await defaultClient());
    if (!client) {
      warnDurableError('SUPABASE_SERVICE_ROLE_KEY is not set');
      return fallback();
    }
    const bucketKey = await hashRateLimitKey(
      options.key,
      options.hashSecret ?? signingSecret(),
    );
    const { data, error } = await client.rpc('check_rate_limit', {
      p_bucket_key: bucketKey,
      p_limit: options.limit,
      p_window_seconds: options.windowSeconds,
    });
    if (error) {
      if (isMissingObjectError(error)) {
        warnMissingMigration(
          'rate_limit_buckets',
          `durable rate limiting inactive, in-memory fallback in use; run ${SQL_FILE}`,
        );
      } else {
        warnDurableError(String((error as { message?: unknown })?.message || error).slice(0, 200));
      }
      return fallback();
    }
    const parsed = parseRpcResult(data);
    if (!parsed) {
      warnDurableError('malformed check_rate_limit result');
      return fallback();
    }
    return { ...parsed, source: 'durable' };
  } catch (err) {
    if (isMissingObjectError(err)) {
      warnMissingMigration(
        'rate_limit_buckets',
        `durable rate limiting inactive, in-memory fallback in use; run ${SQL_FILE}`,
      );
    } else {
      warnDurableError(String(err).slice(0, 200));
    }
    return fallback();
  }
}
