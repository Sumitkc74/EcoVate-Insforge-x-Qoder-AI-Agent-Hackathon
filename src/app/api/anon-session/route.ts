/**
 * POST /api/anon-session
 *
 * Create an anonymous identity for someone who does not want to sign
 * in with Google. Returns a server-signed token (see
 * lib/server-auth.ts) that the client stores in localStorage and
 * sends as its Bearer token. Anonymous accounts get 2 scans and 2
 * verifications a day; their history lives in this browser only.
 *
 * The identity is a real row in public.users, so scans, actions and
 * the leaderboard all work exactly as for signed-in users — the only
 * difference is the cap and the display name, which the caller may
 * set here (and change later via /api/profile). A guest account does
 * not live forever: signing out deletes it at once, and guests
 * quiet for 7 days are swept here, when a new guest arrives.
 */

import { NextRequest, NextResponse } from 'next/server';
import { serverDb } from '@/lib/data/supabase';
import {
  assertServiceKey,
  createAnonToken,
  requireUser,
  unauthorizedResponse,
  setAnonCookie,
  normalizeDisplayName,
  guestPoolUsed,
  sweepExpiredGuests,
  GUEST_DAILY_POOL,
  guestPoolMessage,
  guestPoolResetAt,
  handleRouteError,
} from '@/lib/auth/server-auth';

// Per-IP guest creation limit: minting fresh guests resets
// per-guest caps, so creation itself is throttled (10/hour/IP).
// In-memory per server instance — a soft brake, not a hard wall;
// the shared guest pool remains the aggregate bound.
const guestCreations = new Map<string, number[]>();
function guestCreationAllowed(request: NextRequest): boolean {
  const ip =
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') ||
    'unknown';
  const now = Date.now();
  const recent = (guestCreations.get(ip) || []).filter((t) => now - t < 60 * 60 * 1000);
  if (recent.length >= 10) {
    guestCreations.set(ip, recent);
    return false;
  }
  recent.push(now);
  guestCreations.set(ip, recent);
  return true;
}

export async function POST(request: NextRequest) {
  try {
    assertServiceKey();
    if (!guestCreationAllowed(request)) {
      return NextResponse.json(
        { success: false, error: 'Too many guest accounts. Sign in with Google.' },
        { status: 429 },
      );
    }
    // Sweep guests dead for 7+ days before anything else: their
    // cap attempts no longer count toward the shared pool, and the
    // board stays clean without a scheduler. Never blocks the new
    // session — a failed sweep just leaves the rows for next time.
    await sweepExpiredGuests();
    // Orphaned storage files are NOT swept here: that cleanup
    // lives in the maintenance job (scripts/maintenance.mjs
    // --apply), which pages every table/listing and applies a
    // grace period. Guest creation must never delete photos.
    // No point creating a guest account that cannot scan: when the
    // shared daily pool is already used up, say so now instead of
    // letting the guest in and failing their first scan.
    if ((await guestPoolUsed()) >= GUEST_DAILY_POOL) {
      return NextResponse.json(
        { success: false, error: await guestPoolMessage(), resetAt: await guestPoolResetAt() },
        { status: 429 },
      );
    }
    const body = await request.json().catch(() => ({}));
    const name = normalizeDisplayName(body?.name);

    const userId = crypto.randomUUID();
    const { error } = await serverDb.from('users').insert([
      {
        id: userId,
        // Anonymous accounts have no email. The placeholder can never
        // collide with a real address and is unique per identity.
        email: `${userId}@anon.ecovate.local`,
        name,
        avatar: null,
        sustainability_score: 0,
      },
    ]);
    if (error) throw error;

    const token = await createAnonToken(userId);
    // The token goes to localStorage, and also out as an HttpOnly
    // cookie: <img> tags cannot send an Authorization header, so
    // /api/image reads this cookie to prove a guest's photos belong
    // to the session asking for them. The cookie carries the same
    // signed token — not a second session — and dies with the
    // account (see DELETE /api/guest and /api/migrate-guest).
    const response = NextResponse.json({ success: true, userId, token, name });
    setAnonCookie(response, token);
    return response;
  } catch (error) {
    return handleRouteError(error, 'Anonymous session API error:');
  }
}

// GET /api/anon-session — refresh the guest photo cookie for a
// guest created before the cookie existed (or whose cookie was
// cleared with site data), and slide the token expiry: a still-
// valid token (including a legacy no-expiry one) is exchanged for
// a freshly minted expiring token, returned in the body for the
// client to store and set as the HttpOnly cookie. Google users
// never need it — their photos are gated on the Supabase session
// cookies instead.
export async function GET(request: NextRequest) {
  try {
    assertServiceKey();
    const user = await requireUser(request);
    if (!user || !user.isAnonymous) return unauthorizedResponse();
    const token = await createAnonToken(user.id);
    const response = NextResponse.json({ success: true, token });
    setAnonCookie(response, token);
    return response;
  } catch (error) {
    return handleRouteError(error, 'Anonymous session refresh API error:');
  }
}

export const runtime = 'edge';
