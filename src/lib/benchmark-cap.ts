/**
 * Daily cap for the owner-only benchmark route
 * (POST /api/benchmark/material).
 *
 * The route spends the deployment's AI quota, so even with the
 * backup token it is hard-capped: 40 calls per rolling 24h —
 * exactly one capped TrashNet run (20 fixtures x 2 providers).
 * The primary counter is ai_metrics claim rows (route
 * 'benchmark', outcome 'claim'), inserted BEFORE the AI call so
 * concurrent requests count each other; usage_attempts cannot be
 * reused because its user_id is NOT NULL and its kind check
 * constraint has no benchmark kind. When ai_metrics is missing
 * or unreachable the in-memory counter below still caps this
 * instance (per-instance only, like the other in-memory guards).
 */

export const BENCHMARK_DAILY_CAP = 40;
export const BENCHMARK_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Count after a claim row lands: over the cap means reject. */
export function benchmarkOverCap(claimsInWindow: number): boolean {
  return claimsInWindow > BENCHMARK_DAILY_CAP;
}

let memoryClaims: number[] = [];

/**
 * In-memory fallback claim: true when this call may proceed.
 * Prunes claims older than the window on every call.
 */
export function claimBenchmarkInMemory(now: number = Date.now()): boolean {
  memoryClaims = memoryClaims.filter((t) => now - t < BENCHMARK_WINDOW_MS);
  if (memoryClaims.length >= BENCHMARK_DAILY_CAP) return false;
  memoryClaims.push(now);
  return true;
}

/** Test hook: forget in-memory claims. */
export function resetBenchmarkMemory(): void {
  memoryClaims = [];
}
