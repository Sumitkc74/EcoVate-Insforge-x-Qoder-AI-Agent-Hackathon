/**
 * GET /api/leaderboard
 *
 * Returns top users ranked by sustainability score.
 *
 * Only scores above 0 appear: a new account with no completed
 * projects is not on the board at all. (That also keeps test and
 * guest accounts with no points off the public board.)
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
import { leaderboardFromRpc, leaderboardRpcFallbackReason, rankLeaderboard, type LeaderboardUser } from '@/lib/leaderboard';
import { assertServiceKey, handleRouteError } from '@/lib/auth/server-auth';

// The board changes only when someone completes a DIY project, so
// a 60-second cache is plenty — without it every dashboard load
// re-reads the whole user_actions table. The response is identical
// for every viewer (public by design, emails stripped), so it is
// safe to cache in memory and at the edge. A fresh completion shows
// up within a minute.
const CACHE_TTL_MS = 60_000;
let cachedBoard: { at: number; body: { success: true; leaderboard: unknown[] } } | null = null;

export async function GET(request: NextRequest) {
  try {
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
    const rpc = await serverDb.rpc('leaderboard_top20');
    rankedUsers = leaderboardFromRpc(rpc.data, rpc.error);

    if (rankedUsers) {
      // Explicit cache-miss path log (no PII) so Vercel logs prove
      // the database path served this miss, not the fallback.
      console.info('[leaderboard] path=rpc');
    } else {
      // Log-only signal (no PII, nothing in the response) so
      // Vercel logs show whether the DB path is actually active
      // or every cache miss is paging the full tables.
      console.warn(
        '[leaderboard] path=fallback leaderboard_top20 RPC fallback:',
        leaderboardRpcFallbackReason(rpc.data, rpc.error) ?? 'unknown',
      );
      const [allUsers, allActions] = await Promise.all([
        fetchAllRows<{ id: string; email: string | null; name: string; avatar: string; created_at: string }>(
          (from, to) =>
            serverDb
              .from('users')
              .select('id, email, name, avatar, created_at')
              .order('id')
              .range(from, to),
        ),
        fetchAllRows<{ user_id: string; impact_score: number }>((from, to) =>
          serverDb
            .from('user_actions')
            .select('user_id, impact_score')
            .order('id')
            .range(from, to),
        ),
      ]);

      const pointsByUser = new Map<string, number>();
      for (const action of allActions) {
        pointsByUser.set(action.user_id, (pointsByUser.get(action.user_id) || 0) + (action.impact_score || 0));
      }

      rankedUsers = rankLeaderboard(
        allUsers.map((user) => ({
          ...user,
          sustainability_score: pointsByUser.get(user.id) || 0,
        })),
      );
    }

    // Avatars are rewritten to the proxy at read time, so a stored
    // public URL never leaks through the board either.
    const board = await Promise.all(
      rankedUsers.map(async ({ email: _email, ...user }, index) => ({
        rank: index + 1,
        ...user,
        avatar: await imageUrlForDisplay(user.avatar || null),
      })),
    );

    const body = {
      success: true as const,
      leaderboard: board,
    };
    cachedBoard = { at: Date.now(), body };
    return NextResponse.json(body, {
      headers: { 'Cache-Control': 's-maxage=60, stale-while-revalidate=30' },
    });

  } catch (error) {
    return handleRouteError(error, 'Leaderboard API error:');
  }
}

export const runtime = 'edge';
