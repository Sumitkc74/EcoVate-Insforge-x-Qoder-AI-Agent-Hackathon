/**
 * GET /api/metrics?hours=24 — owner-only ai_metric summary.
 *
 * Owner-token auth, metrics scope: X-Metrics-Token (or the
 * legacy X-Backup-Token header) must equal METRICS_TOKEN, or
 * BACKUP_TOKEN while METRICS_TOKEN is unset. No applicable
 * token set refuses everyone.
 * Aggregates only: counts by route/outcome/provider, latency
 * percentiles, verify outcome counts, and provider circuit
 * state, plus optional-migration status (which one-time SQL
 * objects exist yet — a missing one means a fallback is active,
 * never silently). No user ids, emails, photos, or codes.
 *
 * Source order: public.ai_metrics (every metric, once
 * docs/ops-persistence.sql has run); before that, alert_events
 * failure rows only, labelled as such so a failures-only total
 * is never mistaken for all traffic.
 */
import { NextRequest, NextResponse } from 'next/server';
import { ownerTokenMatches } from '@/lib/backup/backup-auth';
import { serverDb } from '@/lib/data/supabase';
import { summarizeAiMetrics, type AiMetricRow } from '@/lib/ai-metrics';
import { circuitSnapshot, refreshProviderCircuit } from '@/lib/vision/provider-circuit';
import { migrationStatus } from '@/lib/migration-status';

export const runtime = 'edge';

const MAX_ROWS = 20000;

export async function GET(request: NextRequest) {
  if (!ownerTokenMatches('metrics', request.headers.get('x-metrics-token') ?? request.headers.get('x-backup-token'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const hoursRaw = Number(request.nextUrl.searchParams.get('hours') || '24');
  const hours = Number.isFinite(hoursRaw) ? Math.min(720, Math.max(1, Math.floor(hoursRaw))) : 24;
  const since = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();

  let source: 'ai_metrics' | 'alert_events_failures_only' | 'unavailable' = 'unavailable';
  let rows: AiMetricRow[] = [];
  let truncated = false;
  try {
    // Cache/cost columns ride along once their migration has
    // run (see lib/ai-metrics.ts header); before that the
    // select errors and the base-column select below serves,
    // with cache/cost reported as unknown/uncosted.
    let data: AiMetricRow[] | null = null;
    let error: unknown = null;
    ({ data, error } = await serverDb
      .from('ai_metrics')
      .select('route, outcome, provider, latency_ms, unavailable, created_at, cache_hit, cost_usd, input_tokens, output_tokens, cost_status')
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(MAX_ROWS));
    if (error) {
      ({ data, error } = await serverDb
        .from('ai_metrics')
        .select('route, outcome, provider, latency_ms, unavailable, created_at')
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(MAX_ROWS));
    }
    if (!error && Array.isArray(data)) {
      source = 'ai_metrics';
      rows = data as AiMetricRow[];
      truncated = rows.length >= MAX_ROWS;
    }
  } catch { /* fall through to alert_events */ }

  if (source === 'unavailable') {
    try {
      const { data, error } = await serverDb
        .from('alert_events')
        .select('route, kind, created_at')
        .eq('kind', 'failure')
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(MAX_ROWS);
      if (!error && Array.isArray(data)) {
        source = 'alert_events_failures_only';
        rows = (data as { route: string; created_at: string }[]).map((r) => ({
          route: r.route,
          outcome: 'failure',
          created_at: r.created_at,
        }));
        truncated = rows.length >= MAX_ROWS;
      }
    } catch { /* source stays unavailable */ }
  }

  // Verify outcomes, when the columns exist. A missing column is
  // reported, not hidden: counts would otherwise read as zero.
  let verifyOutcomes: Record<string, number> | null = null;
  let verifyReasons: Record<string, number> | null = null;
  try {
    const { data, error } = await serverDb
      .from('user_actions')
      .select('verify_outcome, verify_reason')
      .gte('created_at', since)
      .not('verify_outcome', 'is', null)
      .limit(MAX_ROWS);
    if (!error && Array.isArray(data)) {
      verifyOutcomes = {};
      verifyReasons = {};
      for (const row of data as { verify_outcome: string; verify_reason: string | null }[]) {
        verifyOutcomes[row.verify_outcome] = (verifyOutcomes[row.verify_outcome] || 0) + 1;
        if (row.verify_reason) {
          verifyReasons[row.verify_reason] = (verifyReasons[row.verify_reason] || 0) + 1;
        }
      }
    }
  } catch { /* columns not added yet */ }

  const [migrations] = await Promise.all([
    migrationStatus(),
    refreshProviderCircuit('gemini'),
    refreshProviderCircuit('groq'),
  ]);
  const missingMigrations = migrations.filter((m) => m.status === 'missing').map((m) => m.id);

  return NextResponse.json(
    {
      generatedAt: new Date().toISOString(),
      windowHours: hours,
      since,
      source,
      truncated,
      ...(source === 'alert_events_failures_only'
        ? { note: 'ai_metrics table not present yet; failure rows only, no success/latency data. Run docs/ops-persistence.sql.' }
        : {}),
      metrics: summarizeAiMetrics(rows),
      verifyOutcomes,
      verifyReasons,
      ...(verifyOutcomes === null
        ? { verifyNote: 'verify_outcome column not present yet. Run docs/ops-persistence.sql.' }
        : {}),
      providerCircuit: circuitSnapshot(),
      migrations,
      ...(missingMigrations.length > 0
        ? { migrationWarning: `Optional migrations missing (${missingMigrations.join(', ')}); related fallbacks are active. See each entry's sql file.` }
        : {}),
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
