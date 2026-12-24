/**
 * GET/POST /api/dashboard
 * 
 * Returns user profile, stats, and activity history.
 */

import { NextRequest, NextResponse } from 'next/server';
import { serverDb } from '@/lib/data/supabase';
import { imageUrlsForDisplay } from '@/lib/data/storage';
import { fetchAllRows } from '@/lib/pagination';
import { analyticsFromRpc, analyticsFromRows, type UserAnalytics } from '@/lib/analytics';
import {
  assertServiceKey,
  requireUser,
  guestPoolUsed,
  guestPersonalUsage,
  signedInVerifyUsage,
  signedInScanUsage,
  diyRefreshUsage,
  GUEST_DAILY_POOL,
  unauthorizedResponse,
  handleRouteError,
} from '@/lib/auth/server-auth';

async function getDashboardData(userId: string) {
  // The four reads are independent, so they run together instead of
  // one after the other. Each fetcher swallows its own failure and
  // returns a default — one slow or failing table must not take the
  // whole dashboard down, as before.
  const defaultProfile = {
    id: userId,
    email: '',
    name: null as string | null,
    avatar: null as string | null,
    sustainability_score: 0,
    created_at: new Date().toISOString(),
  };

  const fetchProfile = async () => {
    try {
      const { data: profile, error: userError } = await serverDb
        .from('users')
        .select('*')
        .eq('id', userId)
        .single();
      if (!userError && profile) return profile;
    } catch (e) {
      console.error('Profile fetch error:', e);
    }
    return defaultProfile;
  };

  const fetchScans = async (): Promise<{ rows: unknown[]; count: number | null; error: string | null }> => {
    // Failed scans (scan_error set) are History records with a
    // Retry action, not completed scans: they must not inflate the
    // dashboard's scan count, the water/plastic estimates derived
    // from it, or the "continue" list (which would offer Add DIY
    // on a scan that has no results). The filter needs the
    // one-time SQL adding scan_error; until it is run, the
    // filtered query errors and the unfiltered query below runs
    // instead, so the dashboard behaves exactly as before.
    const query = (failed: boolean) => {
      let q = serverDb
        .from('scans')
        .select('*', { count: 'exact' })
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(10);
      if (failed) q = q.is('scan_error', null);
      return q;
    };
    try {
      const { data, error, count } = await query(true);
      if (!error) {
        return { rows: data || [], count: typeof count === 'number' ? count : null, error: null };
      }
      console.error('Scans fetch error (failed-scan filter):', error);
      const retry = await query(false);
      if (retry.error) {
        console.error('Scans fetch error:', retry.error);
        return { rows: [], count: null, error: retry.error.message };
      }
      return { rows: retry.data || [], count: typeof retry.count === 'number' ? retry.count : null, error: null };
    } catch (e) {
      console.error('Scans fetch exception:', e);
      return { rows: [], count: null, error: (e as Error).message };
    }
  };

  const fetchActions = async (): Promise<unknown[]> => {
    try {
      const { data, error } = await serverDb
        .from('user_actions')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(20);
      if (!error && data) return data;
    } catch (e) {
      console.error('Actions fetch error:', e);
    }
    return [];
  };

  // The score is derived, never stored: impact_score rows are
  // summed here like History and the leaderboard do (the PostgREST
  // aggregate select returned no sum, showing 0), paging through
  // every row — one unpaged select stops at the server row limit
  // and undercounts. Nothing here
  // reads users.sustainability_score: that column is a stale cache
  // (a scan once reset it to 0), and a number in it can exist with
  // no history behind it.
  // Analytics: prefer the user_analytics() RPC (docs/analytics.sql)
  // so a dashboard load reads one aggregated row; until that SQL
  // runs, fall back to paging every action + scan-material row
  // and aggregating in JS (lib/analytics.ts) — same totals,
  // including the per-scan double-count guard. Either way the
  // score is derived from actions, never the stale
  // users.sustainability_score cache.
  const fetchAnalytics = async (): Promise<UserAnalytics> => {
    try {
      const rpc = await serverDb.rpc('user_analytics', { p_user_id: userId });
      const fromRpc = analyticsFromRpc(rpc.data, rpc.error);
      if (fromRpc) return fromRpc;
      console.warn('[dashboard] user_analytics RPC fallback to row paging');
    } catch (e) {
      console.warn('[dashboard] user_analytics RPC fallback:', e);
    }
    try {
      type ActionRow = {
        id: string;
        scan_id: string | null;
        action_type: string;
        impact_score: number | null;
        estimated_co2_saved?: number | null;
        created_at: string;
      };
      // Literal select strings: a computed string defeats
      // Supabase's select parser typing.
      const fetchActionsAll = (withSaving: boolean) =>
        withSaving
          ? fetchAllRows<ActionRow>((from, to) =>
              serverDb
                .from('user_actions')
                .select('id, scan_id, action_type, impact_score, estimated_co2_saved, created_at')
                .eq('user_id', userId)
                .order('created_at')
                .order('id')
                .range(from, to),
            )
          : fetchAllRows<ActionRow>((from, to) =>
              serverDb
                .from('user_actions')
                .select('id, scan_id, action_type, impact_score, created_at')
                .eq('user_id', userId)
                .order('created_at')
                .order('id')
                .range(from, to),
            );
      const [allActions, allScans] = await Promise.all([
        // estimated_co2_saved needs its one-time SQL; without
        // it, score/counts still load and the saving is absent.
        fetchActionsAll(true).catch(() => fetchActionsAll(false)),
        fetchAllRows<{ id: string; materials: string[] | null }>((from, to) =>
          serverDb
            .from('scans')
            .select('id, materials')
            .eq('user_id', userId)
            .order('id')
            .range(from, to),
        ),
      ]);
      return analyticsFromRows(allScans, allActions);
    } catch (e) {
      console.error('Analytics fallback error:', e);
      // Incomplete, and labelled so: zeros here are "could not
      // load", not a measured empty history.
      return { ...analyticsFromRows([], []), incomplete: true };
    }
  };

  const [userProfile, scansRes, actions, analytics] = await Promise.all([
    fetchProfile(),
    fetchScans(),
    fetchActions(),
    fetchAnalytics(),
  ]);
  const scans = scansRes.rows;
  const scanErrorMsg = scansRes.error;
  const { totalImpact, completedProjects } = analytics;

  // totalScans is the real count, not the 10 rows shown: the scans
  // query asks for an exact count alongside its 10-row page. If the
  // backend does not return a count, fall back to the rows in hand.
  const totalScans = scansRes.count ?? scans.length;
  // The dashboard score and the History total are the same derived number.
  userProfile.sustainability_score = totalImpact;
  
  // No invented per-scan water/plastic multipliers: the old
  // totalScans x 2.5 L / x 0.05 kg figures had no source. The
  // environmental total shown is the verified-completion
  // estimated CO2 from analytics (deduped per scan).

  // Image URLs are rewritten to their display form (signed proxy
  // URLs for scan/verification photos) so no permanent public link
  // leaks through this route either.
  const scanRows = scans as { image_url?: string | null }[];
  const actionRows = actions as { image_url?: string | null }[];
  const displayUrls = await imageUrlsForDisplay([
    ...scanRows.map((row) => row.image_url ?? null),
    ...actionRows.map((row) => row.image_url ?? null),
    userProfile.avatar ?? null,
  ]);
  const mappedScans = scanRows.map((row, i) => ({ ...row, image_url: displayUrls[i] }));
  const mappedActions = actionRows.map((row, i) => ({
    ...row,
    image_url: displayUrls[scanRows.length + i],
  }));
  userProfile.avatar = displayUrls[displayUrls.length - 1];

  return {
    success: true,
    profile: userProfile,
    stats: {
      totalScans,
      completedProjects,
      totalImpact,
      // Deprecated unsourced estimates: null, not a number.
      estimatedWaterSaved: null,
      estimatedPlasticDiverted: null,
      verifiedEstimatedCo2Kg: analytics.verifiedEstimatedCo2Kg,
      duplicateCompletionsIgnored: analytics.duplicateCompletionsIgnored,
      materialBreakdown: analytics.materialBreakdown,
      analyticsSource: analytics.source,
      analyticsIncomplete: analytics.incomplete,
    },
    recentScans: mappedScans,
    recentActions: mappedActions,
    debug: {
      scanError: scanErrorMsg,
      userId,
      scanCount: scans.length,
    },
  };
}

async function dashboardResponse(user: { id: string; isAnonymous: boolean }) {
  const data = await getDashboardData(user.id);
  // Guests see only their own daily use (scans 0/2, verifications
  // 0/2) — never the shared pool count, which other guests' activity
  // would move. When the shared pool is done, the card says the
  // guest logins are exhausted for the day instead of showing a
  // number. Signed-in users get their verification use too (30/day),
  // so the verify page can show what is left before submitting.
  if (!user.isAnonymous) {
    const [verifyUsage, refreshUsage, scanUsage] = await Promise.all([
      signedInVerifyUsage(user.id),
      diyRefreshUsage(user.id, false),
      signedInScanUsage(user.id),
    ]);
    return NextResponse.json({ ...data, verifyUsage, refreshUsage, scanUsage });
  }
  const [usage, poolUsed, refreshUsage] = await Promise.all([
    guestPersonalUsage(user.id),
    guestPoolUsed(),
    diyRefreshUsage(user.id, true),
  ]);
  return NextResponse.json({
    ...data,
    guestUsage: usage,
    guestPoolExhausted: poolUsed >= GUEST_DAILY_POOL,
    refreshUsage,
  });
}

export async function GET(request: NextRequest) {
  try {
    assertServiceKey();
    const user = await requireUser(request);
    if (!user) return unauthorizedResponse();
    return dashboardResponse(user);
  } catch (error) {
    return handleRouteError(error, 'Dashboard API error:');
  }
}

export async function POST(request: NextRequest) {
  try {
    // The user id comes from the validated session token, never the
    // body: anyone could pass any id from the public leaderboard.
    assertServiceKey();
    const user = await requireUser(request);
    if (!user) return unauthorizedResponse();
    return dashboardResponse(user);
  } catch (error) {
    return handleRouteError(error, 'Dashboard API error:');
  }
}

export const runtime = 'edge';
