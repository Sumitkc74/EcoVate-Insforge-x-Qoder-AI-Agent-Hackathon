/**
 * GET/POST /api/dashboard
 * 
 * Returns user profile, stats, and activity history.
 */

import { NextRequest, NextResponse } from 'next/server';
import { serverDb } from '@/lib/data/supabase';
import { imageUrlForDisplay } from '@/lib/data/storage';
import {
  assertServiceKey,
  requireUser,
  guestPoolUsed,
  guestPersonalUsage,
  signedInVerifyUsage,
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

  // The score is derived, never stored: the database adds up the
  // user's points, so no action row is ever read into memory — the
  // 20 most recent actions above are only for display. Nothing here
  // reads users.sustainability_score: that column is a stale cache
  // (a scan once reset it to 0), and a number in it can exist with
  // no history behind it.
  const fetchScore = async (): Promise<{ totalImpact: number; completedProjects: number }> => {
    try {
      const [{ data: sumRows, error: sumError }, { count: completedCount, error: countError }] = await Promise.all([
        serverDb
          .from('user_actions')
          .select('impact_score.sum()')
          .eq('user_id', userId),
        serverDb
          .from('user_actions')
          .select('*', { count: 'exact', head: true })
          .eq('user_id', userId)
          .eq('action_type', 'diy_completed'),
      ]);
      if (sumError) throw sumError;
      if (countError) throw countError;
      const sumValue = (sumRows as unknown as Array<{ sum: number | null }> | null)?.[0]?.sum;
      return {
        totalImpact: typeof sumValue === 'number' ? sumValue : 0,
        completedProjects: typeof completedCount === 'number' ? completedCount : 0,
      };
    } catch (e) {
      console.error('Score sum error:', e);
    }
    return { totalImpact: 0, completedProjects: 0 };
  };

  const [userProfile, scansRes, actions, scoreRes] = await Promise.all([
    fetchProfile(),
    fetchScans(),
    fetchActions(),
    fetchScore(),
  ]);
  const scans = scansRes.rows;
  const scanErrorMsg = scansRes.error;
  const { totalImpact, completedProjects } = scoreRes;

  // totalScans is the real count, not the 10 rows shown: the scans
  // query asks for an exact count alongside its 10-row page. If the
  // backend does not return a count, fall back to the rows in hand.
  const totalScans = scansRes.count ?? scans.length;
  // The dashboard score and the History total are the same derived number.
  userProfile.sustainability_score = totalImpact;
  
  // Estimate environmental impact
  const estimatedWaterSaved = totalScans * 2.5; // liters
  const estimatedPlasticDiverted = totalScans * 0.05; // kg

  // Image URLs are rewritten to their display form (signed proxy
  // URLs for scan/verification photos) so no permanent public link
  // leaks through this route either.
  const [mappedScans, mappedActions] = await Promise.all([
    Promise.all(
      (scans as { image_url?: string | null }[]).map(async (row) => ({
        ...row,
        image_url: await imageUrlForDisplay(row.image_url ?? null),
      })),
    ),
    Promise.all(
      (actions as { image_url?: string | null }[]).map(async (row) => ({
        ...row,
        image_url: await imageUrlForDisplay(row.image_url ?? null),
      })),
    ),
  ]);
  userProfile.avatar = await imageUrlForDisplay(userProfile.avatar ?? null);

  return {
    success: true,
    profile: userProfile,
    stats: {
      totalScans,
      completedProjects,
      totalImpact,
      estimatedWaterSaved: Math.round(estimatedWaterSaved * 10) / 10,
      estimatedPlasticDiverted: Math.round(estimatedPlasticDiverted * 100) / 100,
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
    const [verifyUsage, refreshUsage] = await Promise.all([
      signedInVerifyUsage(user.id),
      diyRefreshUsage(user.id, false),
    ]);
    return NextResponse.json({ ...data, verifyUsage, refreshUsage });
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
