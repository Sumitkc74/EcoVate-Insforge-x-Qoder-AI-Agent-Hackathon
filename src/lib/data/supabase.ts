/**
 * Supabase Client Configuration
 *
 * Replaces the Insforge client (src/lib/insforge.ts, deleted in the
 * Nov 10, 2026 migration). Supabase's API mirrors Insforge's closely:
 * auth.signInWithOAuth / signOut, db.from().select/insert/upsert, and
 * storage buckets all work the same way at the call sites.
 *
 * Two differences to know:
 * 1. Supabase's user object carries profile fields in `user_metadata`,
 *    not `user.profile`. The `auth` wrapper below normalizes the shape
 *    so the pages keep reading `user.profile.name` / `avatar_url`.
 * 2. Server-side auth needs cookies. API routes must use
 *    `getServerUser(request)` instead of `auth.getCurrentUser()` —
 *    the browser client stores its session in cookies (via
 *    @supabase/ssr), which the server client then reads.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createBrowserClient, createServerClient } from '@supabase/ssr';
import type { NextRequest } from 'next/server';

// Supabase backend configuration. No fallback URL: if these are missing
// the app should fail loudly at startup, not silently point at a dead
// backend the way the old Insforge fallback did.
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';

// Browser client (cookie-based session, so API routes can read it).
// It only touches cookies when an auth call actually runs.
//
// detectSessionInUrl is OFF on purpose: the /auth/callback page
// exchanges the ?code= itself. With auto-detection on (the default),
// the client exchanges the single-use code when the page loads, and
// the page's own exchange then fails with "PKCE code verifier not
// found in storage" — while the session it just saved sits unused.
// That double exchange is what broke the first Google sign-in after
// the Supabase move (Nov 25, 2026).
//
// Lazy via Proxy, like serverDb below: constructing the client also
// constructs the realtime client, which throws on Node 20 (no native
// WebSocket; supabase-js requires Node 22+ for that). This module is
// imported by server code and by unit tests that never use the
// browser client, so import alone must not construct it — that is
// what turned CI red on 9e36372 (npm test under Node 20). The client
// is created on first property access, which only browser auth/db
// call sites do.
let browserClient: SupabaseClient | null = null;
function getBrowserClient(): SupabaseClient {
  if (!browserClient) {
    browserClient = createBrowserClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { detectSessionInUrl: false },
    });
  }
  return browserClient;
}
export const supabase: SupabaseClient = new Proxy({} as SupabaseClient, {
  get(_target, prop) {
    const client = getBrowserClient();
    const value = Reflect.get(client, prop, client);
    return typeof value === 'function' ? value.bind(client) : value;
  },
});

// Normalized user shape, matching what the pages already expect.
export interface EcoUser {
  id: string;
  email: string;
  profile: {
    name: string | null;
    avatar_url: string | null;
  };
}

export function normalizeUser(user: {
  id: string;
  email?: string;
  user_metadata?: Record<string, unknown>;
} | null): EcoUser | null {
  if (!user) return null;
  const meta = user.user_metadata ?? {};
  return {
    id: user.id,
    email: user.email ?? '',
    profile: {
      name: (meta['name'] as string | undefined) ?? null,
      avatar_url: (meta['avatar_url'] as string | undefined) ?? null,
    },
  };
}

// Auth helpers with the same call shapes the app already uses.
export const auth = {
  // Supabase nests redirectTo under `options`; the app passes it
  // top-level (the old Insforge shape), so translate it here.
  signInWithOAuth: (options: {
    provider: 'google';
    redirectTo?: string;
  }) =>
    supabase.auth.signInWithOAuth({
      provider: options.provider,
      options: options.redirectTo
        ? { redirectTo: options.redirectTo }
        : undefined,
    }),

  signOut: () => supabase.auth.signOut(),

  exchangeCodeForSession: (code: string) =>
    supabase.auth.exchangeCodeForSession(code),

  // Current session (reads the cookie/local session, no network
  // when there is none) — the client uses this to get the access
  // token for API calls.
  getSession: () => supabase.auth.getSession(),

  // Refresh the session after a 401; the fresh access token is
  // data.session?.access_token.
  refreshSession: () => supabase.auth.refreshSession(),

  // Validate an access token with the auth server. Used by
  // server-side requireUser() for Google tokens; pass the Bearer
  // token, not the current session.
  getUser: (jwt?: string) => supabase.auth.getUser(jwt),

  // Same { data: { user }, error } shape as the old Insforge call,
  // with the user normalized to EcoUser.
  getCurrentUser: async () => {
    const { data, error } = await supabase.auth.getUser();
    return { data: { user: normalizeUser(data?.user ?? null) }, error };
  },
};

// Database: the Supabase client itself is the query builder
// (db.from('scans').select() ...), same as before.
export const db: SupabaseClient = supabase;
// Lazy for the same reason as the browser client above: reading
// .storage here would construct it at import time.
export const storage: SupabaseClient['storage'] = new Proxy(
  {} as SupabaseClient['storage'],
  {
    get(_target, prop) {
      const browserStorage = getBrowserClient().storage;
      const value = Reflect.get(browserStorage, prop, browserStorage);
      return typeof value === 'function' ? value.bind(browserStorage) : value;
    },
  },
);

// Server-side database client with the service-role key (bypasses RLS).
// Only use in API routes, never expose to the client. The key must NOT
// have a NEXT_PUBLIC_ prefix, so it never ships to the browser.
//
// Lazy via Proxy: this module is also imported by client pages (for
// the browser client above), and constructing a second GoTrueClient
// in the browser logs "Multiple GoTrueClient instances detected".
// The service client is created on first property access, which only
// API routes do, so it never exists in the browser.
let serverClient: SupabaseClient | null = null;
function getServerClient(): SupabaseClient {
  if (!serverClient) {
    serverClient = createClient(
      SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY || SUPABASE_ANON_KEY,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
  }
  return serverClient;
}
export const serverDb: SupabaseClient = new Proxy({} as SupabaseClient, {
  get(_target, prop) {
    const client = getServerClient();
    const value = Reflect.get(client, prop, client);
    return typeof value === 'function' ? value.bind(client) : value;
  },
});

// Server-side storage client (uploads happen from API routes only).
// Lazy for the same reason as serverDb: reading .storage here would
// construct the service client at import time, including in the
// browser bundle.
export const serverStorage: SupabaseClient['storage'] = new Proxy(
  {} as SupabaseClient['storage'],
  {
    get(_target, prop) {
      const storage = getServerClient().storage;
      const value = Reflect.get(storage, prop, storage);
      return typeof value === 'function' ? value.bind(storage) : value;
    },
  },
);

// Server-side current user, read from the request's cookies.
// Use this in API routes instead of auth.getCurrentUser().
export async function getServerUser(request: NextRequest) {
  const serverClient = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      // Route handlers cannot set response cookies; the middleware
      // refreshes the session cookie on each request instead.
      setAll: () => {},
    },
  });
  const { data, error } = await serverClient.auth.getUser();
  return { user: normalizeUser(data?.user ?? null), error };
}

// Type definitions for database tables (unchanged from Insforge).
export interface User {
  id: string;
  email: string;
  name: string | null;
  avatar: string | null;
  sustainability_score: number;
  created_at: string;
}

export interface Scan {
  id: string;
  user_id: string;
  product_name: string;
  materials: string[];
  carbon_footprint: number | null;
  recyclability_score: number | null;
  image_url: string | null;
  created_at: string;
}

export interface UserAction {
  id: string;
  user_id: string;
  scan_id: string | null;
  action_type: 'scanned' | 'diy_selected' | 'diy_completed' | 'diy_pending' | 'diy_failed';
  impact_score: number;
  image_url: string | null;
  created_at: string;
  // Verification feedback (the AI's reason) and the project title,
  // saved by /api/verify. Null on older rows, which predate the columns.
  feedback?: string | null;
  project_title?: string | null;
  // Verdict numbers, saved best-effort by /api/verify.
  verify_match_confidence?: number | null;
  verify_code_seen?: string | null;
  verify_code_ok?: boolean | null;
}

// DIY Idea type for agent responses
export interface DIYIdea {
  title: string;
  difficulty: 'easy' | 'medium' | 'hard';
  materials_needed: string[];
  steps: string[];
  estimated_co2_saved_kg: number;
  // Estimated minutes for one person to finish the project. Null
  // when the model did not report one (older stored ideas): the
  // results page shows "Time not listed" and a time filter does not
  // match it, rather than guessing a number.
  estimated_time_minutes: number | null;
  // Tools needed (besides the packaging itself), e.g. scissors,
  // glue gun. Empty when the model reported none.
  tools_needed: string[];
  // Photo tips for verifying the finished project: 2–3 short tips
  // naming what must be visible in the verification photo (the key
  // parts of this project, e.g. the wick and the water reservoir
  // for a self-watering planter). Empty when the model reported
  // none (older stored ideas): the verify page falls back to its
  // generic tips.
  photo_tips: string[];
  // User-reported problems with this idea (Missing supply /
  // Doesn't fit my packaging / Unclear step), stored with the idea
  // in scans.diy_ideas so the backup carries concrete examples.
  issue_reports?: {
    reason: 'missing_supply' | 'doesnt_fit_packaging' | 'unclear_step';
    details?: string;
    reported_at: string;
  }[];
  // A reported idea preserved across a refresh as a hidden
  // regression example. Never shown as a current idea.
  reported_example?: boolean;
  // A chosen idea preserved across a refresh as a hidden snapshot
  // so its project page still opens. Never shown as a current idea.
  chosen_snapshot?: boolean;
}

// Scan result type
export interface ScanResult {
  product_name: string;
  detected_materials: string[];
  label_text: string;
  packaging_type: string;
  // True when the material was never actually determined and
  // 'mixed plastic' was substituted as the default (or nothing was
  // found at all): the results page says so instead of presenting
  // the fallback as a confident reading. Scan-time only — it is not
  // stored on the scan row.
  material_unknown?: boolean;
  material_condition?: 'clean'|'contaminated'|'mixed_materials'|'unknown'|null;
  disposal?: import('../disposal').DisposalAssessment;
  disposal_input?: import('../disposal').CanonicalDisposalInput | null;
  // How the details were obtained: manual entry, AI vision, or
  // the on-device reading when vision failed. Shown as a tag.
  scan_source?: 'manual' | 'ai_vision' | 'on_device';
  // Null when the research step failed: there is no figure, and the
  // results page says so instead of showing a fabricated 0.
  carbon_footprint_kg: number | null;
  recyclability_score: number | null;
  // Assumed weight (kg) the footprint math used. Optional: scans
  // made before this field existed don't carry it, and the Impact
  // tab falls back to a generic estimate note.
  estimated_weight_kg?: number | null;
  // Material-aware weight range + plain-English basis, and the
  // user-given size band behind it (absent on older scans).
  weight_estimate?: import('../emission-factors').WeightEstimate | null;
  packaging_size_band?: import('../emission-factors').PackagingSizeBand;
  // User-corrected basis, when saved (null/absent = assumed).
  corrected_weight_kg?: number | null;
  corrected_material_breakdown?: { material: string; percentage: number }[] | null;
  material_breakdown: { material: string; percentage: number; carbon_intensity?: number }[];
  // Composition provenance (lib/primary-material.ts): absent on
  // scans made before it existed — the UI then labels the split
  // estimated unless a correction is present.
  material_breakdown_basis?: 'estimated' | 'user_corrected' | 'unknown';
  material_breakdown_estimated?: boolean;
  material_breakdown_note?: string;
  diy_ideas: DIYIdea[];
}
