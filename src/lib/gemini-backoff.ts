/**
 * Gemini quota backoff.
 *
 * Gemini's free tier has been quota-out since Nov 14, but every
 * scan still tries Gemini first — vision, DIY ideas, detail
 * recheck, material guess, verification — and each dead attempt
 * costs seconds before the Groq fallback answers. After a quota
 * rejection (HTTP 429) this module keeps Gemini out of the
 * first-attempt slot for a while, so the next calls go straight
 * to Groq; a successful Gemini answer clears the backoff at once,
 * so a recovered quota is picked back up without waiting out
 * the window.
 *
 * State is module-level, per server instance: Vercel keeps a warm
 * instance's memory between requests, so one rejection covers the
 * next calls on that instance. A cold start forgets it and spends
 * one wasted attempt re-learning. That is the worst case — the
 * backoff is an optimisation, not a gate, and a missed skip only
 * costs the seconds the old code spent on every call.
 *
 * Only a 429 arms it. A 5xx, a timeout, or a bad reply means the
 * model may be back on the next call, so those never trigger it.
 */

export const GEMINI_BACKOFF_MS = 30 * 60 * 1000;

let quotaHitAt = 0;

export function isGeminiBackedOff(): boolean {
  return quotaHitAt !== 0 && Date.now() - quotaHitAt < GEMINI_BACKOFF_MS;
}

export function noteGeminiQuotaHit(): void {
  quotaHitAt = Date.now();
}

export function clearGeminiBackoff(): void {
  quotaHitAt = 0;
}
