/**
 * Operational alerts: AI/provider failures, latency, cost,
 * and missing migrations.
 *
 * Which events become signals and at what thresholds lives in
 * alert-rules.ts (pure, tested). This module owns counting —
 * aggregate in Supabase (alert_events) across instances, with
 * an in-memory fallback if the table is missing — the
 * once-per-cooldown claim, and delivery by email (Resend) or
 * webhook. No user data, photos, or codes are included in any
 * alert text; keys are route/provider/migration labels only.
 *
 * Cost alerting sums costed ai_metrics rows over a rolling
 * hour and only runs when the owner set ALERT_COST_USD_PER_HOUR
 * and the current row actually carries a cost. Uncosted rows
 * are never treated as free or as spend, so the sum is a
 * floor. Until token counts reach callers (see ai-metrics.ts)
 * provider rows are uncosted and this stays dormant.
 */
import { after } from 'next/server';
import { serverDb } from './data/supabase';
import { aiMetricRow, recordAiMetricRow } from './ai-metrics';
import {
  alertSignalsForMetric,
  alertThresholdsFromEnv,
  dbFailureAlertSignal,
  deletionFailureAlertSignal,
  migrationAlertSignal,
  providerCircuitAlertSignal,
  rateLimitFallbackAlertSignal,
  type AlertSignal,
} from './alert-rules';

const COST_WINDOW_MS = 60 * 60 * 1000;
const occurrences = new Map<string, number[]>();
const lastAlert = new Map<string, number>();
const costEvents: { at: number; usd: number }[] = [];
let lastRetention = 0;

export async function deliverTestAlert(): Promise<{ sent: boolean; emailConfigured: boolean; webhookConfigured: boolean; error?: string }> {
  const result = await deliver('test', 'EcoVate test alert: delivery works.', 0);
  return {
    sent: result.sent,
    emailConfigured: Boolean(process.env.ALERT_EMAIL && process.env.RESEND_API_KEY),
    webhookConfigured: Boolean(process.env.ALERT_WEBHOOK_URL),
    error: result.error,
  };
}

async function deliver(key: string, text: string, count: number): Promise<{ sent: boolean; error?: string }> {
  const email = process.env.ALERT_EMAIL;
  const resendKey = process.env.RESEND_API_KEY;
  const url = process.env.ALERT_WEBHOOK_URL;
  try {
    const response = email && resendKey
      ? await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${resendKey}` },
          body: JSON.stringify({
            from: 'EcoVate <onboarding@resend.dev>',
            to: [email],
            subject: key === 'test' ? 'EcoVate test alert' : `EcoVate alert: ${key}`,
            text,
          }),
          signal: AbortSignal.timeout(5000),
        })
      : url
        ? await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text, content: text, route: key, count }),
            signal: AbortSignal.timeout(5000),
          })
        : null;
    if (!response) return { sent: false, error: 'No alert channel configured' };
    if (!response.ok) {
      const error = `${response.status} ${(await response.text()).slice(0, 200)}`;
      console.error('Alert delivery failed:', key, error);
      return { sent: false, error };
    }
    return { sent: true };
  } catch (err) {
    console.error('Alert delivery failed:', key, err);
    return { sent: false, error: String(err).slice(0, 200) };
  }
}

async function aggregatedCount(key: string, windowMs: number): Promise<number | null> {
  try {
    const { error: insertError } = await serverDb
      .from('alert_events')
      .insert([{ route: key, kind: 'failure' }]);
    if (insertError) return null;
    // Retention: at most once a day per instance.
    if (Date.now() - lastRetention > 24 * 60 * 60 * 1000) {
      lastRetention = Date.now();
      await serverDb.from('alert_events').delete()
        .lt('created_at', new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString());
    }
    const since = new Date(Date.now() - windowMs).toISOString();
    const { count, error } = await serverDb
      .from('alert_events')
      .select('id', { count: 'exact', head: true })
      .eq('route', key)
      .eq('kind', 'failure')
      .gte('created_at', since);
    return error ? null : (count ?? 0);
  } catch {
    return null;
  }
}

async function recentlySent(key: string, cooldownMs: number): Promise<boolean> {
  try {
    const since = new Date(Date.now() - cooldownMs).toISOString();
    const { count, error } = await serverDb
      .from('alert_events')
      .select('id', { count: 'exact', head: true })
      .eq('route', key)
      .eq('kind', 'sent')
      .gte('created_at', since);
    if (!error) return (count ?? 0) > 0;
  } catch { /* fall through to memory */ }
  return Date.now() - (lastAlert.get(key) || 0) < cooldownMs;
}

/**
 * Deliver at most once per cooldown per key, across
 * instances: insert the claim row first; only the earliest
 * claim in the cooldown window delivers, others delete
 * theirs. Without the table, the in-memory lastAlert is the
 * (per-instance) guard. Bounded retry: 3 attempts.
 */
async function claimAndDeliver(
  key: string,
  text: string,
  count: number,
  cooldownMs: number,
): Promise<void> {
  const { data: claim } = await serverDb.from('alert_events')
    .insert([{ route: key, kind: 'pending' }]).select('id').single();
  const claimId = (claim as { id?: string } | null)?.id;
  if (claimId) {
    const since = new Date(Date.now() - cooldownMs).toISOString();
    const { data: sentRows } = await serverDb.from('alert_events')
      .select('id, created_at, kind').eq('route', key)
      .in('kind', ['sent', 'pending'])
      .gte('created_at', since)
      .order('created_at', { ascending: true }).order('id', { ascending: true });
    const rows = (sentRows as { id: string; created_at: string; kind: string }[] | null) || [];
    const blocked = rows.some((r) => r.id !== claimId && (
      r.kind === 'sent' ||
      (r.kind === 'pending' && Date.now() - Date.parse(r.created_at) < 5 * 60 * 1000 &&
        rows.findIndex((x) => x.id === r.id) < rows.findIndex((x) => x.id === claimId))
    ));
    if (blocked) {
      await serverDb.from('alert_events').delete().eq('id', claimId);
      return;
    }
  } else if (await recentlySent(key, cooldownMs)) {
    return;
  }
  let delivered = false;
  for (let attempt = 0; attempt < 3 && !delivered; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, attempt === 1 ? 2000 : 5000));
    delivered = (await deliver(key, text, count)).sent;
  }
  if (delivered) {
    lastAlert.set(key, Date.now());
    if (claimId) await serverDb.from('alert_events').update({ kind: 'sent' }).eq('id', claimId);
  } else if (claimId) {
    await serverDb.from('alert_events').delete().eq('id', claimId);
  }
}

async function recordSignal(signal: AlertSignal): Promise<void> {
  const now = Date.now();
  const recent = (occurrences.get(signal.key) || []).filter((t) => now - t < signal.windowMs);
  recent.push(now);
  occurrences.set(signal.key, recent);
  const count = (await aggregatedCount(signal.key, signal.windowMs)) ?? recent.length;
  if (count < signal.threshold) return;
  await claimAndDeliver(signal.key, signal.describe(count), count, signal.cooldownMs);
}

/**
 * Rolling-hour estimated spend vs the owner's budget. The DB
 * sum (costed ai_metrics rows) and this instance's in-memory
 * sum both include the current row approximately; the larger
 * is the floor used. A missing table/column leaves the
 * in-memory sum, never a silent zero.
 */
async function recordCost(costUsd: number, budgetUsdPerHour: number, cooldownMs: number): Promise<void> {
  const now = Date.now();
  costEvents.push({ at: now, usd: costUsd });
  while (costEvents.length > 0 && now - costEvents[0].at >= COST_WINDOW_MS) costEvents.shift();
  const memorySum = costEvents.reduce((sum, e) => sum + e.usd, 0);
  let dbSum = 0;
  try {
    const since = new Date(now - COST_WINDOW_MS).toISOString();
    const { data, error } = await serverDb
      .from('ai_metrics')
      .select('cost_usd')
      .gte('created_at', since)
      .not('cost_usd', 'is', null)
      .order('created_at', { ascending: false })
      .limit(5000);
    if (!error && Array.isArray(data)) {
      dbSum = (data as { cost_usd: number | string }[])
        .reduce((sum, row) => sum + (Number(row.cost_usd) || 0), 0);
    }
  } catch { /* in-memory sum stands */ }
  const hourlyUsd = Math.max(memorySum, dbSum);
  if (hourlyUsd < budgetUsdPerHour) return;
  await claimAndDeliver(
    'cost:hourly',
    `EcoVate alert: estimated AI provider cost $${hourlyUsd.toFixed(2)} in the last hour ` +
      `(budget $${budgetUsdPerHour.toFixed(2)}/hour; costed rows only, uncosted rows excluded).`,
    Math.round(hourlyUsd * 100),
    cooldownMs,
  );
}

function schedule(task: () => Promise<void>, label: string): void {
  // Alert delivery must never crash the request or process: a
  // throw anywhere in the task (DB client construction, claim
  // insert, delivery) is logged, not an unhandled rejection.
  // Under Node 20 the Supabase client construction itself throws
  // (realtime needs native WebSocket), which crashed CI's test
  // run as an unhandled rejection from this fallback path.
  const guarded = async () => {
    try {
      await task();
    } catch (err) {
      console.error('Alert task failed:', label, err);
    }
  };
  try {
    after(guarded);
  } catch (err) {
    console.error('Alert after() registration failed:', label, err);
    void guarded();
  }
}

/**
 * A missing optional-migration object was just warned about
 * (warnMissingMigration, already throttled hourly per
 * instance). Alert the owner at most once per object per
 * day; the fallback staying active is exactly the kind of
 * silent degrade the warning exists to surface.
 */
export function recordMigrationAlert(migrationId: string): void {
  const signal = migrationAlertSignal(migrationId, alertThresholdsFromEnv());
  schedule(() => recordSignal(signal), signal.key);
}

export function recordAiMetric(
  route: string,
  outcome: string,
  extra: Record<string, unknown> = {},
): void {
  // Log the normalized row (cache_hit/cost_usd/cost_status
  // included) rather than raw extra, so log lines and DB rows
  // carry the same explicit cost semantics. Extra keys that are
  // not metric fields (ideas count, scan source) stay out.
  const row = aiMetricRow(route, outcome, extra);
  console.log('ai_metric', JSON.stringify(row));
  // Persist every metric (not just failures) when ai_metrics
  // exists, so /api/metrics can report rates and latency.
  recordAiMetricRow(route, outcome, extra);
  const thresholds = alertThresholdsFromEnv();
  const signals = alertSignalsForMetric(route, outcome, extra, thresholds);
  const costUsd = typeof row.cost_usd === 'number' && row.cost_usd > 0 ? row.cost_usd : null;
  const budget = thresholds.costUsdPerHour;
  if (signals.length === 0 && !(costUsd !== null && budget !== null)) return;
  schedule(async () => {
    for (const signal of signals) await recordSignal(signal);
    if (costUsd !== null && budget !== null) {
      await recordCost(costUsd, budget, thresholds.cooldownMs);
    }
  }, route);
}

/**
 * Operational signals that are not AI metrics: provider circuit
 * opens (quota/rate-limit fallback), durable-rate-limit
 * fallback, DB failures that fail a request closed, and
 * deletion failures. Same counting/cooldown/delivery as every
 * other signal; labels only, never user data. Callers in
 * modules that must stay importable without Supabase env
 * (durable-rate-limit, provider-circuit) reach these through a
 * dynamic import, like warnMissingMigration does.
 */
function recordOperational(signal: AlertSignal): void {
  schedule(() => recordSignal(signal), signal.key);
}

export function recordProviderCircuitAlert(provider: string): void {
  recordOperational(providerCircuitAlertSignal(provider, alertThresholdsFromEnv()));
}

export function recordRateLimitFallbackAlert(scope: string): void {
  recordOperational(rateLimitFallbackAlertSignal(scope, alertThresholdsFromEnv()));
}

export function recordDbFailureAlert(where: string): void {
  recordOperational(dbFailureAlertSignal(where, alertThresholdsFromEnv()));
}

export function recordDeletionFailureAlert(where: string): void {
  recordOperational(deletionFailureAlertSignal(where, alertThresholdsFromEnv()));
}

/**
 * The disposal assessment threw. Recorded as an ai_metric
 * (route 'disposal', outcome 'error', no provider call) so it
 * lands in ai_metrics / the /api/metrics failure summary as
 * well as feeding the disposal_error alert signal — a pure
 * operational signal would alert but leave no countable row.
 * `where` is a code label only, never user data.
 */
export function recordDisposalErrorAlert(where: string): void {
  recordAiMetric('disposal', 'error', {
    where, disposalError: true, cacheHit: false, noProviderCall: true,
  });
}
