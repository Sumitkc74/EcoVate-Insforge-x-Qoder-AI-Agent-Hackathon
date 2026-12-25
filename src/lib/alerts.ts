/**
 * AI failure metrics + optional alerts.
 * Counts aggregate in Supabase (alert_events) across instances;
 * falls back to in-memory counting if the table is missing.
 * No user data, photos, or codes are included.
 */
import { after } from 'next/server';
import { serverDb } from './data/supabase';
import { aiMetricRow, recordAiMetricRow } from './ai-metrics';

const WINDOW_MS = 10 * 60 * 1000;
const ALERT_COOLDOWN_MS = 60 * 60 * 1000;
const failures = new Map<string, number[]>();
const lastAlert = new Map<string, number>();
let lastRetention = 0;

export async function deliverTestAlert(): Promise<{ sent: boolean; emailConfigured: boolean; webhookConfigured: boolean; error?: string }> {
  const result = await deliver('test', 0);
  return {
    sent: result.sent,
    emailConfigured: Boolean(process.env.ALERT_EMAIL && process.env.RESEND_API_KEY),
    webhookConfigured: Boolean(process.env.ALERT_WEBHOOK_URL),
    error: result.error,
  };
}

async function deliver(route: string, count: number): Promise<{ sent: boolean; error?: string }> {
  const label = { scan: 'scan', diy: 'DIY idea', verify: 'verification' }[route] || route;
  const text = route === 'test'
    ? 'EcoVate test alert: delivery works.'
    : route === 'guest_limit'
      ? `EcoVate alert: ${count} guest-limit hits in 10 minutes.`
      : `EcoVate alert: ${count} ${label} failures in 10 minutes.`;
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
            subject: route === 'test' ? 'EcoVate test alert' : route === 'guest_limit' ? 'EcoVate alert: guest limit' : `EcoVate alert: ${label} failures`,
            text,
          }),
          signal: AbortSignal.timeout(5000),
        })
      : url
        ? await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text, content: text, route, count }),
            signal: AbortSignal.timeout(5000),
          })
        : null;
    if (!response) return { sent: false, error: 'No alert channel configured' };
    if (!response.ok) {
      const error = `${response.status} ${(await response.text()).slice(0, 200)}`;
      console.error('Alert delivery failed:', route, error);
      return { sent: false, error };
    }
    return { sent: true };
  } catch (err) {
    console.error('Alert delivery failed:', route, err);
    return { sent: false, error: String(err).slice(0, 200) };
  }
}

async function aggregatedCount(route: string): Promise<number | null> {
  try {
    const { error: insertError } = await serverDb
      .from('alert_events')
      .insert([{ route, kind: 'failure' }]);
    if (insertError) return null;
    // Retention: at most once a day per instance.
    if (Date.now() - lastRetention > 24 * 60 * 60 * 1000) {
      lastRetention = Date.now();
      await serverDb.from('alert_events').delete()
        .lt('created_at', new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString());
    }
    const since = new Date(Date.now() - WINDOW_MS).toISOString();
    const { count, error } = await serverDb
      .from('alert_events')
      .select('id', { count: 'exact', head: true })
      .eq('route', route)
      .eq('kind', 'failure')
      .gte('created_at', since);
    return error ? null : (count ?? 0);
  } catch {
    return null;
  }
}

async function recentlySent(route: string): Promise<boolean> {
  try {
    const since = new Date(Date.now() - ALERT_COOLDOWN_MS).toISOString();
    const { count, error } = await serverDb
      .from('alert_events')
      .select('id', { count: 'exact', head: true })
      .eq('route', route)
      .eq('kind', 'sent')
      .gte('created_at', since);
    if (!error) return (count ?? 0) > 0;
  } catch { /* fall through to memory */ }
  return Date.now() - (lastAlert.get(route) || 0) < ALERT_COOLDOWN_MS;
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
  console.log('ai_metric', JSON.stringify(aiMetricRow(route, outcome, extra)));
  // Persist every metric (not just failures) when ai_metrics
  // exists, so /api/metrics can report rates and latency.
  recordAiMetricRow(route, outcome, extra);
  const failed = outcome === 'error' || outcome === 'hit' || extra.unavailable === true;
  if (!failed) return;
  const task = async () => {
    const now = Date.now();
    const recent = (failures.get(route) || []).filter((t) => now - t < WINDOW_MS);
    recent.push(now);
    failures.set(route, recent);
    const count = (await aggregatedCount(route)) ?? recent.length;
    const threshold = route === 'guest_limit' ? 10 : 5;
    if (count < threshold) return;
    // Claim before delivery: insert the sent row first; only the
    // earliest claim in the cooldown window delivers.
    const { data: claim } = await serverDb.from('alert_events')
      .insert([{ route, kind: 'pending' }]).select('id').single();
    const claimId = (claim as { id?: string } | null)?.id;
    if (claimId) {
      const since = new Date(Date.now() - ALERT_COOLDOWN_MS).toISOString();
      const { data: sentRows } = await serverDb.from('alert_events')
        .select('id, created_at, kind').eq('route', route)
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
    } else if (await recentlySent(route)) {
      return;
    }
    let delivered = false;
    for (let attempt = 0; attempt < 3 && !delivered; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, attempt === 1 ? 2000 : 5000));
      delivered = (await deliver(route, count)).sent;
    }
    if (delivered) {
      lastAlert.set(route, Date.now());
      if (claimId) await serverDb.from('alert_events').update({ kind: 'sent' }).eq('id', claimId);
    } else if (claimId) {
      await serverDb.from('alert_events').delete().eq('id', claimId);
    }
  };
  try {
    after(task);
  } catch (err) {
    console.error('Alert after() registration failed:', route, err);
    void task();
  }
}
