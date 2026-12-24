/**
 * Gemini quota backoff.
 *
 * Gemini's free tier has been quota-out since Nov 14, but every
 * scan still tries Gemini first — vision, DIY ideas, detail
 * recheck, material guess, verification — and each dead attempt
 * costs seconds before the Groq fallback answers. After a quota
 * rejection (HTTP 429) Gemini stays out of the first-attempt
 * slot for a while, so the next calls go straight to Groq; a
 * successful Gemini answer clears the backoff at once, so a
 * recovered quota is picked back up without waiting out the
 * window.
 *
 * State lives in the shared provider circuit breaker
 * (provider-circuit.ts): in-memory for the synchronous reads
 * below, persisted to public.provider_circuit when that table
 * exists so other instances skip the dead attempt too, and
 * purely in-memory until then.
 *
 * Only a 429 arms it. A 5xx, a timeout, or a bad reply means the
 * model may be back on the next call, so those never trigger it.
 */
import {
  closeCircuit,
  isCircuitOpen,
  isProviderCircuitOpen,
  openCircuit,
} from './provider-circuit';

export const GEMINI_BACKOFF_MS = 30 * 60 * 1000;

export function isGeminiBackedOff(): boolean {
  return isCircuitOpen('gemini');
}

/** Awaitable form: consults the persisted circuit first. */
export function isGeminiBackedOffAsync(): Promise<boolean> {
  return isProviderCircuitOpen('gemini');
}

export function noteGeminiQuotaHit(): void {
  openCircuit('gemini', GEMINI_BACKOFF_MS, 'http_429');
}

export function clearGeminiBackoff(): void {
  closeCircuit('gemini');
}
