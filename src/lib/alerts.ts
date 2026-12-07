/**
 * AI failure metrics + optional webhook alerts.
 * Logs every metric; alerts only on sustained failures.
 * No user data, photos, or codes are included.
 */
const WINDOW_MS = 10 * 60 * 1000;
const ALERT_COOLDOWN_MS = 60 * 60 * 1000;
const failures = new Map<string, number[]>();
const lastAlert = new Map<string, number>();

export function recordAiMetric(
  route: string,
  outcome: string,
  extra: Record<string, unknown> = {},
): void {
  console.log('ai_metric', JSON.stringify({ route, outcome, ...extra }));
  const failed = outcome === 'error' || outcome === 'hit' || extra.unavailable === true;
  if (!failed) return;
  const now = Date.now();
  const recent = (failures.get(route) || []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  failures.set(route, recent);
  const threshold = route === 'guest_limit' ? 10 : 5;
  if (recent.length < threshold) return;
  if (now - (lastAlert.get(route) || 0) < ALERT_COOLDOWN_MS) return;
  const url = process.env.ALERT_WEBHOOK_URL;
  const email = process.env.ALERT_EMAIL;
  const resendKey = process.env.RESEND_API_KEY;
  if (!url && !(email && resendKey)) return;
  lastAlert.set(route, now);
  if (email && resendKey) {
    void fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${resendKey}` },
      body: JSON.stringify({
        from: 'EcoVate <onboarding@resend.dev>',
        to: [email],
        subject: `EcoVate alert: ${route} failures`,
        text: `${recent.length} ${route} failures in 10 minutes.`,
      }),
      signal: AbortSignal.timeout(5000),
    }).catch(() => undefined);
    return;
  }
  if (!url) return;
  void fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: `EcoVate alert: ${recent.length} ${route} failures in 10 minutes.`,
      content: `EcoVate alert: ${recent.length} ${route} failures in 10 minutes.`,
      route,
      count: recent.length,
    }),
    signal: AbortSignal.timeout(5000),
  }).catch(() => undefined);
}
