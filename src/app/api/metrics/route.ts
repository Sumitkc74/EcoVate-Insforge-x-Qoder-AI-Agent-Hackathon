/**
 * GET /api/metrics?hours=24 — owner-only ai_metric summary.
 *
 * Same X-Backup-Token auth as /api/alerts/test and /api/backup
 * (backupTokenMatches; unset BACKUP_TOKEN refuses everyone).
 * Aggregates only: counts by route/outcome/provider, latency
 * percentiles, verify outcome counts, and provider circuit
 * state. No user ids, emails, photos, or codes.
 *
 * Source order: public.ai_metrics (every metric, once
 * docs/ops-persistence.sql has run); before that, alert_events
 * failure rows only, labelled as such so a failures-only total
 * is never mistaken for all traffic.
 */
import { NextRequest, NextResponse } from 'next/server';
import { backupTokenMatches } from '@/lib/backup/backup-auth';
import { serverDb } from '@/lib/data/supabase';
import { summarizeAiMetrics, type AiMetricRow } from '@/lib/ai-metrics';
import { circuitSnapshot, refreshProviderCircuit } from '@/lib/vision/provider-circuit';

export const runtime = 'edge';

const MAX_ROWS = 20000;

export async function GET(request: NextRequest) {
  if (!backupTokenMatches(request.headers.get('x-backup-token'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const hoursRaw = Number(request.nextUrl.searchParams.get('hours') || '24');
  const hours = Number.isFinite(hoursRaw) ? Math.min(720, Math.max(1, Math.floor(hoursRaw))) : 24;
  const since = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();

  let source: 'ai_metrics' | 'alert_events_failures_only' | 'unavailable' = 'unavailable';
  let rows: AiMetricRow[] = [];
  let truncated = false;
  try {
    const { data, error } = await serverDb
      .from('ai_metrics')
      .select('route, outcome, provider, latency_ms, unavailable, created_at')
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(MAX_ROWS);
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

  await Promise.all([refreshProviderCircuit('gemini'), refreshProviderCircuit('groq')]);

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
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
