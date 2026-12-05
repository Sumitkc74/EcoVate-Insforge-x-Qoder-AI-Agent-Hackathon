/**
 * Groq rate-limit circuit breaker.
 *
 * After an HTTP 429, Groq calls are skipped for a short window
 * instead of retrying into the limit (each doomed attempt still
 * counts against the per-minute allowance). Module-level state,
 * per server instance, like the Gemini backoff: a cold start
 * forgets it and spends one attempt re-learning.
 */

export const GROQ_BACKOFF_MS = 60 * 1000;

let rateLimitedAt = 0;

export function isGroqBackedOff(): boolean {
  return rateLimitedAt !== 0 && Date.now() - rateLimitedAt < GROQ_BACKOFF_MS;
}

export function noteGroqRateLimit(): void {
  rateLimitedAt = Date.now();
}

export function clearGroqBackoff(): void {
  rateLimitedAt = 0;
}
