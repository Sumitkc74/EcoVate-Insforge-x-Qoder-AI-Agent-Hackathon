/**
 * Leaderboard row shaping.
 *
 * The board is computed in the database by leaderboard_top20()
 * (docs/leaderboard.sql) so a cache miss reads 20 rows, not every
 * user and action. Until that function exists in Supabase the route
 * falls back to paging through all rows and merging here — same
 * output either way, so deploying before running the SQL is safe.
 *
 * Every board (all-time, week, month) uses the same per-user+scan
 * double-count guard as dashboard analytics: only the first
 * diy_completed row per (user_id, scan_id) earns its points, so a
 * duplicate completion (retry, double submit, re-verify) never
 * inflates a score, while another user's first completion of the
 * same scan_id still counts (the award and its unique index are
 * per user+scan). Legitimate first completions count as before.
 */

export interface LeaderboardUser {
  id: string;
  email: string | null;
  name: string;
  avatar: string;
  sustainability_score: number;
  created_at: string;
  /** Hidden from the board at the user's request (users.leaderboard_opt_out). */
  leaderboard_opt_out?: boolean;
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


// Compare created_at at microsecond precision, matching Postgres
// timestamptz. Date.parse/getTime truncates to milliseconds, so
// .123001Z and .123999Z would look equal and fall through to the
// id tie-breaker, while SQL orders the newer .123999Z first.
// Parse the fractional seconds separately and compare as BigInt
// microseconds since the epoch. Invalid/empty timestamps sort
// oldest (equal among themselves, so id decides).
export function compareCreatedAt(a: string, b: string): number {
  const ma = createdAtMicros(a);
  const mb = createdAtMicros(b);
  if (ma === null && mb === null) return 0;
  if (ma === null) return -1;
  if (mb === null) return 1;
  return ma < mb ? -1 : ma > mb ? 1 : 0;
}

function createdAtMicros(value: string): bigint | null {
  if (!value) return null;
  const m = /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/.exec(value.trim());
  if (!m) {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : BigInt(ms) * BigInt(1000);
  }
  const offset = !m[3] || m[3] === 'Z' ? 'Z' : m[3].includes(':') ? m[3] : `${m[3].slice(0, 3)}:${m[3].slice(3)}`;
  const baseMs = Date.parse(`${m[1].replace(' ', 'T')}${offset}`);
  if (Number.isNaN(baseMs)) return null;
  const micros = BigInt((m[2] || '').padEnd(6, '0').slice(0, 6) || '0');
  return BigInt(baseMs) * BigInt(1000) + micros;
}

// One person key, matching the SQL person_key: a blank or
// whitespace-only email is no email (rows stay separate, keyed
// by id) — merging every blank-email row into one entry would
// pool strangers' scores. A real email merges case/space-
// insensitively.
/**
 * The one email normalization, matching SQL
 * NULLIF(LOWER(TRIM(email)), '') and the generated
 * users.email_normalized column (migration 0017): trim +
 * lowercase, blank = no email. Opt-out matching, person
 * merging and cache member emails all use this, so a stored
 * ' Foo@Example.com ' row is the same person everywhere.
 */
export function normalizeEmail(email: string | null | undefined): string {
  return (email || '').trim().toLowerCase();
}

function personKey(user: Pick<LeaderboardUser, 'id' | 'email'>): string {
  const email = normalizeEmail(user.email);
  return email ? email : `id:${user.id}`;
}

/**
 * Arguments for the leaderboard_opted_out(p_ids, p_emails) RPC
 * (migration 0017): ids as-is, emails normalized + deduped in
 * JS, and the database normalizes the stored side
 * (email_normalized), so case/space variants and emails with
 * LIKE wildcards (% _) match exactly — the old PostgREST
 * ilike or-filter could do neither safely.
 */
export function optedOutRpcArgs(
  ids: readonly string[],
  emails: readonly (string | null | undefined)[],
): { p_ids: string[]; p_emails: string[] } {
  return {
    p_ids: [...new Set(ids.filter(Boolean))],
    p_emails: [...new Set(emails.map(normalizeEmail).filter(Boolean))],
  };
}

/** Drop board rows whose id or normalized email opted out. */
export function filterOptedOut<T extends { id: string; email?: string | null }>(
  rows: readonly T[],
  optedOut: readonly { id: string; email?: string | null }[],
): T[] {
  const outIds = new Set(optedOut.map((u) => u.id));
  const outEmails = new Set(optedOut.map((u) => normalizeEmail(u.email)).filter(Boolean));
  return rows.filter(
    (u) => !outIds.has(u.id) && !outEmails.has(normalizeEmail(u.email)),
  );
}

// Null / non-finite scores contribute 0 (SQL SUM ignores NULLs);
// negative scores are real and subtract, exactly as in SQL and
// analytics. Only the merged total decides board eligibility.
function finiteScore(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

// Fallback merge: one entry per person. The same email can have
// more than one user row (an imported row plus the row created
// when signing in to a new backend), so rows merge by email,
// scores sum, and the newest row's id/name/avatar is kept — so
// the "You" highlight still matches the signed-in account.
export function rankLeaderboard(
  users: LeaderboardUser[],
  // Period boards: tie-break by latest scoring action instead
  // of account creation (identity pick still uses created_at).
  tieDateByUserId?: ReadonlyMap<string, string>,
): LeaderboardUser[] {
  const merged = new Map<string, LeaderboardUser>();
  const tieDates = new Map<string, string>();
  for (const user of users) {
    const key = personKey(user);
    const tieDate = tieDateByUserId?.get(user.id);
    if (tieDate && compareCreatedAt(tieDate, tieDates.get(key) ?? '') > 0) {
      tieDates.set(key, tieDate);
    }
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, { ...user, sustainability_score: finiteScore(user.sustainability_score) });
    } else {
      existing.sustainability_score += finiteScore(user.sustainability_score);
      // Opt-out is per person, not per row: if any merged row
      // opted out, the person stays off the board.
      existing.leaderboard_opt_out = Boolean(existing.leaderboard_opt_out || user.leaderboard_opt_out);
      const cmp = compareCreatedAt(user.created_at, existing.created_at);
      // Equal timestamps: smallest id wins, matching the SQL
      // DISTINCT ON ... created_at DESC, id ASC identity pick.
      if (cmp > 0 || (cmp === 0 && user.id < existing.id)) {
        existing.id = user.id;
        existing.name = user.name;
        existing.avatar = user.avatar;
        existing.created_at = user.created_at;
      }
    }
  }
  // Rank by summed score, newest first on ties, then id ASC as
  // the final deterministic tie-breaker — identical to the SQL
  // ORDER BY points DESC, newest_at DESC, id ASC, so exact ties
  // (including at rank 20) order the same on both paths. Only
  // scores above 0 make the board; unnamed guests stay off too.
  const tieOf = (u: LeaderboardUser) => tieDates.get(personKey(u)) ?? u.created_at;
  return [...merged.values()]
    .sort((a, b) =>
      (b.sustainability_score - a.sustainability_score) ||
      compareCreatedAt(tieOf(b), tieOf(a)) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )
    .filter((u) => (u.sustainability_score || 0) > 0)
    .filter((u) => !isUnnamedGuest(u))
    .filter((u) => !u.leaderboard_opt_out)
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
    // Older RPC versions do not return the column; the route
    // re-checks opt-outs against the users table either way.
    leaderboard_opt_out: r.leaderboard_opt_out === true,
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
    .filter((u) => !u.leaderboard_opt_out)
    .slice(0, 20);
}

// Why the RPC path was rejected, for server logs only (never in
// the response): lets Vercel logs prove whether the database
// path is active or silently falling back to full-table paging.
// No row data / emails — only the error code/message or shape.
export function leaderboardRpcFallbackReason(
  data: unknown,
  error: unknown,
): string | null {
  if (error) {
    const e = error as { code?: unknown; message?: unknown };
    const code = typeof e.code === 'string' && e.code ? ` code=${e.code}` : '';
    const message = typeof e.message === 'string' && e.message
      ? ` message=${e.message.slice(0, 200)}`
      : '';
    return `rpc_error${code}${message}`.trim();
  }
  if (!Array.isArray(data)) return 'rpc_non_array_response';
  for (let i = 0; i < data.length; i += 1) {
    if (!mapLeaderboardRpcRow(data[i])) return `rpc_malformed_row index=${i}`;
  }
  return null;
}

// --- All-time / weekly / monthly boards ---------------------------
// Boards sum impact_score from user_actions rows (period boards:
// only rows whose created_at falls in the rolling 7 / 30-day
// window), with the same per-user+scan double-count guard as
// analytics on EVERY board: a second diy_completed by the same
// user for one scan never adds points twice. The all-time board used to sum every
// row, so a duplicate completion inflated it while the period
// boards and the dashboard stayed correct.
// Identity merging / unnamed-guest / tie rules are unchanged
// (rankLeaderboard); for period boards the tie-break date is
// the user's latest scoring action in the window, for all-time
// it stays the newest merged account row's created_at.

export type LeaderboardPeriod = 'all' | 'week' | 'month';

export function parseLeaderboardPeriod(value: string | null | undefined): LeaderboardPeriod {
  return value === 'week' || value === 'month' ? value : 'all';
}

/** Window start (ISO) for a period board, or null for all-time. */
export function leaderboardPeriodStart(
  period: LeaderboardPeriod,
  now: number = Date.now(),
): string | null {
  if (period === 'all') return null;
  const days = period === 'week' ? 7 : 30;
  return new Date(now - days * 24 * 60 * 60 * 1000).toISOString();
}

export interface PeriodAction {
  id?: string;
  user_id: string;
  scan_id: string | null;
  action_type: string;
  impact_score: number | null;
  created_at: string;
}

/**
 * Guarded points per user + each user's latest counted action
 * date. `sinceIso` is the period window start, or null for the
 * all-time board. Actions before the window earn nothing,
 * except that an earlier completion of a scan still claims
 * that scan: a duplicate completion inside the window for a
 * scan completed before it earns nothing again. Callers
 * therefore pass completions from before the window too (the
 * route fetches every action row on the fallback path).
 *
 * Guard rules, identical to the SQL ranked CTEs (PARTITION BY
 * user_id, scan_id, action_type) and to countVerifiedImpactOnce
 * (analytics) for a single user: completions rank by created_at
 * (microsecond precision), then id ASC, and only the first
 * diy_completed per (user_id, scan_id) counts — even when that
 * first row scores 0 / null / negative (it still claims the scan
 * for that user; another user's first completion of the same
 * scan_id is a different partition and counts). The key is the
 * user row, like the SQL and the unique index, not the merged
 * email. Completions with no scan_id each
 * count (they cannot be matched to an item), non-completion
 * rows always count, null/non-finite impact_score is 0, and
 * negative scores subtract. A duplicate completion also does
 * not move latestAt, so it cannot win a period tie-break.
 */
export function leaderboardPointsByUser(
  actions: readonly PeriodAction[],
  sinceIso: string | null,
): Map<string, { points: number; latestAt: string }> {
  // Keyed by user + scan, matching the SQL partition
  // (user_id, scan_id, action_type): only diy_completed rows
  // enter the set, so action_type is implicit here.
  const countedScans = new Set<string>();
  const byUser = new Map<string, { points: number; latestAt: string }>();
  const sorted = [...actions].sort(
    (a, b) =>
      compareCreatedAt(a.created_at, b.created_at) ||
      ((a.id ?? '') < (b.id ?? '') ? -1 : (a.id ?? '') > (b.id ?? '') ? 1 : 0),
  );
  for (const action of sorted) {
    const isCompletion = action.action_type === 'diy_completed';
    if (isCompletion && action.scan_id) {
      const key = `${action.user_id}\u0000${action.scan_id}`;
      if (countedScans.has(key)) continue;
      countedScans.add(key);
    }
    if (sinceIso && compareCreatedAt(action.created_at, sinceIso) < 0) continue;
    const entry = byUser.get(action.user_id) ?? { points: 0, latestAt: action.created_at };
    entry.points += finiteScore(action.impact_score);
    if (compareCreatedAt(action.created_at, entry.latestAt) > 0) {
      entry.latestAt = action.created_at;
    }
    byUser.set(action.user_id, entry);
  }
  return byUser;
}

/** Period-board points (window start required). See above. */
export function periodPointsByUser(
  actions: readonly PeriodAction[],
  sinceIso: string,
): Map<string, { points: number; latestAt: string }> {
  return leaderboardPointsByUser(actions, sinceIso);
}

/** All-time points, same double-count guard. See above. */
export function allTimePointsByUser(
  actions: readonly PeriodAction[],
): Map<string, { points: number; latestAt: string }> {
  return leaderboardPointsByUser(actions, null);
}
