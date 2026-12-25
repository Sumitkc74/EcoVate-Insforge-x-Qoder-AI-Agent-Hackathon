/**
 * GET /api/leaderboard
 *
 * Returns top users ranked by sustainability score.
 *
 * Only scores above 0 appear: a new account with no completed
 * projects is not on the board at all. (That also keeps test and
 * guest accounts with no points off the public board.)
 *
 * Anyone who opted out (users.leaderboard_opt_out, set via
 * PATCH /api/profile) never appears, on either the RPC or the
 * fallback path; until that column exists the board behaves as
 * before and a migration warning is logged.
 *
 * Guests appear only with a custom name: an unnamed guest is
 * just "Guest" on a public board, so a guest with no name set
 * stays off it even with points. Google users (a real email) are
 * unaffected, whatever their name is.
 *
 * One entry per person: the same email can have more than one user
 * row (e.g. an imported row plus the row created when signing in to
 * a new backend), so rows are merged by email, their scores summed,
 * and the newest row's id/name/avatar kept — so the "You" highlight
 * in the dashboard still matches the signed-in account.
 */

import { NextRequest, NextResponse } from 'next/server';
import { serverDb } from '@/lib/data/supabase';
import { imageUrlForDisplay } from '@/lib/data/storage';
import { fetchAllRows } from '@/lib/pagination';
import {
  leaderboardFromRpc,
  leaderboardPeriodStart,
  leaderboardPointsByUser,
  leaderboardRpcFallbackReason,
  parseLeaderboardPeriod,
  rankLeaderboard,
  type LeaderboardPeriod,
  type LeaderboardUser,
  type PeriodAction,
} from '@/lib/leaderboard';
import { assertServiceKey, handleRouteError } from '@/lib/auth/server-auth';
import { isMissingObjectError, warnMissingMigration } from '@/lib/migration-status';

// The board changes only when someone completes a DIY project, so
// a 60-second cache is plenty — without it every dashboard load
// re-reads the whole user_actions table. The response is identical
// for every viewer (public by design, emails stripped), so it is
// safe to cache in memory and at the edge. A fresh completion shows
// up within a minute.
const CACHE_TTL_MS = 60_000;
// One cache slot per period (all / week / month).
const cachedBoards = new Map<
  LeaderboardPeriod,
  { at: number; body: { success: true; period: LeaderboardPeriod; leaderboard: unknown[] } }
>();

export async function GET(request: NextRequest) {
  try {
    // ?period=week|month: rolling 7/30-day board from
    // user_actions dates; anything else is the all-time board.
    const period = parseLeaderboardPeriod(request.nextUrl.searchParams.get('period'));
    const since = leaderboardPeriodStart(period);
    const cachedBoard = cachedBoards.get(period);
    if (cachedBoard && Date.now() - cachedBoard.at < CACHE_TTL_MS) {
      return NextResponse.json(cachedBoard.body, {
        headers: { 'Cache-Control': 's-maxage=60, stale-while-revalidate=30' },
      });
    }

    // Public by design (names and scores only — emails are stripped
    // below), but the service client is still needed to read other
    // users' actions, so a missing service key is a 503, not a
    // silent empty board.
    assertServiceKey();
    // Scores are derived, never stored: add up each user's History
    // actions. The users.sustainability_score column is not read —
    // it is a stale cache (a scan once reset it to 0) and a number
    // in it can exist with no history behind it.
    //
    // Preferred path: leaderboard_top20() (docs/leaderboard.sql)
    // does the summing/merging/ranking in the database, so a cache
    // miss reads 20 rows. If the function does not exist yet (app
    // deployed before the SQL was run) or errors, fall back to
    // paging through every user/action row and merging in JS —
    // same board either way. (PostgREST aggregates are not an
    // option: a grouped sum 500'd live and a plain sum() returned
    // no sum.)
    let rankedUsers: LeaderboardUser[] | null = null;
    const rpc = since
      ? await serverDb.rpc('leaderboard_period_top20', { p_since: since })
      : await serverDb.rpc('leaderboard_top20');
    rankedUsers = leaderboardFromRpc(rpc.data, rpc.error);

    if (rankedUsers) {
      // Explicit cache-miss path log (no PII) so Vercel logs prove
      // the database path served this miss, not the fallback.
      console.info(`[leaderboard] path=rpc period=${period}`);
    } else {
      // Log-only signal (no PII, nothing in the response) so
      // Vercel logs show whether the DB path is actually active
      // or every cache miss is paging the full tables.
      console.warn(
        `[leaderboard] path=fallback period=${period} RPC fallback:`,
        leaderboardRpcFallbackReason(rpc.data, rpc.error) ?? 'unknown',
      );
      type FallbackUser = {
        id: string; email: string | null; name: string; avatar: string;
        created_at: string; leaderboard_opt_out?: boolean;
      };
      const fetchUsers = (withOptOut: boolean) =>
        withOptOut
          ? fetchAllRows<FallbackUser>((from, to) =>
              serverDb
                .from('users')
                .select('id, email, name, avatar, created_at, leaderboard_opt_out')
                .order('id')
                .range(from, to),
            )
          : fetchAllRows<FallbackUser>((from, to) =>
              serverDb
                .from('users')
                .select('id, email, name, avatar, created_at')
                .order('id')
                .range(from, to),
            );
      const [allUsers, allActions] = await Promise.all([
        fetchUsers(true).catch(async (err) => {
          if (!isMissingObjectError(err)) throw err;
          // Column not added yet: same board as before opt-out
          // existed, but say so in the logs.
          warnMissingMigration(
            'users.leaderboard_opt_out',
            `leaderboard fallback cannot honour opt-outs (${String((err as { message?: unknown })?.message || err)}); run docs/leaderboard.sql`,
          );
          return fetchUsers(false);
        }),
        // Dates + scan/action columns feed the period boards
        // and the completion guard (fallback path only).
        fetchAllRows<PeriodAction>((from, to) =>
          serverDb
            .from('user_actions')
            .select('id, user_id, scan_id, action_type, impact_score, created_at')
            .order('id')
            .range(from, to),
        ),
      ]);

      // Same guarded sum on every board (since=null is
      // all-time): only the first diy_completed per scan earns
      // points, matching the SQL RPCs and dashboard analytics.
      // The all-time fallback used to sum every row, so a
      // duplicate completion inflated that board alone. Period
      // ties break by latest counted action; all-time ties keep
      // the newest merged account row (rankLeaderboard default).
      const pointsByUser = leaderboardPointsByUser(allActions, since);
      rankedUsers = rankLeaderboard(
        allUsers.map((user) => ({
          ...user,
          sustainability_score: pointsByUser.get(user.id)?.points || 0,
        })),
        since
          ? new Map([...pointsByUser].map(([id, v]) => [id, v.latestAt]))
          : undefined,
      );
    }

    // Opt-out re-check against the users table: the current RPC
    // filters in SQL, but an older deployed function (created
    // before the column) returns opted-out users — this keeps
    // the promise either way. Matched by id and by email (merged
    // duplicate rows). A missing column warns and leaves the
    // board as computed (no opt-out can be recorded until the
    // column exists, so nothing is being leaked); any OTHER
    // error fails closed — the board is not served at all,
    // because serving it unverified could publish someone who
    // opted out.
    if (rankedUsers.length > 0) {
      const { data: optedOut, error: optOutError } = await serverDb
        .from('users')
        .select('id, email')
        .eq('leaderboard_opt_out', true);
      if (optOutError) {
        if (!isMissingObjectError(optOutError)) throw optOutError;
        warnMissingMigration(
          'users.leaderboard_opt_out',
          `opt-out re-check skipped (${optOutError.message}); run docs/leaderboard.sql`,
        );
      } else if (Array.isArray(optedOut) && optedOut.length > 0) {
        const outIds = new Set((optedOut as { id: string }[]).map((u) => u.id));
        const outEmails = new Set(
          (optedOut as { email: string | null }[])
            .map((u) => (u.email || '').trim().toLowerCase())
            .filter(Boolean),
        );
        rankedUsers = rankedUsers.filter(
          (u) => !outIds.has(u.id) && !(u.email && outEmails.has(u.email.trim().toLowerCase())),
        );
      }
    }

    // Avatars are rewritten to the proxy at read time, so a stored
    // public URL never leaks through the board either.
    const board = await Promise.all(
      rankedUsers.map(async ({ email: _email, leaderboard_opt_out: _optOut, ...user }, index) => ({
        rank: index + 1,
        ...user,
        avatar: await imageUrlForDisplay(user.avatar || null),
      })),
    );

    const body = {
      success: true as const,
      period,
      leaderboard: board,
    };
    cachedBoards.set(period, { at: Date.now(), body });
    return NextResponse.json(body, {
      headers: { 'Cache-Control': 's-maxage=60, stale-while-revalidate=30' },
    });

  } catch (error) {
    return handleRouteError(error, 'Leaderboard API error:');
  }
}

export const runtime = 'edge';
