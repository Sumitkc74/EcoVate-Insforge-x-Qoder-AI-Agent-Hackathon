/**
 * Client-side auth for API calls.
 *
 * Two kinds of session:
 * - Google sign-in: Supabase stores the session in cookies (via
 *   @supabase/ssr), so getSession() reads the access token locally
 *   — no network call, and no 401 noise when there is no session.
 * - Anonymous (guest): the server issues a signed token at
 *   /api/anon-session, stored in localStorage. No Google account,
 *   2 scans and 2 verifications a day, history in this browser only.
 *
 * The token goes out as a Bearer header; the user id is never sent
 * in a body or query string anymore. When both exist, the Google
 * session wins (a guest who later signs in uses the Google account).
 */

import { auth } from '../data/supabase';

export interface AnonSession {
  userId: string;
  token: string;
  name: string;
}

const ANON_STORAGE_KEY = 'ecovate_anon_session';

export function readAnonSession(): AnonSession | null {
  try {
    const raw = localStorage.getItem(ANON_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AnonSession>;
    if (typeof parsed.userId !== 'string' || typeof parsed.token !== 'string') return null;
    return { userId: parsed.userId, token: parsed.token, name: typeof parsed.name === 'string' ? parsed.name : 'Guest' };
  } catch {
    return null;
  }
}

export function saveAnonSession(session: AnonSession): void {
  try {
    localStorage.setItem(ANON_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Private mode / storage full: the guest session just won't persist.
  }
}

export function clearAnonSession(): void {
  try {
    localStorage.removeItem(ANON_STORAGE_KEY);
  } catch {
    // Nothing to clear.
  }
}

// Start a fresh guest session in place — the recovery path when the
// stored guest token is dead (the account was deleted by sign-out
// or the 7-day expiry sweep, so every authed call 401s while the
// client still believes it is signed in). Mirrors the login page's
// guest sign-in: POST /api/anon-session, save the issued session.
// The caller keeps whatever it was doing — a selected photo stays
// selected, because the session lives outside the page state, and
// the next authed call picks the new token up without a reload.
export async function createGuestSession(name: string): Promise<AnonSession> {
  const response = await fetch('/api/anon-session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  const result = await readApiJson(response);
  if (!response.ok || !result.token) {
    throw new Error(result.error || 'Could not start a guest session');
  }
  const session: AnonSession = { userId: result.userId, token: result.token, name: result.name };
  saveAnonSession(session);
  return session;
}

// Keep the stored guest name in sync after a rename, so the header
// shows the new name on the next page load too.
export function updateAnonSessionName(name: string): void {
  const session = readAnonSession();
  if (session) saveAnonSession({ ...session, name });
}

export interface ClientIdentity {
  id: string;
  name: string | null;
  email: string | null;
  avatar: string | null;
  hasCustomAvatar: boolean;
  isAnonymous: boolean;
}

// Whoever is using the app right now: Google user, or guest.
// The display name comes from the users row when one is set there
// (GET /api/profile), so a name the user picked themselves — not
// their Google name — shows in the header everywhere. The profile
// call never breaks sign-in: any failure falls back to the session
// identity below.
// Once this page load has established there is no Google session,
// skip the session check and go straight to the guest session. A
// Google sign-in is a full redirect, so a fresh page load re-checks.
let googleSessionAbsent = false;

export async function getCurrentIdentity(): Promise<ClientIdentity | null> {
  let identity: ClientIdentity | null = null;
  if (!googleSessionAbsent) {
    try {
      const { data } = await auth.getCurrentUser();
      if (data?.user) {
        identity = {
          id: data.user.id,
          name: data.user.profile?.name || null,
          email: data.user.email,
          avatar: data.user.profile?.avatar_url || null,
          hasCustomAvatar: false,
          isAnonymous: false,
        };
      } else {
        googleSessionAbsent = true;
      }
    } catch {
      // No Google session — fall through to the guest session.
      googleSessionAbsent = true;
    }
  }
  if (!identity) {
    const anon = readAnonSession();
    if (anon) {
      identity = { id: anon.userId, name: anon.name, email: null, avatar: null, hasCustomAvatar: false, isAnonymous: true };
      // A guest created before the photo cookie existed has a token
      // in localStorage but no cookie, so their photos would 404.
      // Refresh it now, before the page fetches its data: the
      // response sets the cookie, and later <img> fetches carry it.
      await ensureAnonPhotoCookie();
    }
  }
  if (!identity) return null;
  try {
    const response = await authedFetch('/api/profile');
    const profile = await readApiJson(response);
    if (response.ok && profile?.success) {
      if (typeof profile.name === 'string' && profile.name) identity.name = profile.name;
      if (typeof profile.avatar === 'string' && profile.avatar) identity.avatar = profile.avatar;
      if (typeof profile.hasCustomAvatar === 'boolean') identity.hasCustomAvatar = profile.hasCustomAvatar;
    }
  } catch {
    // Keep the session identity.
  }
  return identity;
}

export async function getAccessToken(): Promise<string | null> {
  if (!googleSessionAbsent) {
    try {
      const { data } = await auth.getSession();
      const token = data?.session?.access_token;
      if (token) return token;
      googleSessionAbsent = true;
    } catch {
      // No Google session — fall through to the guest session.
      googleSessionAbsent = true;
    }
  }
  return readAnonSession()?.token ?? null;
}

// The guest photo cookie (/api/image gates photos on it): refresh
// it for a guest whose localStorage session predates the cookie.
// Best effort — a failure here never blocks the identity, and the
// next page load retries.
export async function ensureAnonPhotoCookie(): Promise<void> {
  try {
    const response = await authedFetch('/api/anon-session');
    // The refresh also slides the guest token expiry (and upgrades
    // a legacy no-expiry token): store the re-issued token.
    if (response.ok) {
      const data = await response.json().catch(() => null);
      const session = readAnonSession();
      if (session && typeof data?.token === 'string' && data.token) {
        saveAnonSession({ ...session, token: data.token });
      }
    }
  } catch {
    // Photos stay gated until the next page load retries.
  }
}

// Signs out of Google (when signed in) and clears the guest session.
export async function signOutAll(): Promise<void> {
  try {
    await auth.signOut();
  } catch {
    // Already signed out.
  }
  clearAnonSession();
}

async function authHeaders(): Promise<Record<string, string>> {
  const token = await getAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

// fetch() with the session token attached. On a 401 (expired token)
// refreshes the session once and retries.
export async function authedFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const headers = await authHeaders();
  let response = await fetch(input, {
    ...init,
    headers: { ...headers, ...(init?.headers || {}) },
  });
  if (response.status === 401) {
    const { data } = await auth.refreshSession();
    const fresh = data?.session?.access_token;
    if (fresh) {
      response = await fetch(input, {
        ...init,
        headers: { Authorization: `Bearer ${fresh}`, ...(init?.headers || {}) },
      });
    }
  }
  return response;
}

// Parse an API response body as JSON. Our routes always answer JSON,
// but the platform does not: when a function times out (60s limit)
// or the edge 502s, the body is a plain-text error page, not JSON.
// Parsing that with response.json() throws a confusing
// "Unexpected token ..." error that hides the real cause — a scan
// that timed out showed up as a JSON parse error instead of "the
// scan took too long". Read text first so a non-JSON body becomes
// a plain retry message instead.
//
// The return is deliberately `any`: every API body is untyped JSON
// and ~20 call sites read different shapes off it. Typing it would
// mean typing every route response, not this helper.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readApiJson(response: Response): Promise<any> {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(
      response.status === 504 || response.status === 502 || response.status === 503
        ? 'The request took too long — the AI services were slow. Please try again.'
        : 'The server did not return a usable response. Please try again.',
    );
  }
}
