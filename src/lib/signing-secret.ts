/**
 * Signing secret for server-minted tokens (guest sessions, image
 * URLs, verification challenge codes, rate-limit key hashing).
 *
 * ECOVATE_SIGNING_SECRET is the dedicated secret: set it in the
 * hosting environment (Production and Preview/staging, different
 * values) so rotating or leaking the Supabase service-role key
 * does not also forge guest tokens, image links and challenge
 * codes, and vice versa. Messages signed with it are already
 * domain-prefixed per use (`anon:`, `image:`, `verify-challenge:`).
 *
 * Compatibility: until ECOVATE_SIGNING_SECRET is set, signing
 * falls back to SUPABASE_SERVICE_ROLE_KEY — the pre-existing
 * behaviour — so deploying this code before the env var exists
 * breaks nothing. Once the dedicated secret is set, tokens minted
 * under the old key stop verifying: guest sessions re-mint on next
 * visit, image URLs are re-signed at read time (15-minute TTL),
 * and an outstanding challenge code is re-issued on retry. That
 * is the intended one-time cost of separating the secrets; set
 * the env var in the same deploy window and expect guests to get
 * a fresh session.
 */
export function signingSecret(): string {
  return process.env.ECOVATE_SIGNING_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
}

export function hasDedicatedSigningSecret(): boolean {
  return Boolean(process.env.ECOVATE_SIGNING_SECRET);
}
