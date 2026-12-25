/**
 * In-memory sliding-window rate limiter (pure, unit-testable).
 *
 * Per server instance only — the same soft-brake shape as the
 * guest-creation throttle in /api/anon-session. It bounds abuse
 * from one source (and, with a shared key, total traffic through
 * one instance); it is not a hard wall across instances, and the
 * caller key (usually the forwarded client IP) is only as
 * trustworthy as the proxy that sets it. Durable per-account AI
 * caps live in usage_attempts (lib/auth/server-auth.ts); this is
 * for unauthenticated, non-AI endpoints with no account to count.
 */

export interface RateLimitResult {
  allowed: boolean;
  /** Seconds until the oldest in-window hit expires (0 when allowed). */
  retryAfterSeconds: number;
}

export class SlidingWindowRateLimiter {
  private hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    /** Bound memory: expired keys are pruned, then oldest-first. */
    private readonly maxKeys: number = 10_000,
  ) {}

  check(key: string, now: number = Date.now()): RateLimitResult {
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) || []).filter((t) => t > cutoff);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + this.windowMs - now) / 1000)),
      };
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > this.maxKeys) this.prune(now);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  private prune(now: number): void {
    const cutoff = now - this.windowMs;
    for (const [key, times] of this.hits) {
      if (times.every((t) => t <= cutoff)) this.hits.delete(key);
    }
    // Still over: drop oldest-inserted keys (Map keeps order).
    while (this.hits.size > this.maxKeys) {
      const oldest = this.hits.keys().next().value;
      if (oldest === undefined) break;
      this.hits.delete(oldest);
    }
  }
}

/** Client IP as the platform proxy reports it (same read as anon-session). */
export function clientIpFromHeaders(headers: Headers): string {
  return (
    headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    headers.get('x-real-ip')?.trim() ||
    'unknown'
  );
}
