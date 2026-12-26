/**
 * In-memory leaderboard cache, shared by the board route and
 * the routes that change what the board may show.
 *
 * The board is public (names, avatars, scores), so a privacy
 * change — leaderboard opt-out, a rename, an avatar change,
 * account deletion — must not keep serving the old board from
 * cache until the TTL runs out. Those routes call
 * invalidateLeaderboardCache() after the change is stored, and
 * the next board read on this instance recomputes. Points
 * changes invalidate the same way (verify award, history
 * delete, guest migration, legacy adoption, guest-expiry
 * sweep via deleteGuestAccount), so a score change is not
 * TTL-stale on the instance that stored it. Zero-point rows
 * (scan/selected/guess) do not invalidate: they can only move
 * a period tie-break date, which stays TTL-fresh.
 *
 * Honest bounds: this cache is per server instance, and in
 * production each route is its own function, so the profile
 * route's invalidation may not reach the instance holding the
 * board. That is why the board route also revalidates a cache
 * hit against the users table (opt-out, deletion, name,
 * avatar of board members) before serving it — the guarantee
 * does not depend on shared memory. Invalidation here is the
 * fast path when the isolate is shared; across instances the
 * TTL still bounds score/new-member freshness (privacy does
 * not wait for it, thanks to the revalidation). Nothing here can purge a CDN
 * copy either, which is why GET /api/leaderboard no longer
 * sends s-maxage (a shared cache the app cannot invalidate).
 *
 * The generation counter closes the in-flight race: a board
 * read that started computing before a privacy change must
 * not repopulate the cache with the pre-change board when it
 * finishes. The route captures the generation before
 * computing and setCachedBoard refuses to store if an
 * invalidation happened meanwhile (the computed body is still
 * returned to that one caller, who asked before the change).
 */
import type { LeaderboardPeriod } from './leaderboard';

export const LEADERBOARD_CACHE_TTL_MS = 60_000;

export interface CachedBoardBody {
  success: true;
  period: LeaderboardPeriod;
  leaderboard: unknown[];
}

export interface CachedBoard {
  body: CachedBoardBody;
  /**
   * Board members' emails, kept only in this in-memory entry
   * (never in the served body) so a cache hit can be checked
   * against opt-outs recorded on a merged duplicate row.
   */
  memberEmails: string[];
}

const cachedBoards = new Map<LeaderboardPeriod, { at: number; board: CachedBoard }>();
let generation = 0;

export function leaderboardCacheGeneration(): number {
  return generation;
}

export function getCachedBoard(
  period: LeaderboardPeriod,
  now: number = Date.now(),
): CachedBoard | null {
  const cached = cachedBoards.get(period);
  if (!cached) return null;
  if (now - cached.at >= LEADERBOARD_CACHE_TTL_MS) {
    cachedBoards.delete(period);
    return null;
  }
  return cached.board;
}

/**
 * Store a computed board unless a privacy invalidation landed
 * while it was computing. Returns whether it was stored.
 */
export function setCachedBoard(
  period: LeaderboardPeriod,
  body: CachedBoardBody,
  computedAtGeneration: number,
  memberEmails: string[] = [],
  now: number = Date.now(),
): boolean {
  if (computedAtGeneration !== generation) return false;
  cachedBoards.set(period, { at: now, board: { body, memberEmails } });
  return true;
}

/**
 * Drop every period board after a privacy/profile change.
 * `reason` is for logs only (a fixed label, never user data).
 */
export function invalidateLeaderboardCache(reason: string): void {
  cachedBoards.clear();
  generation += 1;
  console.info(`[leaderboard] cache invalidated: ${reason}`);
}
