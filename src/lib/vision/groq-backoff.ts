/**
 * Groq rate-limit circuit breaker.
 *
 * After an HTTP 429, Groq calls are skipped for a short window
 * instead of retrying into the limit (each doomed attempt still
 * counts against the per-minute allowance). State lives in the
 * shared provider circuit breaker (provider-circuit.ts):
 * in-memory for the synchronous reads below, persisted to
 * public.provider_circuit when that table exists so other
 * instances skip the dead attempt too, and purely in-memory
 * until then.
 */
import {
  closeCircuit,
  isCircuitOpen,
  isProviderCircuitOpen,
  openCircuit,
} from './provider-circuit';

export const GROQ_BACKOFF_MS = 60 * 1000;

export function isGroqBackedOff(): boolean {
  return isCircuitOpen('groq');
}

/** Awaitable form: consults the persisted circuit first. */
export function isGroqBackedOffAsync(): Promise<boolean> {
  return isProviderCircuitOpen('groq');
}

export function noteGroqRateLimit(): void {
  openCircuit('groq', GROQ_BACKOFF_MS, 'http_429');
}

export function clearGroqBackoff(): void {
  closeCircuit('groq');
}
