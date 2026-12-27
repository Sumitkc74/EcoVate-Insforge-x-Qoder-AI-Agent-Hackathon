/**
 * Operational alert rules: which metric events become alert
 * signals, and at what thresholds. Pure (no DB, no env reads
 * beyond the object passed in) so the thresholds are testable
 * without Supabase; src/lib/alerts.ts owns counting, cooldown
 * claims, and delivery.
 *
 * Signals (each counted over a rolling window in
 * alert_events, delivered at most once per cooldown):
 * - route failures: the original alert — 5 failures of one
 *   route in 10 minutes (guest_limit hits: 10).
 * - provider failures: 5 failures naming the same provider
 *   in 10 minutes, so a Gemini/Groq outage alerts as itself
 *   instead of hiding inside route counts. Only where the
 *   caller actually knows the provider; scan_source values
 *   (ai_vision/manual/on_device) are not providers and never
 *   become one.
 * - latency: 5 calls of one route at or over the latency
 *   threshold (default 20s) in 10 minutes. One slow call is
 *   noise; a run of them is a provider or platform problem.
 * - cost: estimated provider spend over a rolling hour at or
 *   over ALERT_COST_USD_PER_HOUR. Disabled unless the owner
 *   sets that budget — there is no invented default spend
 *   limit, and uncosted rows (no token counts) never count
 *   as free or as spend. Handled separately in alerts.ts
 *   because it sums dollars, not occurrences.
 * - migration errors: a missing optional-migration object
 *   (warnMissingMigration) alerts once per object per day.
 *   The warning is already throttled hourly per instance;
 *   the alert makes it reach the owner instead of only logs.
 * - provider circuit opens: a quota/rate-limit circuit opening
 *   (provider-circuit.ts) alerts once per provider per hour —
 *   that is the rate-limit-fallback moment (the other provider
 *   starts answering), and it happens once per outage, so the
 *   repeated-failure threshold above would never see it.
 * - rate-limit fallback: the durable DB limiter falling back to
 *   the per-instance memory limiter (durable-rate-limit.ts).
 *   10 fallbacks in 10 minutes: one is a blip, a run means the
 *   shared limit is not actually shared.
 * - DB failures: a database error that fails a request closed
 *   (e.g. the duplicate-photo check answering 503). 5 in 10 min.
 * - deletion failures: account/history deletion errors. 3 in
 *   10 minutes — deletion is a privacy promise, so this is
 *   deliberately more sensitive than a generic route failure.
 * - disposal errors: the deterministic disposal assessment
 *   threw (route 'disposal', or extra.disposalError). 3 in
 *   10 minutes, keyed by where it failed. Disposal is pure
 *   local logic, so any repeat is a code/data bug, not a
 *   provider blip — hence tighter than route failures. This
 *   replaces the generic route signal for that event so one
 *   failure does not count toward two thresholds.
 *
 * Every threshold is owner-tunable by env; invalid values
 * fall back to the defaults rather than disabling alerts.
 */

export interface AlertThresholds {
  windowMs: number;
  cooldownMs: number;
  routeFailures: number;
  guestLimitHits: number;
  providerFailures: number;
  latencyMs: number;
  latencyCount: number;
  /** Null = cost alerting disabled (owner has set no budget). */
  costUsdPerHour: number | null;
  migrationCooldownMs: number;
  rateLimitFallbacks: number;
  dbFailures: number;
  deletionFailures: number;
  disposalErrors: number;
}

export const DEFAULT_ALERT_THRESHOLDS: AlertThresholds = {
  windowMs: 10 * 60 * 1000,
  cooldownMs: 60 * 60 * 1000,
  routeFailures: 5,
  guestLimitHits: 10,
  providerFailures: 5,
  latencyMs: 20_000,
  latencyCount: 5,
  costUsdPerHour: null,
  migrationCooldownMs: 24 * 60 * 60 * 1000,
  rateLimitFallbacks: 10,
  dbFailures: 5,
  deletionFailures: 3,
  disposalErrors: 3,
};

function positiveInt(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function positiveNumber(value: string | undefined): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function alertThresholdsFromEnv(
  env: Record<string, string | undefined> = process.env,
): AlertThresholds {
  const d = DEFAULT_ALERT_THRESHOLDS;
  return {
    windowMs: d.windowMs,
    cooldownMs: d.cooldownMs,
    routeFailures: positiveInt(env.ALERT_ROUTE_FAILURES, d.routeFailures),
    guestLimitHits: positiveInt(env.ALERT_GUEST_LIMIT_HITS, d.guestLimitHits),
    providerFailures: positiveInt(env.ALERT_PROVIDER_FAILURES, d.providerFailures),
    latencyMs: positiveInt(env.ALERT_LATENCY_MS, d.latencyMs),
    latencyCount: positiveInt(env.ALERT_LATENCY_COUNT, d.latencyCount),
    costUsdPerHour: positiveNumber(env.ALERT_COST_USD_PER_HOUR),
    migrationCooldownMs: d.migrationCooldownMs,
    rateLimitFallbacks: positiveInt(env.ALERT_RATE_LIMIT_FALLBACKS, d.rateLimitFallbacks),
    dbFailures: positiveInt(env.ALERT_DB_FAILURES, d.dbFailures),
    deletionFailures: positiveInt(env.ALERT_DELETION_FAILURES, d.deletionFailures),
    disposalErrors: positiveInt(env.ALERT_DISPOSAL_ERRORS, d.disposalErrors),
  };
}

export type AlertSignalKind =
  | 'route_failure' | 'provider_failure' | 'latency' | 'migration'
  | 'provider_circuit' | 'rate_limit_fallback' | 'db_failure' | 'deletion_failure'
  | 'disposal_error';

export interface AlertSignal {
  kind: AlertSignalKind;
  /** alert_events.route key: counting + cooldown are per key. */
  key: string;
  /** Occurrences inside windowMs that trigger delivery. */
  threshold: number;
  windowMs: number;
  cooldownMs: number;
  /** Alert text for a given in-window count. No user data. */
  describe: (count: number) => string;
}

const ROUTE_LABELS: Record<string, string> = {
  scan: 'scan',
  diy: 'DIY idea',
  verify: 'verification',
};

// Values that ride in provider/source fields but are not a
// provider: our own cache, no call at all, and scan sources.
const NON_PROVIDERS = new Set([
  'cache', 'none', 'manual', 'on_device', 'ai_vision', 'unknown',
]);

/** Normalized provider name from metric extras, or null. */
export function metricProvider(extra: Record<string, unknown> = {}): string | null {
  const raw = extra.provider ?? extra.source;
  if (typeof raw !== 'string') return null;
  const provider = raw.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(provider)) return null;
  return NON_PROVIDERS.has(provider) ? null : provider;
}

export function isFailureOutcome(outcome: string, extra: Record<string, unknown> = {}): boolean {
  return outcome === 'error' || outcome === 'hit' || extra.unavailable === true;
}

/**
 * Signals one metric event contributes to. A single event can
 * feed several (a slow provider failure counts toward route,
 * provider, and latency). Cost is not here: see header.
 */
export function alertSignalsForMetric(
  route: string,
  outcome: string,
  extra: Record<string, unknown> = {},
  thresholds: AlertThresholds = DEFAULT_ALERT_THRESHOLDS,
): AlertSignal[] {
  const signals: AlertSignal[] = [];
  const windowMinutes = Math.round(thresholds.windowMs / 60_000);
  if (isFailureOutcome(outcome, extra)) {
    if (route === 'disposal' || extra.disposalError === true) {
      signals.push(disposalErrorAlertSignal(
        typeof extra.where === 'string' ? extra.where : route, thresholds,
      ));
    } else if (route === 'guest_limit') {
      signals.push({
        kind: 'route_failure',
        key: 'guest_limit',
        threshold: thresholds.guestLimitHits,
        windowMs: thresholds.windowMs,
        cooldownMs: thresholds.cooldownMs,
        describe: (count) => `EcoVate alert: ${count} guest-limit hits in ${windowMinutes} minutes.`,
      });
    } else {
      const label = ROUTE_LABELS[route] || route;
      signals.push({
        kind: 'route_failure',
        key: route,
        threshold: thresholds.routeFailures,
        windowMs: thresholds.windowMs,
        cooldownMs: thresholds.cooldownMs,
        describe: (count) => `EcoVate alert: ${count} ${label} failures in ${windowMinutes} minutes.`,
      });
    }
    const provider = metricProvider(extra);
    if (provider) {
      signals.push({
        kind: 'provider_failure',
        key: `provider:${provider}`,
        threshold: thresholds.providerFailures,
        windowMs: thresholds.windowMs,
        cooldownMs: thresholds.cooldownMs,
        describe: (count) =>
          `EcoVate alert: provider ${provider} failed ${count} times in ${windowMinutes} minutes.`,
      });
    }
  }
  const latencyMs = Number(extra.latencyMs);
  if (Number.isFinite(latencyMs) && latencyMs >= thresholds.latencyMs) {
    const label = ROUTE_LABELS[route] || route;
    signals.push({
      kind: 'latency',
      key: `latency:${route}`,
      threshold: thresholds.latencyCount,
      windowMs: thresholds.windowMs,
      cooldownMs: thresholds.cooldownMs,
      describe: (count) =>
        `EcoVate alert: ${count} ${label} calls took ${Math.round(thresholds.latencyMs / 1000)}s or longer in ${windowMinutes} minutes.`,
    });
  }
  return signals;
}

/** One missing-migration object; threshold 1, daily cooldown. */
export function migrationAlertSignal(
  migrationId: string,
  thresholds: AlertThresholds = DEFAULT_ALERT_THRESHOLDS,
): AlertSignal {
  const id = migrationId.trim().slice(0, 120) || 'unknown';
  return {
    kind: 'migration',
    key: `migration:${id}`,
    threshold: 1,
    windowMs: thresholds.windowMs,
    cooldownMs: thresholds.migrationCooldownMs,
    describe: () =>
      `EcoVate alert: optional migration missing (${id}); a fallback is active. See GET /api/metrics for the SQL file to run.`,
  };
}

/** Safe label for an operational key: lowercase slug, bounded. */
function safeLabel(raw: string): string {
  const label = raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return label || 'unknown';
}

/**
 * A provider quota/rate-limit circuit just opened: calls now
 * fall back to the other provider (or fail). Threshold 1 — the
 * circuit itself is the throttle (it stays open for its
 * duration), so waiting for repeats would miss the event.
 */
export function providerCircuitAlertSignal(
  provider: string,
  thresholds: AlertThresholds = DEFAULT_ALERT_THRESHOLDS,
): AlertSignal {
  const name = safeLabel(provider);
  return {
    kind: 'provider_circuit',
    key: `provider_circuit:${name}`,
    threshold: 1,
    windowMs: thresholds.windowMs,
    cooldownMs: thresholds.cooldownMs,
    describe: () =>
      `EcoVate alert: provider ${name} hit its quota/rate limit; its circuit is open and calls are falling back.`,
  };
}

/** Durable rate limiter fell back to the per-instance limiter. */
export function rateLimitFallbackAlertSignal(
  scope: string,
  thresholds: AlertThresholds = DEFAULT_ALERT_THRESHOLDS,
): AlertSignal {
  const name = safeLabel(scope);
  const windowMinutes = Math.round(thresholds.windowMs / 60_000);
  return {
    kind: 'rate_limit_fallback',
    key: `rate_limit_fallback:${name}`,
    threshold: thresholds.rateLimitFallbacks,
    windowMs: thresholds.windowMs,
    cooldownMs: thresholds.cooldownMs,
    describe: (count) =>
      `EcoVate alert: durable rate limiting fell back to the per-instance limiter ${count} times in ${windowMinutes} minutes (${name}); the shared limit is not being enforced.`,
  };
}

/** A database error failed a request closed (label = where). */
export function dbFailureAlertSignal(
  where: string,
  thresholds: AlertThresholds = DEFAULT_ALERT_THRESHOLDS,
): AlertSignal {
  const name = safeLabel(where);
  const windowMinutes = Math.round(thresholds.windowMs / 60_000);
  return {
    kind: 'db_failure',
    key: `db_failure:${name}`,
    threshold: thresholds.dbFailures,
    windowMs: thresholds.windowMs,
    cooldownMs: thresholds.cooldownMs,
    describe: (count) =>
      `EcoVate alert: ${count} database failures in ${windowMinutes} minutes (${name}); affected requests are failing closed.`,
  };
}

/** The disposal assessment threw (label = where it failed). */
export function disposalErrorAlertSignal(
  where: string,
  thresholds: AlertThresholds = DEFAULT_ALERT_THRESHOLDS,
): AlertSignal {
  const name = safeLabel(where);
  const windowMinutes = Math.round(thresholds.windowMs / 60_000);
  return {
    kind: 'disposal_error',
    key: `disposal:${name}`,
    threshold: thresholds.disposalErrors,
    windowMs: thresholds.windowMs,
    cooldownMs: thresholds.cooldownMs,
    describe: (count) =>
      `EcoVate alert: disposal assessment failed ${count} times in ${windowMinutes} minutes (${name}); affected scans show disposal as unknown.`,
  };
}

/** An account/history deletion failed (label = which deletion). */
export function deletionFailureAlertSignal(
  where: string,
  thresholds: AlertThresholds = DEFAULT_ALERT_THRESHOLDS,
): AlertSignal {
  const name = safeLabel(where);
  const windowMinutes = Math.round(thresholds.windowMs / 60_000);
  return {
    kind: 'deletion_failure',
    key: `deletion_failure:${name}`,
    threshold: thresholds.deletionFailures,
    windowMs: thresholds.windowMs,
    cooldownMs: thresholds.cooldownMs,
    describe: (count) =>
      `EcoVate alert: ${count} deletion failures in ${windowMinutes} minutes (${name}); data a user asked to delete may still exist.`,
  };
}
