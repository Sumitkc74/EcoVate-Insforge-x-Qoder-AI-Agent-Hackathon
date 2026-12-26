import { recordAiMetric, recordDeletionFailureAlert } from '../alerts';
/**
 * Server-side auth for API routes.
 *
 * The Supabase session lives client-side (cookie-based, via
 * @supabase/ssr), so a server route cannot just call getCurrentUser()
 * — which is why the routes used to trust a userId sent in the body.
 * That meant anyone could pass any user id (they are public via the
 * leaderboard) and read, write or delete another user's data.
 *
 * Now every user-scoped route validates the session instead: the
 * client sends its access token in the Authorization header (see
 * lib/client-auth.ts), and requireUser() checks it with
 * supabase.auth.getUser(token). The user id used after that comes
 * from the validated token, never from the request body.
 *
 * Supabase port of the live Insforge version: the query-builder
 * calls are unchanged (Supabase's PostgREST API matches the shape),
 * but session validation, the HMAC signing key, and the storage
 * list/remove calls are Supabase's. Guest (anonymous) sessions are
 * unchanged by design — the Supabase Auth system has no anonymous
 * sign-in, so the server still issues its own HMAC-signed guest
 * tokens and guest rows still live in public.users.
 */

import { NextRequest, NextResponse } from 'next/server';
import { serverDb, serverStorage, supabase, normalizeUser } from '../data/supabase';
import { storageKeyFromUrl } from '../data/storage';
import { isMissingObjectError, warnMissingMigration } from '../migration-status';
import { invalidateLeaderboardCache } from '../leaderboard-cache';

// Thrown when the server itself is misconfigured (the service key is
// missing). Distinct from an auth failure so routes can answer 503.
export class ServiceConfigError extends Error {}

export function assertServiceKey(): void {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new ServiceConfigError('SUPABASE_SERVICE_ROLE_KEY is not set');
  }
}

export interface AuthedUser {
  id: string;
  email: string | null;
  name: string | null;
  avatar: string | null;
  // Anonymous accounts (see below) get the tight caps instead of the
  // signed-in ones.
  isAnonymous: boolean;
}

// Display names for the leaderboard: trimmed, at most 40 chars,
// control characters stripped. Empty input becomes 'Guest'.
export function normalizeDisplayName(input: unknown): string {
  const raw = typeof input === 'string' ? input : '';
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 40);
  return cleaned || 'Guest';
}

// Anonymous sessions: Supabase Auth has no anonymous sign-in, so
// the server issues anonymous identities itself. The token is
// `anon_<userId>_<hex signature>` where the signature is
// HMAC-SHA256(service key, `anon:<userId>`). Only the server knows
// the key, so the token cannot be forged; the user id in it is the
// anonymous account's id in public.users. The token lives in the
// browser's localStorage, so clearing site data loses the identity —
// and with it the anonymous history. (A fresh identity also resets
// the daily cap; that is the honest limit of anonymous access without
// a per-IP store.)
const ANON_TOKEN_PREFIX = 'anon_';

async function getAnonKey(): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(process.env.SUPABASE_SERVICE_ROLE_KEY || ''),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

export async function createAnonToken(userId: string): Promise<string> {
  const key = await getAnonKey();
  const sig = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`anon:${userId}`),
  );
  const sigHex = [...new Uint8Array(sig)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${ANON_TOKEN_PREFIX}${userId}_${sigHex}`;
}

export async function validateAnonToken(token: string): Promise<AuthedUser | null> {
  assertServiceKey();
  const rest = token.slice(ANON_TOKEN_PREFIX.length);
  const sep = rest.lastIndexOf('_');
  if (sep <= 0) return null;
  const userId = rest.slice(0, sep);
  const sigHex = rest.slice(sep + 1);
  if (!/^[0-9a-f]{64}$/.test(sigHex)) return null;
  try {
    const sigBytes = new Uint8Array(
      sigHex.match(/.{2}/g)!.map((h) => parseInt(h, 16)),
    );
    const key = await getAnonKey();
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      sigBytes,
      new TextEncoder().encode(`anon:${userId}`),
    );
    if (!valid) return null;
  } catch {
    return null;
  }
  // The display name comes from the users row (set at creation,
  // changeable later via /api/profile). The row must exist: a token
  // whose account was deleted (sign-out, migration, expiry sweep)
  // is dead — without this check the HMAC would still verify and
  // the next scan would silently resurrect the account.
  const { data: profile } = await serverDb
    .from('users')
    .select('name')
    .eq('id', userId)
    .single();
  if (!profile) return null;
  const name = (profile as { name?: string | null }).name ?? 'Guest';
  return { id: userId, email: null, name, avatar: null, isAnonymous: true };
}

// Guest photo cookie: <img> tags cannot send an Authorization
// header, and the guest token lives in localStorage, so a guest's
// photo requests carry no token at all. The server therefore also
// issues the guest token as an HttpOnly cookie — set when the guest
// session is created (POST /api/anon-session) and refreshed by GET
// /api/anon-session — so /api/image can prove the photo belongs to
// the session asking for it. The cookie is not a second session: it
// carries the same HMAC-signed token, and it dies with the account
// (sign-out, migration, 7-day sweep) because validateAnonToken
// requires the users row to still exist.
export const ANON_COOKIE_NAME = 'ecovate_anon_token';

function anonCookieOptions(): {
  httpOnly: boolean;
  sameSite: 'lax';
  secure: boolean;
  path: string;
  maxAge: number;
} {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: GUEST_EXPIRY_DAYS * 24 * 60 * 60,
  };
}

export function setAnonCookie(response: NextResponse, token: string): void {
  response.cookies.set(ANON_COOKIE_NAME, token, anonCookieOptions());
}

export function clearAnonCookie(response: NextResponse): void {
  response.cookies.set(ANON_COOKIE_NAME, '', { ...anonCookieOptions(), maxAge: 0 });
}

// Validate the Bearer token from the request and return the user it
// belongs to, or null when the token is missing, invalid or expired.
// Two token kinds: Supabase access tokens (checked with
// supabase.auth.getUser) and anonymous tokens (checked locally
// above). (The service-key check is separate — routes that use the
// service client call assertServiceKey() first; routes that only
// validate a token, like /api/material-guess, do not need the
// service key.)
export async function requireUser(request: NextRequest): Promise<AuthedUser | null> {
  const header = request.headers.get('authorization');
  const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;
  if (!token) return null;
  if (token.startsWith(ANON_TOKEN_PREFIX)) return validateAnonToken(token);
  try {
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data?.user) return null;
    const user = normalizeUser(data.user);
    if (!user) return null;
    return {
      id: user.id,
      email: user.email || null,
      name: user.profile?.name ?? null,
      avatar: user.profile?.avatar_url ?? null,
      isAnonymous: false,
    };
  } catch {
    return null;
  }
}

// Shared daily pool for ALL guest accounts: 40 guest scans +
// verifications combined per day (about 20 guests at 2 each). Counted
// from the tables that already exist — guest accounts are the users
// rows whose email ends in @anon.ecovate.local. When the pool is
// used up, guest scans and verifications stop for the day; signed-in
// users are unaffected.
export const GUEST_DAILY_POOL = 40;
export const GUEST_POOL_MESSAGE =
  'Guest logins are exhausted for the day. Sign in with Google to continue.';

export async function guestPoolUsed(): Promise<number> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  try {
    const { data: users } = await serverDb.from('users').select('id, email');
    const guestIds = ((users || []) as { id: string; email: string | null }[])
      .filter((u) => typeof u.email === 'string' && u.email.endsWith('@anon.ecovate.local'))
      .map((u) => u.id);
    if (guestIds.length === 0) return 0;
    // Attempts first: a scan or verification counts against the pool
    // even after its rows are deleted (see countAttempts). Guesses
    // and DIY refreshes count too — they used to be outside the
    // pool, so minting a fresh guest bought 10 more of each with no
    // aggregate limit, and each one burns AI quota.
    const { data: attempts, error: attemptsError } = await serverDb
      .from('usage_attempts')
      .select('id, created_at')
      .in('user_id', guestIds)
      .in('kind', ['scan', 'verify', 'verify_feedback', 'material_guess', 'diy_refresh'])
      .order('created_at', { ascending: false })
      .limit(GUEST_DAILY_POOL + 1);
    if (!attemptsError) {
      return ((attempts || []) as { created_at: string }[]).filter(
        (r) => r.created_at >= since,
      ).length;
    }
    // A missing table (one-time SQL not run yet) falls back to
    // counting surviving rows, the old behavior. Any other counting
    // failure fails CLOSED: returning 0 would silently disable the
    // shared pool and let guests burn unlimited AI quota.
    if (!isMissingTableError(attemptsError)) {
      console.error('Guest pool count failed (fail-closed):', attemptsError);
      return GUEST_DAILY_POOL;
    }
    // Table missing (one-time SQL not run yet): fall back to
    // counting surviving rows, the old behavior.
    warnMissingMigration('usage_attempts', 'guest pool counts surviving rows until supabase-schema.sql runs');
    const [scansRes, actionsRes] = await Promise.all([
      serverDb
        .from('scans')
        .select('id, created_at')
        .in('user_id', guestIds)
        .order('created_at', { ascending: false })
        .limit(200),
      serverDb
        .from('user_actions')
        .select('id, created_at')
        .in('user_id', guestIds)
        .in('action_type', ['diy_completed', 'diy_pending', 'diy_failed', 'material_guess'])
        .order('created_at', { ascending: false })
        .limit(200),
    ]);
    const scans = ((scansRes.data || []) as { created_at: string }[]).filter(
      (r) => r.created_at >= since,
    ).length;
    const actions = ((actionsRes.data || []) as { created_at: string }[]).filter(
      (r) => r.created_at >= since,
    ).length;
    return scans + actions;
  } catch (err) {
    // A counting failure must not silently disable the pool.
    console.error('Guest pool count failed (fail-closed):', err);
    return GUEST_DAILY_POOL;
  }
}


// When guest access frees up: the pool is a rolling 24h window, so
// the oldest in-window guest attempt expiring is the reset moment.
// Null when it cannot be determined.
export async function guestPoolResetAt(): Promise<string | null> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  try {
    const { data: users } = await serverDb.from('users').select('id, email');
    const guestIds = ((users || []) as { id: string; email: string | null }[])
      .filter((u) => typeof u.email === 'string' && u.email.endsWith('@anon.ecovate.local'))
      .map((u) => u.id);
    if (guestIds.length === 0) return null;
    const { data, error } = await serverDb
      .from('usage_attempts')
      .select('created_at')
      .in('user_id', guestIds)
      .in('kind', ['scan', 'verify', 'verify_feedback', 'material_guess', 'diy_refresh'])
      .gte('created_at', since)
      .order('created_at', { ascending: true })
      .limit(GUEST_DAILY_POOL);
    if (error || !data || data.length < GUEST_DAILY_POOL) return null;
    const oldest = (data as { created_at: string }[])[0].created_at;
    return new Date(new Date(oldest).getTime() + 24 * 60 * 60 * 1000).toISOString();
  } catch {
    return null;
  }
}

export async function guestPoolMessage(): Promise<string> {
  // Metric only: no user data, photos, or codes in logs.
  recordAiMetric('guest_limit', 'hit', { provider: 'none', cacheHit: false, noProviderCall: true });
  const resetAt = await guestPoolResetAt();
  if (!resetAt) return GUEST_POOL_MESSAGE;
  return `Guest logins are exhausted for the day. Guest access resets at ${new Date(resetAt).toUTCString()}. Sign in with Google to continue now.`;
}

// Global daily AI budget across ALL accounts: per-account caps do
// not bound total spend when someone makes many accounts. Counted
// from usage_attempts (every AI route claims there); env
// GLOBAL_AI_DAILY_CAP overrides the default. Enforced inside
// claimAttemptWithId after the claim row lands, so concurrent
// requests cannot all slip past a pre-check.
export const GLOBAL_AI_DAILY_CAP = (() => {
  const raw = Number(process.env.GLOBAL_AI_DAILY_CAP);
  return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 600;
})();
export const GLOBAL_AI_MESSAGE =
  'EcoVate has reached its daily AI limit. Please try again tomorrow.';

async function globalAiUsed(): Promise<number | 'missing' | 'error'> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  try {
    const { data, error } = await serverDb
      .from('usage_attempts')
      .select('id, created_at')
      .order('created_at', { ascending: false })
      .limit(GLOBAL_AI_DAILY_CAP + 1);
    if (error) return isMissingTableError(error) ? 'missing' : 'error';
    return ((data || []) as { created_at: string }[]).filter(
      (r) => r.created_at >= since,
    ).length;
  } catch (err) {
    return isMissingTableError(err) ? 'missing' : 'error';
  }
}

// How much of a guest's own daily allowance they have used —
// scans and verifications are separate caps (2 each), so both are
// counted. The shared pool count is deliberately NOT returned: the
// dashboard shows only these personal numbers, and says the guest
// logins are exhausted when the pool is done.
export async function guestPersonalUsage(
  userId: string,
): Promise<{ scans: number; verifications: number; scanCap: number; verifyCap: number }> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  try {
    // Attempts first: deleting a scan no longer resets the "Used
    // today" display (see countAttempts).
    const [scanAttempts, verifyAttempts] = await Promise.all([
      countAttempts(userId, 'scan', 2),
      countAttempts(userId, 'verify', 2),
    ]);
    if (typeof scanAttempts === 'number' && typeof verifyAttempts === 'number') {
      return {
        scans: Math.min(scanAttempts, 2),
        verifications: Math.min(verifyAttempts, 2),
        scanCap: 2,
        verifyCap: 2,
      };
    }
    // Table missing: fall back to surviving rows, the old behavior.
    const [scansRes, actionsRes] = await Promise.all([
      serverDb
        .from('scans')
        .select('id, created_at')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(3),
      serverDb
        .from('user_actions')
        .select('id, created_at')
        .eq('user_id', userId)
        .in('action_type', ['diy_completed', 'diy_pending', 'diy_failed'])
        .order('created_at', { ascending: false })
        .limit(3),
    ]);
    const count = (rows: { created_at: string }[] | null) =>
      Math.min((rows || []).filter((r) => r.created_at >= since).length, 2);
    return {
      scans: count(scansRes.data as { created_at: string }[] | null),
      verifications: count(actionsRes.data as { created_at: string }[] | null),
      scanCap: 2,
      verifyCap: 2,
    };
  } catch {
    return { scans: 0, verifications: 0, scanCap: 2, verifyCap: 2 };
  }
}

// Verifications used today by a signed-in user, for display only:
// the verify route enforces the 30/day cap, this just shows it, so
// it counts exactly what the route counts (usage_attempts rows of
// kind 'verify', falling back to surviving diy_* rows when the table
// does not exist yet). On any other counting failure it reports the
// cap as used: the route refuses attempts when it cannot count, so
// the page must not promise one. Guests do not use this — the
// dashboard already returns their guestUsage numbers.
export async function signedInVerifyUsage(
  userId: string,
): Promise<{ used: number; cap: number }> {
  const cap = 30;
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const attempts = await countAttempts(userId, 'verify', cap);
  if (typeof attempts === 'number') return { used: Math.min(attempts, cap), cap };
  if (attempts === 'error') return { used: cap, cap };
  // Table missing: fall back to surviving rows, the old behavior.
  try {
    const { data } = await serverDb
      .from('user_actions')
      .select('id, created_at')
      .eq('user_id', userId)
      .in('action_type', ['diy_completed', 'diy_pending', 'diy_failed'])
      .order('created_at', { ascending: false })
      .limit(cap + 1);
    const used = Math.min(
      ((data || []) as { created_at: string }[]).filter((r) => r.created_at >= since).length,
      cap,
    );
    return { used, cap };
  } catch {
    return { used: cap, cap };
  }
}

// Scans used today by a signed-in user, for display only: the
// scan route enforces 30/day from usage_attempts, and the
// dashboard allowance must show that same server count — not
// scans saved today, which deletes/retries move. Same
// fallback/fail-closed shape as signedInVerifyUsage.
export async function signedInScanUsage(
  userId: string,
): Promise<{ used: number; cap: number }> {
  const cap = 30;
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const attempts = await countAttempts(userId, 'scan', cap);
  if (typeof attempts === 'number') return { used: Math.min(attempts, cap), cap };
  if (attempts === 'error') return { used: cap, cap };
  try {
    const { data } = await serverDb
      .from('scans')
      .select('id, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(cap + 1);
    const used = Math.min(
      ((data || []) as { created_at: string }[]).filter((r) => r.created_at >= since).length,
      cap,
    );
    return { used, cap };
  } catch {
    return { used: cap, cap };
  }
}

// DIY idea refreshes used today, for display only: the diy-ideas
// route enforces the cap (3 refreshes/day guests, 10/day signed-in; initial sets free), this
// just shows it, so it counts exactly what the route counts
// (usage_attempts rows of kind 'diy_refresh'). There is no legacy
// fallback — diy_refresh never wrote a row anywhere else — so a
// missing table means 0 used, and any other counting failure
// reports the cap as used: the route refuses attempts when it
// cannot count, so the page must not promise one.
export async function diyRefreshUsage(
  userId: string,
  isAnonymous: boolean,
): Promise<{ used: number; cap: number }> {
  const cap = isAnonymous ? 3 : 10;
  const attempts = await countAttempts(userId, 'diy_refresh', cap);
  if (typeof attempts === 'number') return { used: Math.min(attempts, cap), cap };
  if (attempts === 'error') return { used: cap, cap };
  return { used: 0, cap };
}

// Daily cap on AI-costly endpoints, counted from tables that already
// exist — no new infrastructure. Returns true when this user already
// has `cap` rows in the last 24 hours, i.e. the next one would be
// number cap+1. (It used to be `> cap`, which allowed one extra
// attempt — a guest at 2/2 could still scan a third time. The live
// deletion test caught it: the third scan went through.)
export async function overDailyCap(
  userId: string,
  table: 'scans' | 'user_actions',
  actionTypes: string[] | null,
  cap: number,
): Promise<boolean> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  try {
    const query = serverDb
      .from(table)
      .select('id, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(cap + 1);
    const { data } = actionTypes
      ? await query.in('action_type', actionTypes)
      : await query;
    const rows = (data || []) as { created_at: string }[];
    return rows.filter((r) => r.created_at >= since).length >= cap;
  } catch (err) {
    // Fail CLOSED: a counting failure used to return "not over the
    // cap", silently disabling every daily cap until someone
    // noticed. A transient DB error now blocks one AI-costly
    // attempt instead of opening unlimited ones.
    console.error('Daily cap count failed (fail-closed):', err);
    return true;
  }
}

// Attempt log: one row per AI-costly attempt, in a table user-facing
// delete never touches. The daily caps used to count surviving rows
// (scans rows, verification result rows), so deleting a scan or a
// project refunded the quota — scan, delete, scan again, unlimited.
// The caps now count attempts instead; the old tables are only the
// fallback until the one-time SQL creates usage_attempts.
//
// One-time SQL (Supabase SQL Editor — also in supabase-schema.sql):
//   CREATE TABLE IF NOT EXISTS public.usage_attempts (
//     id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
//     user_id UUID NOT NULL,
//     kind TEXT NOT NULL CHECK (kind IN ('scan', 'verify', 'verify_feedback', 'material_guess', 'diy_refresh')),
//     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
//   );
// ('verify_feedback' is the feedback-only verify check: its own
// cap, so it never spends a points-verification attempt. Widen
// an existing CHECK with docs/security-privacy.sql; until then
// claimAttemptWithId enforces that cap in memory per instance
// and warns — see claimFeedbackInMemory.)
//   CREATE INDEX IF NOT EXISTS usage_attempts_user_kind_created_idx
//     ON public.usage_attempts (user_id, kind, created_at DESC);
export type AttemptKind = 'scan' | 'verify' | 'verify_feedback' | 'material_guess' | 'diy_refresh';

// Whether a DB error means "the usage_attempts table does not
// exist yet" (the one-time SQL was never run) as opposed to a real
// failure. Only the missing-table case may fall back to counting
// surviving rows; every other counting failure fails closed, so a
// DB hiccup never silently disables the caps.
export function isMissingTableError(err: unknown): boolean {
  const text = `${(err as { code?: unknown })?.code || ''} ${(err as { message?: unknown })?.message || ''} ${String(err)}`;
  return /42P01|PGRST205|does not exist|relation .* not.*exist|Could not find the table/i.test(text);
}

// Attempts in the last 24h; 'missing' when the table does not exist
// yet, 'error' on any other counting failure. 'missing' means
// "unknown, fall back to the legacy surviving-rows count"; 'error'
// means "fail closed" — callers must not treat it as no usage.
async function countAttempts(
  userId: string,
  kind: AttemptKind,
  cap: number,
): Promise<number | 'missing' | 'error'> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  try {
    const { data, error } = await serverDb
      .from('usage_attempts')
      .select('id, created_at')
      .eq('user_id', userId)
      .eq('kind', kind)
      .order('created_at', { ascending: false })
      .limit(cap + 1);
    if (error) return isMissingTableError(error) ? 'missing' : 'error';
    return ((data || []) as { created_at: string }[]).filter(
      (r) => r.created_at >= since,
    ).length;
  } catch (err) {
    return isMissingTableError(err) ? 'missing' : 'error';
  }
}

// Like overDailyCap, but counts attempts from usage_attempts when
// the table exists, and falls back to counting surviving rows (the
// old behavior, hole included) only when the table does not exist
// yet. A counting failure fails CLOSED (over the cap): the old code
// returned "not over the cap" on any error, so one DB hiccup
// silently disabled every cap. Some kinds have no legacy rows to
// count (diy_refresh never wrote one) — pass null for those, and a
// missing table simply means "not over the cap" until the one-time
// SQL creates it.
export async function overAttemptCap(
  userId: string,
  kind: AttemptKind,
  legacyTable: 'scans' | 'user_actions' | null,
  legacyTypes: string[] | null,
  cap: number,
): Promise<boolean> {

  const attempts = await countAttempts(userId, kind, cap);
  if (typeof attempts === 'number') return attempts >= cap;
  if (attempts === 'error') {
    console.error('Attempt cap count failed (fail-closed):', kind, userId);
    return true;
  }
  if (legacyTable === null) return false;
  return overDailyCap(userId, legacyTable, legacyTypes, cap);
}

// Claim one attempt: insert the attempt row FIRST, then count.
// The old pattern was check-then-log, so two requests racing the
// cap check could both pass and both burn AI quota before either
// logged. Now the second one sees the first one's row and is turned
// away. Returns whether the caller should answer 429, plus the
// claimed row's id so a caller can refund exactly that row when the
// attempt produced nothing (see refundAttempt). The early
// overAttemptCap check stays in the routes as a cheap fast path;
// this is the enforcement. A rejected claim still leaves its row
// logged — the attempt was made. When the usage_attempts table does
// not exist yet, falls back to the legacy check (and nothing is
// logged, as before, so there is no id to refund).
// Feedback-only claims before the CHECK widening runs: the
// insert is rejected by the kind constraint, so the cap is
// enforced in memory per instance (daily + per-minute velocity)
// instead of failing closed (which would break feedback mode)
// or open (unlimited AI). Once docs/security-privacy.sql runs,
// claims land in usage_attempts and count toward the guest pool
// and global budget like every other AI attempt.
const feedbackClaims = new Map<string, number[]>();
function claimFeedbackInMemory(userId: string, cap: number): { overCap: boolean; reason?: 'cap' | 'velocity' } {
  const now = Date.now();
  const recent = (feedbackClaims.get(userId) || []).filter((t) => now - t < 24 * 60 * 60 * 1000);
  if (recent.filter((t) => now - t < 60 * 1000).length >= AI_VELOCITY_LIMIT) {
    feedbackClaims.set(userId, recent);
    return { overCap: true, reason: 'velocity' };
  }
  if (recent.length >= cap) {
    feedbackClaims.set(userId, recent);
    return { overCap: true, reason: 'cap' };
  }
  recent.push(now);
  feedbackClaims.set(userId, recent);
  return { overCap: false };
}

function isKindCheckError(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  return e?.code === '23514' || /usage_attempts.*kind.*check|check constraint/i.test(String(e?.message || ''));
}

export async function claimAttemptWithId(
  userId: string,
  kind: AttemptKind,
  legacyTable: 'scans' | 'user_actions' | null,
  legacyTypes: string[] | null,
  cap: number,
  isGuest = false,
  scanId: string | null = null,
  perScanCap: number | null = null,
): Promise<{ overCap: boolean; attemptId: string | null; reason?: 'cap' | 'pool' | 'global' | 'project' | 'retry' | 'velocity' }> {
  let attemptId: string | null = null;
  try {
    let { data, error } = await serverDb
      .from('usage_attempts')
      .insert([{ user_id: userId, kind, ...(scanId ? { scan_id: scanId } : {}) }])
      .select('id')
      .single();
    if (error && scanId && perScanCap === null && /scan_id/.test(error.message || '')) {
      // Column not added yet: claim without it (per-project cap
      // activates once the SQL in docs/concurrency-constraints.sql runs).
      ({ data, error } = await serverDb
        .from('usage_attempts')
        .insert([{ user_id: userId, kind }])
        .select('id')
        .single());
    }
    if (error) {
      if (kind === 'verify_feedback' && isKindCheckError(error)) {
        warnMissingMigration(
          'usage_attempts.kind=verify_feedback',
          'feedback cap enforced in memory per instance until docs/security-privacy.sql widens the CHECK',
        );
        const mem = claimFeedbackInMemory(userId, cap);
        return { overCap: mem.overCap, attemptId: null, reason: mem.reason };
      }
      if (isMissingTableError(error)) {
        warnMissingMigration('usage_attempts', 'attempt caps fall back to surviving rows until supabase-schema.sql runs');
        if (legacyTable === null) return { overCap: false, attemptId: null };
        return {
          overCap: await overDailyCap(userId, legacyTable, legacyTypes, cap),
          attemptId: null,
        };
      }
      console.error('Attempt claim failed (fail-closed):', error);
      return { overCap: true, attemptId: null };
    }
    attemptId = (data as { id?: string } | null)?.id ?? null;
  } catch (err) {
    console.error('Attempt claim failed (fail-closed):', err);
    return { overCap: true, attemptId: null };
  }
// Per-project cap, enforced post-claim: rank this row among the
  // scan's refreshes today; competing for the last slot, only the
  // earlier row proceeds and the later one refunds itself.
  if (scanId && perScanCap !== null && !attemptId) {
    return { overCap: true, attemptId: null, reason: 'retry' };
  }
  if (scanId && perScanCap !== null && attemptId) {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data: rows, error: rankError } = await serverDb
      .from('usage_attempts')
      .select('id, created_at')
      .eq('user_id', userId)
      .eq('kind', kind)
      .eq('scan_id', scanId)
      .gte('created_at', since)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true });
    const rank = !rankError && rows
      ? (rows as { id: string }[]).findIndex((r) => r.id === attemptId) + 1
      : 0;
    if (rank === 0) {
      // Fail closed: unverified rank must not skip the cap.
      // scan_id migration is a release prerequisite.
      await refundAttempt(attemptId, userId);
      return { overCap: true, attemptId: null, reason: 'retry' };
    }
    if (rank > perScanCap) {
      await refundAttempt(attemptId, userId);
      return { overCap: true, attemptId: null, reason: 'project' };
    }
  }
  const attempts = await countAttempts(userId, kind, cap);
  if (typeof attempts !== 'number') {
    // A count failure after a successful insert fails closed.
    console.error('Attempt claim count failed (fail-closed):', kind, userId);
    return { overCap: true, attemptId, reason: 'cap' };
  }
  if (attempts > cap) return { overCap: true, attemptId, reason: 'cap' };
  // Post-claim aggregate enforcement: the guest pool and the
  // global budget were check-then-act before, so concurrent
  // requests could all pass and overshoot. Now the claim row is
  // counted first; an over-limit claim refunds itself and is
  // rejected before any AI runs.
  if (isGuest && (await guestPoolUsed()) > GUEST_DAILY_POOL) {
    await refundAttempt(attemptId, userId);
    return { overCap: true, attemptId: null, reason: 'pool' };
  }
  const globalUsed = await globalAiUsed();
  if (globalUsed === 'error' || (typeof globalUsed === 'number' && globalUsed > GLOBAL_AI_DAILY_CAP)) {
    await refundAttempt(attemptId, userId);
    return { overCap: true, attemptId: null, reason: 'global' };
  }
  return { overCap: false, attemptId };
}

export async function claimAttempt(
  userId: string,
  kind: AttemptKind,
  legacyTable: 'scans' | 'user_actions' | null,
  legacyTypes: string[] | null,
  cap: number,
): Promise<boolean> {
  return (await claimAttemptWithId(userId, kind, legacyTable, legacyTypes, cap)).overCap;
}

// Refund one claimed attempt: delete exactly the row the claim
// inserted, matched by its id AND the user it belongs to — never
// "the latest row for this user", which could be someone else's
// concurrent attempt. Best effort and silent: a missing row (already
// gone) or a DB error only logs, so a refund failure never turns a
// failed scan into a second error for the user. Use only when the
// attempt produced nothing the user got (e.g. the AI failed and no
// scan data came back); a scan that returned results keeps its row.
// Deleting the row also refunds the shared guest pool, which counts
// usage_attempts rows.
export async function refundAttempt(
  attemptId: string | null | undefined,
  userId: string,
): Promise<void> {
  if (!attemptId) return;
  try {
    const { error } = await serverDb
      .from('usage_attempts')
      .delete()
      .eq('id', attemptId)
      .eq('user_id', userId);
    if (error) {
      if (!isMissingTableError(error)) {
        console.error('Attempt refund failed:', error);
      }
      return;
    }
  } catch (err) {
    console.error('Attempt refund failed:', err);
  }
}

// Per-account AI velocity limit: at most 6 claimed AI attempts in
// any rolling minute, across all kinds. Daily caps alone let one
// account burst its whole allowance at once and exhaust the
// provider's per-minute limit for everyone. Counts claimed rows,
// so refunded failures still count toward velocity. A missing
// table means no velocity data yet (daily legacy caps still run);
// a counting error fails closed.
export const AI_VELOCITY_LIMIT = 6;
export async function aiVelocityExceeded(userId: string): Promise<boolean> {
  const since = new Date(Date.now() - 60 * 1000).toISOString();
  try {
    const { data, error } = await serverDb
      .from('usage_attempts')
      .select('id, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(AI_VELOCITY_LIMIT + 1);
    if (error) return !isMissingTableError(error);
    return ((data || []) as { created_at: string }[]).filter(
      (r) => r.created_at >= since,
    ).length >= AI_VELOCITY_LIMIT;
  } catch (err) {
    return !isMissingTableError(err);
  }
}

export const AI_VELOCITY_MESSAGE =
  'Too many AI requests in a row. Wait a minute and try again.';

// Refund with a daily ceiling: failures refund the attempt so an
// AI outage does not eat the allowance, but unlimited refunds let
// a user retry forever during that outage, each retry burning
// provider quota. Once today's attempts exceed the cap by more
// than 3 (i.e. several refunds already happened), failures start
// counting again.
export async function refundAttemptCapped(
  attemptId: string | null | undefined,
  userId: string,
  kind: AttemptKind,
  cap: number,
): Promise<void> {
  if (!attemptId) return;
  const attempts = await countAttempts(userId, kind, cap + 10);
  if (typeof attempts === 'number' && attempts > cap + 3) return;
  await refundAttempt(attemptId, userId);
}

export function unauthorizedResponse(): NextResponse {
  // The body is user-facing across the app: every client that hits
  // a dead session shows data.error verbatim (challenge fetch,
  // verify submit, DIY load), so it carries plain language, not
  // the raw word. The status code is the technical signal; the
  // message tells the user what to do. The scan page overrides it
  // with its own wording by status, and the backup token routes
  // keep their own machine-facing message.
  return NextResponse.json({ error: 'Please log in again' }, { status: 401 });
}

// Supabase storage remove() takes an array of paths and reports
// failures in { error } instead of throwing. Best-effort callers
// ignore both.
async function removeStorageKey(key: string): Promise<void> {
  try {
    await serverStorage.from(STORAGE_BUCKET).remove([key]);
  } catch {
    // Best effort: the orphaned file is unreferenced either way.
  }
}

// Guest expiry. A guest account is gone the moment its owner logs
// out: the token lives only in that browser's localStorage, so a
// logged-out guest can never come back — the next visit makes a new
// guest. Guests who never log out but go quiet are swept after
// GUEST_EXPIRY_DAYS without activity (no scan, action or cap
// attempt). Google accounts never expire.
export const GUEST_EXPIRY_DAYS = 7;

const STORAGE_BUCKET = 'user-uploads';

// Delete one guest account and everything it owns. Only call with
// ids already proven to be guests (an anon token, or the sweep's
// @anon.ecovate.local filter) — this never checks the email itself.
export async function deleteGuestAccount(userId: string): Promise<void> {
  // Photos first, best effort: a missing file or a storage error
  // must not block the row deletes. The avatar lives in the users
  // row itself (not in scans/actions), so it is fetched here too —
  // without this the avatar file survived every account deletion.
  try {
    const [{ data: scans }, { data: actions }, { data: userRow }] = await Promise.all([
      serverDb.from('scans').select('image_url').eq('user_id', userId),
      serverDb.from('user_actions').select('image_url').eq('user_id', userId),
      serverDb.from('users').select('avatar').eq('id', userId).single(),
    ]);
    const urls = [
      ...((scans || []) as { image_url?: string | null }[]),
      ...((actions || []) as { image_url?: string | null }[]),
    ]
      .map((r) => r.image_url)
      .filter((u): u is string => typeof u === 'string' && !!u);
    const avatarUrl = (userRow as { avatar?: string | null } | null)?.avatar;
    if (typeof avatarUrl === 'string' && avatarUrl) urls.push(avatarUrl);
    for (const url of urls) {
      const key = storageKeyFromUrl(url);
      if (
        key &&
        (key.startsWith(`scans/${userId}/`) ||
          key.startsWith(`verifications/${userId}/`) ||
          key.startsWith(`avatars/${userId}/`))
      ) {
        await removeStorageKey(key);
      }
    }
  } catch {
    // Photos are best effort; the rows still go.
  }
  // Rows: scans and actions reference users.id, so the users row
  // goes last. A delete error is NOT swallowed: reporting
  // "account deleted" while rows survive is a privacy failure,
  // so any real error throws and the caller answers 500 instead
  // of success (the expiry sweep catches per account and retries
  // next run). The one tolerated error is a missing optional
  // table (usage_attempts / project_checklists / user_supplies
  // before their one-time SQL ran) — there is nothing in a table
  // that does not exist to delete.
  const rowDeletes: [string, PromiseLike<{ error: unknown }>][] = [
    ['usage_attempts', serverDb.from('usage_attempts').delete().eq('user_id', userId)],
    ['user_actions', serverDb.from('user_actions').delete().eq('user_id', userId)],
    ['scans', serverDb.from('scans').delete().eq('user_id', userId)],
    ['project_checklists', serverDb.from('project_checklists').delete().eq('user_id', userId)],
    ['user_supplies', serverDb.from('user_supplies').delete().eq('user_id', userId)],
    ['users', serverDb.from('users').delete().eq('id', userId)],
  ];
  for (const [table, deletion] of rowDeletes) {
    const { error } = await deletion;
    if (error && !isMissingObjectError(error)) {
      console.error(`Account delete failed on ${table} (fail-closed):`, error);
      recordDeletionFailureAlert('account');
      throw error;
    }
  }
  // The account (and its points) is gone: drop the cached
  // board here so every caller is covered — account/guest
  // delete routes and the guest-expiry sweep alike. The
  // routes also invalidate with their own label; a second
  // generation bump is harmless.
  invalidateLeaderboardCache('account deleted (rows removed)');
}

// Sweep guests inactive for GUEST_EXPIRY_DAYS or more. Last
// activity is the newest of the account's creation, scans, actions
// and cap attempts. Runs on guest creation (see /api/anon-session),
// so no scheduler, cron secret or dashboard step is needed: a new
// guest arriving is what keeps the board clean. Never throws and
// never blocks the caller — a failed sweep just leaves the rows for
// the next one. Returns how many accounts were deleted.
export async function sweepExpiredGuests(): Promise<number> {
  const cutoffMs = Date.now() - GUEST_EXPIRY_DAYS * 24 * 60 * 60 * 1000;
  try {
    const { data: users, error } = await serverDb
      .from('users')
      .select('id, email, created_at');
    if (error || !users) return 0;
    // Only accounts created before the cutoff can be expired; a
    // newer account is alive by definition, however quiet.
    const candidates = (
      users as { id: string; email: string | null; created_at: string }[]
    ).filter(
      (u) =>
        typeof u.email === 'string' &&
        u.email.endsWith('@anon.ecovate.local') &&
        new Date(u.created_at).getTime() < cutoffMs,
    );
    if (candidates.length === 0) return 0;
    const ids = candidates.map((u) => u.id);
    // Any scan, action or attempt at/after the cutoff keeps the
    // account. Read the newest rows and filter in JS — newest first,
    // so the cutoff check is exact.
    const [scansRes, actionsRes, attemptsRes] = await Promise.all([
      serverDb
        .from('scans')
        .select('user_id, created_at')
        .in('user_id', ids)
        .order('created_at', { ascending: false })
        .limit(500),
      serverDb
        .from('user_actions')
        .select('user_id, created_at')
        .in('user_id', ids)
        .order('created_at', { ascending: false })
        .limit(500),
      serverDb
        .from('usage_attempts')
        .select('user_id, created_at')
        .in('user_id', ids)
        .order('created_at', { ascending: false })
        .limit(500),
    ]);
    const active = new Set<string>();
    for (const rows of [scansRes.data, actionsRes.data, attemptsRes.data]) {
      for (const r of (rows || []) as { user_id: string; created_at: string }[]) {
        if (new Date(r.created_at).getTime() >= cutoffMs) active.add(r.user_id);
      }
    }
    let deleted = 0;
    for (const c of candidates) {
      if (active.has(c.id)) continue;
      try {
        await deleteGuestAccount(c.id);
        deleted++;
      } catch (err) {
        console.error('Guest expiry delete failed:', c.id, err);
        recordDeletionFailureAlert('guest-expiry');
      }
    }
    return deleted;
  } catch (err) {
    console.error('Guest expiry sweep failed:', err);
    return 0;
  }
}

// List every stored key under one top-level prefix (scans/,
// verifications/ or avatars/). Supabase list() is one level deep,
// so list the prefix to find owner folders, then list each owner's
// folder for files. A file sitting directly under the prefix (the
// app never writes one) is returned as-is.
async function listStorageKeys(prefix: string): Promise<string[]> {
  const keys: string[] = [];
  const { data: owners, error } = await serverStorage
    .from(STORAGE_BUCKET)
    .list(prefix, { limit: 100 });
  if (error || !owners) return keys;
  for (const owner of owners) {
    const ownerName = owner.name;
    if (!ownerName) continue;
    if (owner.id !== null && ownerName.includes('.')) {
      keys.push(`${prefix}/${ownerName}`);
      continue;
    }
    const { data: files, error: filesError } = await serverStorage
      .from(STORAGE_BUCKET)
      .list(`${prefix}/${ownerName}`, { limit: 100 });
    if (filesError || !files) continue;
    for (const f of files) {
      if (f.name) keys.push(`${prefix}/${ownerName}/${f.name}`);
    }
  }
  return keys;
}

// Delete storage files whose owner no longer has a users row.
// Direct row deletes (dashboard, API) bypass deleteGuestAccount,
// so their files would otherwise sit orphaned forever. Runs on
// guest creation next to sweepExpiredGuests — no scheduler, no
// secret. Fail-closed: if the users list cannot be read, nothing
// is deleted. Bounded (100 files per run) so guest creation stays
// fast. Never throws, never blocks the new session.
export async function sweepOrphanedStorage(): Promise<number> {
  try {
    const { data: users, error: usersError } = await serverDb.from('users').select('id');
    if (usersError || !users) return 0;
    const liveIds = new Set((users as { id: string }[]).map((u) => u.id));
    // A file is only orphaned when nothing references it.
    // Migration moves a guest's rows to the Google account but
    // leaves the photos under the guest's folder, so a users-row
    // check alone would delete a live Google user's photos. Collect
    // every stored URL the rows still point at first; if any of
    // these reads fails, delete nothing.
    const [scansRes, actionsRes, avatarsRes] = await Promise.all([
      serverDb.from('scans').select('image_url'),
      serverDb.from('user_actions').select('image_url'),
      serverDb.from('users').select('avatar'),
    ]);
    if (scansRes.error || actionsRes.error || avatarsRes.error) return 0;
    const referenced = new Set<string>();
    for (const row of [...(scansRes.data || []), ...(actionsRes.data || [])] as {
      image_url?: string | null;
    }[]) {
      const key = storageKeyFromUrl(row.image_url ?? null);
      if (key) referenced.add(key);
    }
    for (const row of (avatarsRes.data || []) as { avatar?: string | null }[]) {
      const key = storageKeyFromUrl(row.avatar ?? null);
      if (key) referenced.add(key);
    }
    // Every file the app writes lives under one of these prefixes,
    // in a folder named after its owner's user id.
    const orphanKeyPattern = /^(scans|verifications|avatars)\/([^/]+)\//;
    let deleted = 0;
    for (const prefix of ['scans', 'verifications', 'avatars']) {
      const keys = await listStorageKeys(prefix);
      for (const key of keys) {
        if (deleted >= 100) return deleted;
        const match = orphanKeyPattern.exec(key);
        if (!match) continue;
        if (referenced.has(key)) continue;
        if (liveIds.has(match[2])) continue;
        await removeStorageKey(key);
        deleted++;
      }
    }
    return deleted;
  } catch (err) {
    console.error('Orphan storage sweep failed:', err);
    return 0;
  }
}

// Generic 500 body: never send raw database/SDK error text to the
// client — it leaks table, column and constraint names. The real
// error stays in the server log via console.error in handleRouteError.
export function serverErrorResponse(): NextResponse {
  return NextResponse.json(
    { success: false, error: 'Something went wrong. Please try again.' },
    { status: 500 },
  );
}

// Shared catch handler for API routes: logs the real error
// server-side, answers 503 for a misconfigured server, and a generic
// 500 for everything else.
export function handleRouteError(error: unknown, label: string): NextResponse {
  console.error(label, error);
  if (error instanceof ServiceConfigError) {
    return NextResponse.json(
      { success: false, error: 'Server is not configured correctly.' },
      { status: 503 },
    );
  }
  return serverErrorResponse();
}

// DIY refreshes for one scan/project today (per-project cap).
// Returns 0 when the scan_id column does not exist yet.
export async function diyRefreshPerScanUsed(userId: string, scanId: string): Promise<number> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  try {
    const { data, error } = await serverDb
      .from('usage_attempts')
      .select('id, created_at')
      .eq('user_id', userId)
      .eq('kind', 'diy_refresh')
      .eq('scan_id', scanId)
      .order('created_at', { ascending: false })
      .limit(6);
    if (error) return 0;
    return ((data || []) as { created_at: string }[]).filter((r) => r.created_at >= since).length;
  } catch {
    return 0;
  }
}
