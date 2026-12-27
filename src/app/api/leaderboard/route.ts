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
  filterOptedOut,
  leaderboardFromRpc,
  normalizeEmail,
  optedOutRpcArgs,
  leaderboardPeriodStart,
  leaderboardPointsByUser,
  leaderboardRpcFallbackReason,
  parseLeaderboardPeriod,
  rankLeaderboard,
  type LeaderboardUser,
  type PeriodAction,
} from '@/lib/leaderboard';
import { assertServiceKey, handleRouteError } from '@/lib/auth/server-auth';
import { isMissingObjectError, warnMissingMigration } from '@/lib/migration-status';
import {
  getCachedBoard,
  invalidateLeaderboardCache,
  leaderboardCacheGeneration,
  setCachedBoard,
  type CachedBoard,
} from '@/lib/leaderboard-cache';

// The board changes only when someone completes a DIY project, so
// a 60-second in-memory cache is plenty — without it every
// dashboard load re-reads the whole user_actions table. The
// response is identical for every viewer (public by design,
// emails stripped). A fresh completion shows up within a minute.
//
// Privacy changes (opt-out, rename, avatar, account deletion)
// invalidate this cache on the instance that stored the change
// (lib/leaderboard-cache.ts), and every cache hit is revalidated
// against the users table below before serving — routes are
// separate functions in production, so invalidation alone might
// not reach this instance. There is deliberately no s-maxage
// shared-cache header anymore: a CDN copy cannot be invalidated
// or revalidated by the app, so it would keep publishing an
// opted-out user after they asked to be hidden.

interface BoardMember { id: string; name: string; avatar: string | null }

/**
 * Is a cached board still safe to serve? Checks board members
 * only (<=20 primary-key rows plus the opted-out set): anyone
 * who opted out (including on a merged duplicate row, matched
 * by email), was deleted, or changed name/avatar since the
 * board was computed makes it stale. Scores and new members
 * are not checked — those stay TTL-fresh. A missing opt-out
 * column warns and skips only that check (no opt-out can be
 * recorded until it exists); any other error throws, so the
 * board fails closed instead of serving unverified.
 */

/**
 * Targeted opt-out lookup: only rows matching board ids/emails.
 * Preferred path is the leaderboard_opted_out() RPC (migration
 * 0017), which normalizes BOTH sides in the database
 * (users.email_normalized = lower(trim(email))), so a merged
 * duplicate row stored as ' Foo@Example.com ' — or an email
 * containing LIKE wildcards (% _) — still matches. Until 0017
 * runs, fall back to the previous targeted id/ilike queries
 * (exact .in() for wildcard-unsafe emails) and warn: that
 * fallback can miss case/space variants, which is exactly
 * what 0017 fixes. Any other RPC error is returned, so the
 * caller fails closed instead of serving unverified.
 */
async function targetedOptedOut(ids: string[], emails: string[]) {
  const args = optedOutRpcArgs(ids, emails);
  if (args.p_ids.length === 0 && args.p_emails.length === 0) {
    return { data: [] as { id: string; email: string | null }[], error: null };
  }
  const rpc = await serverDb.rpc('leaderboard_opted_out', args);
  if (!rpc.error && Array.isArray(rpc.data)) {
    return {
      data: rpc.data as { id: string; email: string | null }[],
      error: null,
    };
  }
  if (rpc.error && !isMissingObjectError(rpc.error)) {
    return { data: null, error: rpc.error };
  }
  warnMissingMigration(
    'leaderboard_opted_out',
    `opt-out lookup fell back to ilike matching (${rpc.error?.message ?? 'malformed RPC result'}); run supabase/migrations/0017_normalized_email_opt_out.sql`,
  );
  const cleanEmails = args.p_emails;
  const queries: PromiseLike<{data:unknown;error:{message:string}|null}>[]=[];
  if(ids.length) queries.push(serverDb.from('users').select('id,email').eq('leaderboard_opt_out',true).in('id',ids) as never);
  if(cleanEmails.length && cleanEmails.every(e=>!/[,()"\\%_]/.test(e))) {
    queries.push(serverDb.from('users').select('id,email').eq('leaderboard_opt_out',true)
      .or(cleanEmails.map(e=>`email.ilike.${e}`).join(',')) as never);
  } else if(cleanEmails.length) {
    // Unsafe characters for PostgREST or-filter: exact match fallback.
    queries.push(serverDb.from('users').select('id,email').eq('leaderboard_opt_out',true).in('email',cleanEmails) as never);
  }
  const results=await Promise.all(queries);
  const err=results.find(r=>r.error)?.error;
  if(err) return {data:null,error:err};
  const rows=new Map<string,{id:string;email:string|null}>();
  for(const r of results) for(const row of (r.data as {id:string;email:string|null}[]|null)??[]) rows.set(row.id,row);
  return {data:[...rows.values()],error:null};
}

async function cachedBoardStillCurrent(cached: CachedBoard): Promise<boolean> {
  const members = cached.body.leaderboard as BoardMember[];
  if (members.length === 0) return true;
  const ids = members.map((m) => m.id);
  const [identity, optedOut] = await Promise.all([
    serverDb.from('users')
      .select('id, name, avatar, leaderboard_opt_out')
      .in('id', ids),
    targetedOptedOut(ids, cached.memberEmails),
  ]);
  let identityRows = identity.data as
    { id: string; name: string | null; avatar: string | null; leaderboard_opt_out?: boolean }[] | null;
  if (identity.error) {
    if (!isMissingObjectError(identity.error)) throw identity.error;
    warnMissingMigration(
      'users.leaderboard_opt_out',
      `cache revalidation cannot read opt-outs (${identity.error.message}); run docs/leaderboard.sql`,
    );
    const retry = await serverDb.from('users').select('id, name, avatar').in('id', ids);
    if (retry.error) throw retry.error;
    identityRows = retry.data as typeof identityRows;
  }
  if (!optedOut.error && Array.isArray(optedOut.data)) {
    const outIds = new Set((optedOut.data as { id: string }[]).map((u) => u.id));
    const outEmails = new Set(
      (optedOut.data as { email: string | null }[])
        .map((u) => normalizeEmail(u.email))
        .filter(Boolean),
    );
    if (ids.some((id) => outIds.has(id))) return false;
    if (cached.memberEmails.some((email) => outEmails.has(email))) return false;
  } else if (optedOut.error && !isMissingObjectError(optedOut.error)) {
    throw optedOut.error;
  }
  const byId = new Map((identityRows ?? []).map((row) => [row.id, row]));
  for (const member of members) {
    const row = byId.get(member.id);
    if (!row) return false; // deleted since the board was computed
    if (row.leaderboard_opt_out === true) return false;
    if ((row.name || '') !== (member.name || '')) return false;
    if ((await imageUrlForDisplay(row.avatar || null)) !== (member.avatar || null)) return false;
  }
  return true;
}

export async function GET(request: NextRequest) {
  try {
    // ?period=week|month: rolling 7/30-day board from
    // user_actions dates; anything else is the all-time board.
    const period = parseLeaderboardPeriod(request.nextUrl.searchParams.get('period'));
    const since = leaderboardPeriodStart(period);
    // Public by design (names and scores only — emails are stripped
    // below), but the service client is still needed to read other
    // users' actions, so a missing service key is a 503, not a
    // silent empty board. Asserted before the cache too: a hit is
    // revalidated against the users table before serving.
    assertServiceKey();
    const cachedBoard = getCachedBoard(period);
    if (cachedBoard) {
      if (await cachedBoardStillCurrent(cachedBoard)) {
        return NextResponse.json(cachedBoard.body, {
          headers: { 'Cache-Control': 'private, max-age=0, must-revalidate' },
        });
      }
      // A member opted out / was deleted / changed profile:
      // drop every period board and recompute below.
      invalidateLeaderboardCache('cached board failed privacy revalidation');
    }
    // Captured before computing: if a privacy change invalidates
    // the cache while this read is in flight, the result must
    // not repopulate the cache with the pre-change board.
    const cacheGeneration = leaderboardCacheGeneration();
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
      // all-time): only the first diy_completed per user+scan
      // earns points, matching the SQL RPCs and analytics.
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
      // Paginated: an unbounded select is row-capped by
      // PostgREST, which could silently drop opted-out users.
      const optedOutResult = await targetedOptedOut(
        rankedUsers.map(u=>u.id),
        rankedUsers.map(u=>u.email||''),
      );
      const { data: optedOut, error: optOutError } = optedOutResult;
      if (optOutError) {
        if (!isMissingObjectError(optOutError)) throw optOutError;
        warnMissingMigration(
          'users.leaderboard_opt_out',
          `opt-out re-check skipped (${optOutError.message}); run docs/leaderboard.sql`,
        );
      } else if (Array.isArray(optedOut) && optedOut.length > 0) {
        rankedUsers = filterOptedOut(rankedUsers, optedOut);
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
    setCachedBoard(
      period,
      body,
      cacheGeneration,
      rankedUsers.map((u) => normalizeEmail(u.email)).filter(Boolean),
    );
    return NextResponse.json(body, {
      headers: { 'Cache-Control': 'private, max-age=0, must-revalidate' },
    });

  } catch (error) {
    return handleRouteError(error, 'Leaderboard API error:');
  }
}

export const runtime = 'edge';
