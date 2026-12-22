/**
 * Leaderboard row shaping.
 *
 * The board is computed in the database by leaderboard_top20()
 * (docs/leaderboard.sql) so a cache miss reads 20 rows, not every
 * user and action. Until that function exists in Supabase the route
 * falls back to paging through all rows and merging here — same
 * output either way, so deploying before running the SQL is safe.
 */

export interface LeaderboardUser {
  id: string;
  email: string | null;
  name: string;
  avatar: string;
  sustainability_score: number;
  created_at: string;
}

// A guest row is an @anon.ecovate.local email (never null — see
// POST /api/anon-session); an unnamed one stores null, '' or the
// 'Guest' placeholder normalizeDisplayName supplies. Google users
// always have a real email, so this never touches them.
const GUEST_EMAIL_SUFFIX = '@anon.ecovate.local';
export function isUnnamedGuest(user: Pick<LeaderboardUser, 'email' | 'name'>): boolean {
  const email = user.email || '';
  if (!email.endsWith(GUEST_EMAIL_SUFFIX)) return false;
  const name = (user.name || '').trim().toLowerCase();
  return name === '' || name === 'guest';
}

// Fallback merge: one entry per person. The same email can have
// more than one user row (an imported row plus the row created
// when signing in to a new backend), so rows merge by email,
// scores sum, and the newest row's id/name/avatar is kept — so
// the "You" highlight still matches the signed-in account.
export function rankLeaderboard(users: LeaderboardUser[]): LeaderboardUser[] {
  const merged = new Map<string, LeaderboardUser>();
  for (const user of users) {
    const key = user.email ? user.email.trim().toLowerCase() : `id:${user.id}`;
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, { ...user });
    } else {
      existing.sustainability_score += user.sustainability_score || 0;
      if (new Date(user.created_at).getTime() > new Date(existing.created_at).getTime()) {
        existing.id = user.id;
        existing.name = user.name;
        existing.avatar = user.avatar;
        existing.created_at = user.created_at;
      }
    }
  }
  // Rank by summed score, newest first on ties. Only scores
  // above 0 make the board; unnamed guests stay off it too.
  return [...merged.values()]
    .sort((a, b) =>
      (b.sustainability_score - a.sustainability_score) ||
      (new Date(b.created_at).getTime() - new Date(a.created_at).getTime()),
    )
    .filter((u) => (u.sustainability_score || 0) > 0)
    .filter((u) => !isUnnamedGuest(u))
    .slice(0, 20);
}

// Shape one leaderboard_top20() row. The function returns the
// same fields the fallback produces (email included only so the
// unnamed-guest rule can be re-checked here; the route strips it
// before responding). Returns null for a malformed row so the
// route can fall back instead of serving a broken board.
export function mapLeaderboardRpcRow(row: unknown): LeaderboardUser | null {
  if (!row || typeof row !== 'object') return null;
  const r = row as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id) return null;
  const score = Number(r.sustainability_score);
  if (!Number.isFinite(score)) return null;
  return {
    id: r.id,
    email: typeof r.email === 'string' ? r.email : null,
    name: typeof r.name === 'string' ? r.name : '',
    avatar: typeof r.avatar === 'string' ? r.avatar : '',
    sustainability_score: score,
    created_at: typeof r.created_at === 'string' ? r.created_at : '',
  };
}

// Use RPC rows only when the call succeeded and every row maps;
// anything else (function not created yet, error, bad shape)
// means the paginated fallback.
export function leaderboardFromRpc(
  data: unknown,
  error: unknown,
): LeaderboardUser[] | null {
  if (error || !Array.isArray(data)) return null;
  const rows: LeaderboardUser[] = [];
  for (const row of data) {
    const mapped = mapLeaderboardRpcRow(row);
    if (!mapped) return null;
    rows.push(mapped);
  }
  // Re-apply the board rules defensively; the SQL already does.
  return rows
    .filter((u) => u.sustainability_score > 0)
    .filter((u) => !isUnnamedGuest(u))
    .slice(0, 20);
}
