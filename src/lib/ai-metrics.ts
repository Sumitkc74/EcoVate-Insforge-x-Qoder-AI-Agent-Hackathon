/**
 * ai_metric persistence + summary.
 *
 * recordAiMetric (alerts.ts) always logged one `ai_metric` JSON
 * line, but only failures reached the DB (alert_events), so
 * success rates and latency were unanswerable after the fact.
 * Every metric now also lands in public.ai_metrics when that
 * table exists (docs/ops-persistence.sql); until then the insert
 * fails once, is remembered for a while, and logging continues
 * exactly as before. Only route/outcome/provider/latency are
 * stored — never user ids, photos, codes, or free-form extras.
 *
 * summarizeAiMetrics is pure so the aggregation is testable
 * without a DB; /api/metrics feeds it rows (or alert_events
 * failure rows as a fallback source).
 */
import { after } from 'next/server';
// serverDb is imported lazily in the insert task so importing
// this module (tests, summary-only callers) never constructs a
// Supabase client.

export interface AiMetricRow {
  route: string;
  outcome: string;
  provider?: string | null;
  latency_ms?: number | null;
  unavailable?: boolean | null;
  created_at?: string | null;
  // Optional, log-line / caller supplied: a served-from-cache
  // result and the estimated provider cost of the call in USD.
  // Neither is a DB column yet (see docs/ops-monitoring.md), so
  // DB rows simply omit them and the summary reports what it saw.
  cache_hit?: boolean | null;
  cost_usd?: number | null;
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

export function aiMetricRow(
  route: string,
  outcome: string,
  extra: Record<string, unknown> = {},
): Required<Omit<AiMetricRow, 'created_at' | 'cache_hit' | 'cost_usd'>> {
  const latency = Number(extra.latencyMs);
  return {
    route: clean(route) || 'unknown',
    outcome: clean(outcome) || 'unknown',
    provider: clean(extra.provider) || clean(extra.source),
    latency_ms: Number.isFinite(latency) && latency >= 0 ? Math.round(latency) : null,
    unavailable: extra.unavailable === true,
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
      const { error } = await serverDb.from('ai_metrics').insert([row]);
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

export interface AiMetricSummary {
  total: number;
  byRoute: Record<string, { total: number; outcomes: Record<string, number>; unavailable: number }>;
  byProvider: Record<string, number>;
  latencyMs: { n: number; avg: number | null; p50: number | null; p95: number | null };
  // Cache: hits are rows flagged cache_hit or outcome 'cache_hit';
  // rate is hits / total (null when there are no rows).
  cache: { hits: number; rate: number | null };
  // Estimated provider spend from rows that carried a cost.
  // Rows without a cost are counted in `uncosted`, never assumed 0.
  costUsd: { total: number; costed: number; uncosted: number; byProvider: Record<string, number> };
}

export function summarizeAiMetrics(rows: AiMetricRow[]): AiMetricSummary {
  const byRoute: AiMetricSummary['byRoute'] = {};
  const byProvider: Record<string, number> = {};
  const latencies: number[] = [];
  let cacheHits = 0;
  let costTotal = 0;
  let costed = 0;
  const costByProvider: Record<string, number> = {};
  for (const row of rows) {
    const route = byRoute[row.route] ?? { total: 0, outcomes: {}, unavailable: 0 };
    route.total += 1;
    route.outcomes[row.outcome] = (route.outcomes[row.outcome] || 0) + 1;
    if (row.unavailable) route.unavailable += 1;
    byRoute[row.route] = route;
    if (row.provider) byProvider[row.provider] = (byProvider[row.provider] || 0) + 1;
    if (typeof row.latency_ms === 'number' && Number.isFinite(row.latency_ms)) {
      latencies.push(row.latency_ms);
    }
    if (row.cache_hit === true || row.outcome === 'cache_hit') cacheHits += 1;
    if (typeof row.cost_usd === 'number' && Number.isFinite(row.cost_usd) && row.cost_usd >= 0) {
      costed += 1;
      costTotal += row.cost_usd;
      const key = row.provider || 'unknown';
      costByProvider[key] = Math.round(((costByProvider[key] || 0) + row.cost_usd) * 1e6) / 1e6;
    }
  }
  latencies.sort((a, b) => a - b);
  return {
    total: rows.length,
    byRoute,
    byProvider,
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
      rate: rows.length ? Math.round((cacheHits / rows.length) * 1000) / 1000 : null,
    },
    costUsd: {
      total: Math.round(costTotal * 1e6) / 1e6,
      costed,
      uncosted: rows.length - costed,
      byProvider: costByProvider,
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
