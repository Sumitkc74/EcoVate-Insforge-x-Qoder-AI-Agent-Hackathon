/**
 * One-retry policy for flaky free-provider calls.
 *
 * Groq first attempts fail transiently often enough that the
 * manual retry usually succeeds. A single automatic retry inside
 * the same request turns that user-visible failure into a slower
 * success, as long as the shared deadline still has room for a
 * meaningful second attempt. The caller clamps the retry timeout
 * to the remaining budget.
 */
export function shouldRetryAfterFailure(
  _firstAttemptMs: number,
  remainingMs: number,
): boolean {
  return remainingMs > 12000;
}

export const RETRY_DELAY_MS = 1500;
