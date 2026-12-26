/**
 * GET /api/history?limit=20&scanOffset=0&actionOffset=0
 *
 * The signed-in user's History, paged: the History page used to
 * read through /api/dashboard, which only returns the 10 most
 * recent scans and 20 most recent actions, so older items were
 * unreachable. Scans and actions page independently (the page
 * loads more of whichever list is being viewed). Totals and the
 * project counts are exact — they come from the full actions list
 * the score sum already needs — so the tab labels stay truthful
 * while only one page of rows is in hand.
 *
 * DELETE /api/history
 *
 * Delete the signed-in user's own History items:
 * - a single scan (type 'scan') or a single DIY project action
 *   (type 'project'),
 * - all of their scans (type 'all-scans'), or
 * - all of their DIY projects (type 'all-projects').
 *
 * Ownership is enforced server-side: rows are only deleted when
 * their user_id matches the authenticated user. Deleting a scan
 * also deletes its linked actions for that scan, so no orphan
 * project rows are left behind. Scores are derived from the
 * actions themselves, so deleting an action takes its points off
 * every display automatically — nothing writes the stale
 * users.sustainability_score column anymore.
 */

import { NextRequest, NextResponse } from 'next/server';
import { serverDb } from '@/lib/data/supabase';
import { imageUrlsForDisplay } from '@/lib/data/storage';
import { fetchAllRows } from '@/lib/pagination';
import { recordDeletionFailureAlert } from '@/lib/alerts';
import { invalidateLeaderboardCache } from '@/lib/leaderboard-cache';
import {
  assertServiceKey,
  requireUser,
  unauthorizedResponse,
  handleRouteError,
} from '@/lib/auth/server-auth';

// Rewrite stored image URLs to their display form (signed proxy
// URLs for scan/verification photos) in a page of rows.
async function mapImageUrls<T extends { image_url?: string | null }>(rows: T[]): Promise<T[]> {
  const urls = await imageUrlsForDisplay(rows.map((row) => row.image_url ?? null));
  return rows.map((row, i) => ({ ...row, image_url: urls[i] }));
}

// The tab counts the page shows, computed from the full actions
// list with the same latest-action rule as the page's own
// getScanDiyState: a scan's state is its newest DIY action, not
// any-ever. A selected row counts only when it is the scan's
// latest choice — an older choice superseded by a completion or
// a newer choice is dead, not a second live project. (Failed and
// completed are counted per action row, as the page does: each is
// a submitted attempt, not a live choice.)
function projectCounts(actions: { id: string; scan_id: string | null; action_type: string; created_at: string }[]) {
  const byScan = new Map<string, { id: string; action_type: string; created_at: string }[]>();
  for (const a of actions) {
    if (!a.scan_id) continue;
    const list = byScan.get(a.scan_id) || [];
    list.push(a);
    byScan.set(a.scan_id, list);
  }
  const stateOf = (scanId: string | null) => {
    if (!scanId) return 'none';
    const list = (byScan.get(scanId) || []).filter((a) => a.action_type.startsWith('diy_'));
    if (list.length === 0) return 'none';
    const latest = [...list].sort(
      (x, y) => new Date(y.created_at).getTime() - new Date(x.created_at).getTime(),
    )[0];
    return latest.action_type === 'diy_completed' ? 'completed'
      : latest.action_type === 'diy_pending' ? 'pending'
      : latest.action_type === 'diy_selected' ? 'selected'
      : latest.action_type === 'diy_failed' ? 'failed'
      : 'none';
  };
  const latestSelectedId = (scanId: string | null) => {
    if (!scanId) return undefined;
    const selected = (byScan.get(scanId) || []).filter((a) => a.action_type === 'diy_selected');
    if (selected.length === 0) return undefined;
    return [...selected].sort(
      (x, y) => new Date(y.created_at).getTime() - new Date(x.created_at).getTime(),
    )[0].id;
  };
  const selected = actions.filter(
    (a) => a.action_type === 'diy_selected' && stateOf(a.scan_id) === 'selected' && a.id === latestSelectedId(a.scan_id),
  ).length;
  const pending = actions.filter(
    (a) => a.action_type === 'diy_pending' && stateOf(a.scan_id) === 'pending',
  ).length;
  const failed = actions.filter((a) => a.action_type === 'diy_failed').length;
  const completed = actions.filter((a) => a.action_type === 'diy_completed').length;
  return { selected, pending, failed, completed };
}

export async function GET(request: NextRequest) {
  try {
    assertServiceKey();
    const user = await requireUser(request);
    if (!user) return unauthorizedResponse();
    const userId = user.id;

    const params = request.nextUrl.searchParams;
    const limit = Math.min(Math.max(parseInt(params.get('limit') || '20', 10) || 20, 1), 50);
    const scanOffset = Math.max(parseInt(params.get('scanOffset') || '0', 10) || 0, 0);
    const actionOffset = Math.max(parseInt(params.get('actionOffset') || '0', 10) || 0, 0);

    // The two pages and the score sum are independent, so they run
    // together. The full actions list is needed for the derived
    // score and the exact tab counts (same as the dashboard's sum),
    // paged through in full — one unpaged select stops at the
    // server row limit and undercounts score and counts alike.
    const [scansRes, actionsRes, allActions] = await Promise.all([
      serverDb
        .from('scans')
        .select('*', { count: 'exact' })
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .range(scanOffset, scanOffset + limit - 1),
      serverDb
        .from('user_actions')
        .select('*', { count: 'exact' })
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .range(actionOffset, actionOffset + limit - 1),
      fetchAllRows<{
        id: string;
        scan_id: string | null;
        action_type: string;
        impact_score: number;
        created_at: string;
      }>((from, to) =>
        serverDb
          .from('user_actions')
          .select('id, scan_id, action_type, impact_score, created_at')
          .eq('user_id', userId)
          .order('created_at')
          .order('id')
          .range(from, to),
      ),
    ]);
    if (scansRes.error) throw scansRes.error;
    if (actionsRes.error) throw actionsRes.error;

    const counts = projectCounts(allActions);
    const totalScans = typeof scansRes.count === 'number' ? scansRes.count : (scansRes.data || []).length;
    const totalActions = typeof actionsRes.count === 'number' ? actionsRes.count : (actionsRes.data || []).length;

    return NextResponse.json({
      success: true,
      // Image URLs are rewritten to the proxy at read time: a
      // stored public URL becomes a short-lived signed URL, so an
      // old row never leaks a permanent link either.
      ...(await (async () => {
        const scanRows = scansRes.data || [];
        const actionRows = actionsRes.data || [];
        const mapped = await mapImageUrls([...scanRows, ...actionRows]);
        return {
          scans: mapped.slice(0, scanRows.length),
          actions: mapped.slice(scanRows.length),
        };
      })()),
      totalScans,
      totalActions,
      totalProjects: counts.selected + counts.failed + counts.completed,
      totalPending: counts.pending,
      totalImpact: allActions.reduce((sum, a) => sum + (a.impact_score || 0), 0),
      hasMoreScans: scanOffset + limit < totalScans,
      hasMoreActions: actionOffset + limit < totalActions,
    });
  } catch (error) {
    return handleRouteError(error, 'History API error:');
  }
}

export async function DELETE(request: NextRequest) {
  // After a delete, the exact tab counts for the page: recomputed
  // from the remaining actions with the same latest-action rule as
  // GET, so the page never has to guess them from the partial list
  // it holds. Returned with every successful delete.
  async function remainingTotals(userId: string) {
    const [scansRes, remainingActions] = await Promise.all([
      serverDb.from('scans').select('id', { count: 'exact', head: true }).eq('user_id', userId),
      fetchAllRows<{ id: string; scan_id: string | null; action_type: string; created_at: string }>(
        (from, to) =>
          serverDb
            .from('user_actions')
            .select('id, scan_id, action_type, created_at')
            .eq('user_id', userId)
            .order('created_at')
            .order('id')
            .range(from, to),
      ),
    ]);
    if (scansRes.error) throw scansRes.error;
    const counts = projectCounts(remainingActions);
    return {
      totalScans: typeof scansRes.count === 'number' ? scansRes.count : 0,
      totalProjects: counts.selected + counts.failed + counts.completed,
      totalPending: counts.pending,
    };
  }

  try {
    // The user id comes from the validated session token, never the
    // body: the ownership checks below only mean something when the
    // id itself is authenticated.
    assertServiceKey();
    const user = await requireUser(request);
    if (!user) return unauthorizedResponse();
    const userId = user.id;

    const body = await request.json().catch(() => ({}));
    const type = body.type as string;
    const id = body.id as string;
    const validTypes = ['scan', 'project', 'all-scans', 'all-projects'];
    if (!validTypes.includes(type) || ((type === 'scan' || type === 'project') && !id)) {
      return NextResponse.json(
        { error: 'Missing required fields: type must be scan, project, all-scans or all-projects, and id is required for scan/project' },
        { status: 400 }
      );
    }

    if (type === 'all-scans' || type === 'all-projects') {
      // All of this user's scans, with their linked actions.
      const userScans = await fetchAllRows<{ id: string }>((from, to) =>
        serverDb.from('scans').select('id').eq('user_id', userId).order('id').range(from, to),
      );
      const scanIds = userScans.map((s) => s.id);

      const actions = await fetchAllRows<{
        id: string;
        scan_id: string | null;
        impact_score: number;
      }>((from, to) =>
        serverDb
          .from('user_actions')
          .select('id, scan_id, impact_score')
          .eq('user_id', userId)
          .order('id')
          .range(from, to),
      );

      if (type === 'all-scans') {
        // Linked actions are the ones tied to this user's scans.
        const linked = actions.filter((a) => a.scan_id && scanIds.includes(a.scan_id));
        const deletedImpact = linked.reduce((sum, a) => sum + (a.impact_score || 0), 0);
        if (scanIds.length > 0) {
          // Delete errors throw: never report deleted while the
          // rows (and their photos' references) survive.
          const { error: actionsError } = await serverDb.from('user_actions').delete().eq('user_id', userId).in('scan_id', scanIds);
          if (actionsError) throw actionsError;
          const { error: scansError } = await serverDb.from('scans').delete().eq('user_id', userId);
          if (scansError) throw scansError;
        }
        invalidateLeaderboardCache('points changed (history delete)');
        return NextResponse.json({ success: true, deletedCount: scanIds.length, deletedImpact, ...(await remainingTotals(userId)) });
      }

      // type === 'all-projects': delete every action, keep the scans.
      const deletedImpact = actions.reduce((sum, a) => sum + (a.impact_score || 0), 0);
      const { error: deleteAllError } = await serverDb.from('user_actions').delete().eq('user_id', userId);
      if (deleteAllError) throw deleteAllError;
      invalidateLeaderboardCache('points changed (history delete)');
      return NextResponse.json({ success: true, deletedCount: actions.length, deletedImpact, ...(await remainingTotals(userId)) });
    }

    if (type === 'scan') {
      // Only delete the scan when it belongs to this user.
      const { data: scan, error: scanError } = await serverDb
        .from('scans')
        .select('id')
        .eq('id', id)
        .eq('user_id', userId)
        .single();
      if (scanError || !scan) {
        return NextResponse.json({ error: 'Scan not found' }, { status: 404 });
      }

      // Points from this scan's linked actions (approved projects).
      const linkedActions = await fetchAllRows<{ impact_score: number }>((from, to) =>
        serverDb
          .from('user_actions')
          .select('impact_score')
          .eq('scan_id', id)
          .eq('user_id', userId)
          .order('id')
          .range(from, to),
      );
      const deletedImpact = linkedActions.reduce(
        (sum, a) => sum + (a.impact_score || 0),
        0
      );

      // Delete linked actions first, then the scan itself.
      const { error: linkedError } = await serverDb
        .from('user_actions')
        .delete()
        .eq('scan_id', id)
        .eq('user_id', userId);
      if (linkedError) throw linkedError;
      const { error: deleteError } = await serverDb
        .from('scans')
        .delete()
        .eq('id', id)
        .eq('user_id', userId);
      if (deleteError) throw deleteError;

      invalidateLeaderboardCache('points changed (history delete)');
      return NextResponse.json({ success: true, deletedImpact, ...(await remainingTotals(userId)) });
    }

    // type === 'project': delete one user_actions row.
    const { data: action, error: actionError } = await serverDb
      .from('user_actions')
      .select('id, impact_score')
      .eq('id', id)
      .eq('user_id', userId)
      .single();
    if (actionError || !action) {
      return NextResponse.json({ error: 'Project not found' }, { status: 404 });
    }

    const deletedImpact = (action as { impact_score: number }).impact_score || 0;
    const { error: deleteError } = await serverDb
      .from('user_actions')
      .delete()
      .eq('id', id)
      .eq('user_id', userId);
    if (deleteError) throw deleteError;

    invalidateLeaderboardCache('points changed (history delete)');
    return NextResponse.json({ success: true, deletedImpact, ...(await remainingTotals(userId)) });
  } catch (error) {
    recordDeletionFailureAlert('history');
    return handleRouteError(error, 'History delete API error:');
  }
}

export const runtime = 'edge';
