/**
 * ai_metric persistence + summary.
 *
 * recordAiMetric (alerts.ts) always logged one `ai_metric` JSON
 * line, but only failures reached the DB (alert_events), so
 * success rates and latency were unanswerable after the fact.
 * Every metric now also lands in public.ai_metrics when that
 * table exists (docs/ops-persistence.sql); until then the insert
 * fails once, is remembered for a while, and logging continues
 * exactly as before. Only route/outcome/provider/latency plus
 * the cache/cost fields below are stored — never user ids,
 * photos, codes, or free-form extras.
 *
 * Cache/cost: callers pass cacheHit and, where the provider
 * response actually carried token counts, inputTokens/
 * outputTokens. Cost is computed only from those counts plus
 * a rate (caller-supplied, or AI_COST_<PROVIDER>_INPUT_USD_PER_1K
 * / _OUTPUT_USD_PER_1K env vars the owner sets from current
 * pricing — rates are never hard-coded here). Every row gets
 * an explicit cost_status, so "uncosted" is a stated fact
 * (no tokens reached the caller, or no rate configured),
 * never a silent zero. A cache hit or a no-provider-call row
 * is an explicit zero. Today no vision/agent caller receives
 * token counts back (the provider responses' usage fields are
 * discarded inside src/lib/vision and src/lib/agents), so
 * provider rows are honestly uncosted_no_tokens until that
 * plumbing exists; the normalization below costs them
 * automatically once tokens are passed.
 *
 * The cache/cost columns need a one-time migration; until it
 * runs, inserts fall back to the base columns (and /api/metrics
 * selects fall back likewise) rather than failing:
 *   ALTER TABLE public.ai_metrics
 *     ADD COLUMN IF NOT EXISTS cache_hit BOOLEAN,
 *     ADD COLUMN IF NOT EXISTS cost_usd NUMERIC,
 *     ADD COLUMN IF NOT EXISTS input_tokens INTEGER,
 *     ADD COLUMN IF NOT EXISTS output_tokens INTEGER,
 *     ADD COLUMN IF NOT EXISTS cost_status TEXT;
 *
 * summarizeAiMetrics is pure so the aggregation is testable
 * without a DB; /api/metrics feeds it rows (or alert_events
 * failure rows as a fallback source).
 */
import { after } from 'next/server';
// serverDb is imported lazily in the insert task so importing
// this module (tests, summary-only callers) never constructs a
// Supabase client.

export type AiCostStatus =
  | 'costed'
  | 'cache_hit'
  | 'no_provider_call'
  | 'uncosted_no_tokens'
  | 'uncosted_no_rate';

export interface AiMetricRow {
  route: string;
  outcome: string;
  provider?: string | null;
  latency_ms?: number | null;
  unavailable?: boolean | null;
  created_at?: string | null;
  // Served from our own cache/stored result, no provider call.
  // null = caller did not say (legacy rows), never read as a miss.
  cache_hit?: boolean | null;
  // Estimated provider cost in USD; null unless cost_status
  // says the row was costed (or is an explicit zero).
  cost_usd?: number | null;
  input_tokens?: number | null;
  output_tokens?: number | null;
  cost_status?: AiCostStatus | string | null;
}

const DB_RETRY_AFTER_MS = 10 * 60 * 1000;
const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
let dbUnavailableUntil = 0;
let lastRetention = 0;

function clean(value: unknown, max = 64): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, max);
  return trimmed || null;
}

function nonNegativeNumber(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function tokenCount(value: unknown): number | null {
  const n = nonNegativeNumber(value);
  return n === null ? null : Math.round(n);
}

/** Owner-configured per-1k rates from env; unset/invalid = no rate. */
export function providerRatesFromEnv(
  provider: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): { inputUsdPer1k: number | null; outputUsdPer1k: number | null } {
  const key = (provider ?? '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  if (!key) return { inputUsdPer1k: null, outputUsdPer1k: null };
  return {
    inputUsdPer1k: nonNegativeNumber(env[`AI_COST_${key}_INPUT_USD_PER_1K`]),
    outputUsdPer1k: nonNegativeNumber(env[`AI_COST_${key}_OUTPUT_USD_PER_1K`]),
  };
}

export interface NormalizedAiMetricExtra {
  cache_hit: boolean | null;
  cost_usd: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_status: AiCostStatus;
}

/**
 * One normalization for every caller, so cache/cost semantics
 * cannot drift per route. Accepts camelCase or snake_case.
 * Precedence: explicit costUsd > tokens x rate (extra, then
 * env) > cache hit / no-provider-call explicit zero >
 * uncosted with the reason stated.
 */
export function normalizeAiMetricExtra(
  extra: Record<string, unknown> = {},
  provider?: string | null,
  env: Record<string, string | undefined> = process.env,
): NormalizedAiMetricExtra {
  const cacheHitRaw = extra.cacheHit ?? extra.cache_hit;
  const cache_hit = cacheHitRaw === true ? true : cacheHitRaw === false ? false : null;
  const input_tokens = tokenCount(extra.inputTokens ?? extra.input_tokens);
  const output_tokens = tokenCount(extra.outputTokens ?? extra.output_tokens);
  const explicitCost = nonNegativeNumber(extra.costUsd ?? extra.cost_usd);
  if (explicitCost !== null) {
    return { cache_hit, cost_usd: Math.round(explicitCost * 1e6) / 1e6, input_tokens, output_tokens, cost_status: 'costed' };
  }
  if (input_tokens !== null || output_tokens !== null) {
    const envRates = providerRatesFromEnv(provider ?? clean(extra.provider) ?? clean(extra.source), env);
    const cost = estimateProviderCostUsd({
      inputTokens: input_tokens,
      outputTokens: output_tokens,
      inputUsdPer1k: nonNegativeNumber(extra.inputUsdPer1k) ?? envRates.inputUsdPer1k,
      outputUsdPer1k: nonNegativeNumber(extra.outputUsdPer1k) ?? envRates.outputUsdPer1k,
    });
    return cost !== null
      ? { cache_hit, cost_usd: cost, input_tokens, output_tokens, cost_status: 'costed' }
      : { cache_hit, cost_usd: null, input_tokens, output_tokens, cost_status: 'uncosted_no_rate' };
  }
  if (cache_hit === true) {
    return { cache_hit, cost_usd: 0, input_tokens, output_tokens, cost_status: 'cache_hit' };
  }
  if (extra.noProviderCall === true || provider === 'none' || extra.provider === 'none') {
    return { cache_hit, cost_usd: 0, input_tokens, output_tokens, cost_status: 'no_provider_call' };
  }
  return { cache_hit, cost_usd: null, input_tokens, output_tokens, cost_status: 'uncosted_no_tokens' };
}

export function aiMetricRow(
  route: string,
  outcome: string,
  extra: Record<string, unknown> = {},
): Required<Omit<AiMetricRow, 'created_at'>> {
  const latency = Number(extra.latencyMs);
  const provider = clean(extra.provider) || clean(extra.source);
  return {
    route: clean(route) || 'unknown',
    outcome: clean(outcome) || 'unknown',
    provider,
    latency_ms: Number.isFinite(latency) && latency >= 0 ? Math.round(latency) : null,
    unavailable: extra.unavailable === true,
    ...normalizeAiMetricExtra(extra, provider),
  };
}

/** Fire-and-forget insert; missing table degrades to log-only. */
export function recordAiMetricRow(
  route: string,
  outcome: string,
  extra: Record<string, unknown> = {},
): void {
  if (Date.now() < dbUnavailableUntil) return;
  const row = aiMetricRow(route, outcome, extra);
  const task = async () => {
    try {
      const { serverDb } = await import('./data/supabase');
      let { error } = await serverDb.from('ai_metrics').insert([row]);
      if (error) {
        // Cache/cost columns may not exist yet (migration in
        // the header): retry with the base columns so the
        // metric itself is not lost, and only degrade to
        // log-only if that also fails (table missing).
        const baseRow = {
          route: row.route, outcome: row.outcome, provider: row.provider,
          latency_ms: row.latency_ms, unavailable: row.unavailable,
        };
        ({ error } = await serverDb.from('ai_metrics').insert([baseRow]));
      }
      if (error) {
        dbUnavailableUntil = Date.now() + DB_RETRY_AFTER_MS;
        return;
      }
      if (Date.now() - lastRetention > 24 * 60 * 60 * 1000) {
        lastRetention = Date.now();
        await serverDb
          .from('ai_metrics')
          .delete()
          .lt('created_at', new Date(Date.now() - RETENTION_MS).toISOString());
      }
    } catch {
      dbUnavailableUntil = Date.now() + DB_RETRY_AFTER_MS;
    }
  };
  try {
    after(task);
  } catch {
    void task();
  }
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

export interface AiMetricBucket {
  total: number;
  /** outcome 'error' or unavailable; guest-limit hits are not failures. */
  failures: number;
  /** failures / total, null only for an empty bucket. */
  failureRate: number | null;
  cacheHits: number;
  cacheMisses: number;
  /** Rows whose cache status was never recorded (legacy). */
  cacheUnknown: number;
  costUsdTotal: number;
  costed: number;
  uncosted: number;
}

export interface AiMetricSummary {
  total: number;
  byRoute: Record<string, { total: number; outcomes: Record<string, number>; unavailable: number } & AiMetricBucket>;
  /** Provider -> row count (kept for existing consumers). */
  byProvider: Record<string, number>;
  /** Provider -> cache/cost bucket; 'unknown' when none recorded. */
  providerSummary: Record<string, AiMetricBucket>;
  latencyMs: { n: number; avg: number | null; p50: number | null; p95: number | null };
  // Cache: hits are rows flagged cache_hit or outcome
  // 'cache_hit'; misses are rows explicitly cache_hit=false.
  // `rate` is hits / all rows (a floor while legacy rows have
  // no cache status); `knownRate` is hits / (hits + misses)
  // over rows that recorded a status, null when none did.
  cache: { hits: number; misses: number; unknown: number; rate: number | null; knownRate: number | null };
  // Estimated provider spend from rows that carried a cost.
  // Rows without a cost are counted in `uncosted`, never
  // assumed 0; `byStatus` says why (see AiCostStatus), with
  // legacy rows lacking a status counted as 'unknown'.
  costUsd: {
    total: number;
    costed: number;
    uncosted: number;
    byProvider: Record<string, number>;
    byRoute: Record<string, number>;
    byStatus: Record<string, number>;
  };
  tokens: { input: number; output: number; rowsWithTokens: number };
  // Failure monitoring in one place: overall, per provider
  // (only rows that named a provider — scan/diy rows do not, so
  // a provider outage there still shows as route failures, not
  // invented provider attribution), and disposal-assessment
  // errors (route 'disposal'), which are local-logic bugs.
  failures: {
    total: number;
    rate: number | null;
    byProvider: Record<string, { total: number; failures: number; failureRate: number | null }>;
    disposalErrors: number;
  };
}

/** One failure definition for the summary (mirrors alert-rules). */
export function isAiMetricFailure(row: Pick<AiMetricRow, 'outcome' | 'unavailable'>): boolean {
  return row.outcome === 'error' || row.unavailable === true;
}

function emptyBucket(): AiMetricBucket {
  return { total: 0, failures: 0, failureRate: null, cacheHits: 0, cacheMisses: 0, cacheUnknown: 0, costUsdTotal: 0, costed: 0, uncosted: 0 };
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

export function summarizeAiMetrics(rows: AiMetricRow[]): AiMetricSummary {
  const byRoute: AiMetricSummary['byRoute'] = {};
  const byProvider: Record<string, number> = {};
  const providerSummary: Record<string, AiMetricBucket> = {};
  const latencies: number[] = [];
  let cacheHits = 0;
  let cacheMisses = 0;
  let cacheUnknown = 0;
  let costTotal = 0;
  let costed = 0;
  const costByProvider: Record<string, number> = {};
  const costByRoute: Record<string, number> = {};
  const costByStatus: Record<string, number> = {};
  let failureTotal = 0;
  let disposalErrors = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let rowsWithTokens = 0;
  for (const row of rows) {
    const route = byRoute[row.route] ?? { outcomes: {}, unavailable: 0, ...emptyBucket() };
    route.total += 1;
    route.outcomes[row.outcome] = (route.outcomes[row.outcome] || 0) + 1;
    if (row.unavailable) route.unavailable += 1;
    byRoute[row.route] = route;
    const providerKey = row.provider || 'unknown';
    if (row.provider) byProvider[row.provider] = (byProvider[row.provider] || 0) + 1;
    const providerBucket = providerSummary[providerKey] ?? emptyBucket();
    providerBucket.total += 1;
    providerSummary[providerKey] = providerBucket;
    if (isAiMetricFailure(row)) {
      failureTotal += 1;
      route.failures += 1;
      providerBucket.failures += 1;
      if (row.route === 'disposal') disposalErrors += 1;
    }
    if (typeof row.latency_ms === 'number' && Number.isFinite(row.latency_ms)) {
      latencies.push(row.latency_ms);
    }
    const isHit = row.cache_hit === true || row.outcome === 'cache_hit';
    const isMiss = !isHit && row.cache_hit === false;
    for (const bucket of [route, providerBucket]) {
      if (isHit) bucket.cacheHits += 1;
      else if (isMiss) bucket.cacheMisses += 1;
      else bucket.cacheUnknown += 1;
    }
    if (isHit) cacheHits += 1;
    else if (isMiss) cacheMisses += 1;
    else cacheUnknown += 1;
    const status = typeof row.cost_status === 'string' && row.cost_status ? row.cost_status : 'unknown';
    costByStatus[status] = (costByStatus[status] || 0) + 1;
    if (typeof row.cost_usd === 'number' && Number.isFinite(row.cost_usd) && row.cost_usd >= 0) {
      costed += 1;
      costTotal += row.cost_usd;
      costByProvider[providerKey] = round6((costByProvider[providerKey] || 0) + row.cost_usd);
      costByRoute[row.route] = round6((costByRoute[row.route] || 0) + row.cost_usd);
      for (const bucket of [route, providerBucket]) {
        bucket.costed += 1;
        bucket.costUsdTotal = round6(bucket.costUsdTotal + row.cost_usd);
      }
    } else {
      route.uncosted += 1;
      providerBucket.uncosted += 1;
    }
    const hasTokens =
      (typeof row.input_tokens === 'number' && Number.isFinite(row.input_tokens)) ||
      (typeof row.output_tokens === 'number' && Number.isFinite(row.output_tokens));
    if (hasTokens) {
      rowsWithTokens += 1;
      if (typeof row.input_tokens === 'number' && Number.isFinite(row.input_tokens)) inputTokens += row.input_tokens;
      if (typeof row.output_tokens === 'number' && Number.isFinite(row.output_tokens)) outputTokens += row.output_tokens;
    }
  }
  for (const bucket of [...Object.values(byRoute), ...Object.values(providerSummary)]) {
    bucket.failureRate = bucket.total
      ? Math.round((bucket.failures / bucket.total) * 1000) / 1000
      : null;
  }
  latencies.sort((a, b) => a - b);
  const knownCache = cacheHits + cacheMisses;
  return {
    total: rows.length,
    byRoute,
    byProvider,
    providerSummary,
    latencyMs: {
      n: latencies.length,
      avg: latencies.length
        ? Math.round(latencies.reduce((sum, v) => sum + v, 0) / latencies.length)
        : null,
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
    },
    cache: {
      hits: cacheHits,
      misses: cacheMisses,
      unknown: cacheUnknown,
      rate: rows.length ? Math.round((cacheHits / rows.length) * 1000) / 1000 : null,
      knownRate: knownCache ? Math.round((cacheHits / knownCache) * 1000) / 1000 : null,
    },
    costUsd: {
      total: round6(costTotal),
      costed,
      uncosted: rows.length - costed,
      byProvider: costByProvider,
      byRoute: costByRoute,
      byStatus: costByStatus,
    },
    tokens: { input: inputTokens, output: outputTokens, rowsWithTokens },
    failures: {
      total: failureTotal,
      rate: rows.length ? Math.round((failureTotal / rows.length) * 1000) / 1000 : null,
      byProvider: Object.fromEntries(
        Object.entries(providerSummary)
          .filter(([provider]) => provider !== 'unknown')
          .map(([provider, bucket]) => [provider, {
            total: bucket.total,
            failures: bucket.failures,
            failureRate: bucket.failureRate,
          }]),
      ),
      disposalErrors,
    },
  };
}

/**
 * Estimated USD cost of one provider call from token counts and a
 * caller-supplied price. Prices are NOT hard-coded here: provider
 * pricing changes, so the caller passes the current per-1k-token
 * rates it verified. Returns null when inputs are unusable, so a
 * missing price is never recorded as a free call.
 */
export function estimateProviderCostUsd(input: {
  inputTokens?: number | null;
  outputTokens?: number | null;
  inputUsdPer1k?: number | null;
  outputUsdPer1k?: number | null;
}): number | null {
  const parts: [number | null | undefined, number | null | undefined][] = [
    [input.inputTokens, input.inputUsdPer1k],
    [input.outputTokens, input.outputUsdPer1k],
  ];
  let total = 0;
  let any = false;
  for (const [tokens, rate] of parts) {
    if (tokens == null && rate == null) continue;
    if (
      typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens < 0 ||
      typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0
    ) return null;
    total += (tokens / 1000) * rate;
    any = true;
  }
  return any ? Math.round(total * 1e6) / 1e6 : null;
}
