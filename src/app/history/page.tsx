/**
 * History Page
 * 
 * View all scanned products and DIY projects (pending and approved).
 */

'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { getCurrentIdentity, authedFetch, readApiJson } from '@/lib/auth/client-auth';
import { getScanDiyState, buildVerifyUrl, buildProjectUrl, displayScanName, openAddDiy } from '@/lib/diy-continue';
import { scanSourceLabel } from '@/lib/scan-source';
import ConfirmModal from '@/components/ConfirmModal';
import {
  deleteButtonClass,
  primaryButtonClass,
  secondaryButtonClass,
  loadMoreButtonClass,
  trashIcon,
  uploadIcon,
  retryIcon,
  swapIcon,
  plusIcon,
  xIcon,
  chevronDownIcon,
} from '@/components/action-buttons';

// Thumbnail that falls back to the placeholder when the photo
// fails to load, instead of a broken-image icon.
function Thumb({ src, fallback }: { src: string | null; fallback: React.ReactNode }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <>{fallback}</>;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="" className="w-16 h-16 rounded-lg object-cover" onError={() => setFailed(true)} />
  );
}

interface Scan {
  id: string;
  product_name: string;
  materials: string[];
  carbon_footprint: number | null;
  recyclability_score: number | null;
  image_url: string | null;
  created_at: string;
  // Set only on a scan the AI failed to analyse (the coordinator
  // 500 in /api/scan): the plain error message. A row with this set
  // is a failed scan — no points, no DIY ideas, no CO2 figures —
  // and History shows it with a Retry action instead of Add DIY.
  scan_error?: string | null;
  scan_source?: string | null;
}

interface UserAction {
  id: string;
  scan_id: string | null;
  action_type: string;
  impact_score: number;
  image_url: string | null;
  created_at: string;
  // Saved by /api/verify; null on older rows (predates the columns).
  feedback?: string | null;
  project_title?: string | null;
  // Saved by /api/actions when an idea is chosen; null on older rows
  // and until the one-time SQL adding these columns is run.
  packaging_type?: string | null;
  estimated_co2_saved?: number | null;
}

interface HistoryData {
  scans: Scan[];
  actions: UserAction[];
  totalImpact: number;
}

const PAGE_SIZE = 20;

export default function HistoryPage() {
  const router = useRouter();
  const [data, setData] = useState<HistoryData | null>(null);
  // Packaging type for a scan, from its 'scanned' action — the scan
  // row itself carries none. The display name falls back to it when
  // the product name says "Unknown".
  const scanPackagingType = (scanId: string): string | null =>
    data?.actions?.find((a) => a.scan_id === scanId && a.action_type === 'scanned')?.packaging_type ?? null;
  const [isLoading, setIsLoading] = useState(true);
  // Paged history: the page used to read through /api/dashboard (10
  // scans / 20 actions), so older items were unreachable. Scans and
  // actions page independently — "Load more" on a tab loads the next
  // page of the list that tab shows.
  const [scanOffset, setScanOffset] = useState(0);
  const [actionOffset, setActionOffset] = useState(0);
  const [hasMoreScans, setHasMoreScans] = useState(false);
  const [hasMoreActions, setHasMoreActions] = useState(false);
  const [totals, setTotals] = useState({ totalScans: 0, totalProjects: 0, totalPending: 0 });
  const [isLoadingMore, setIsLoadingMore] = useState<'scans' | 'actions' | null>(null);
  const [activeTab, setActiveTab] = useState<'scans' | 'projects' | 'pending'>('projects');
  // Every delete on this page asks first, in one shared popup — a
  // single scan, a single project, delete-all, ending a pending
  // verification, or ending a chosen DIY. The popup's detail lines
  // come from the row, so the user sees what else goes away
  // (linked project, points) before anything is deleted.
  type PendingDelete =
    | { kind: 'scan'; id: string }
    | { kind: 'project'; id: string }
    | { kind: 'all-scans' }
    | { kind: 'all-projects' }
    | { kind: 'end-pending'; id: string }
    | { kind: 'end-project'; id: string };
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deletingAll, setDeletingAll] = useState<'scans' | 'projects' | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [addDiyId, setAddDiyId] = useState<string | null>(null);
  const [diyError, setDiyError] = useState<string | null>(null);
  // Retrying a failed scan from History: the button stays disabled
  // while its retry runs, and a failed retry shows the new error
  // (the card itself is refreshed too, so its message updates).
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);
  // A failed history load used to show nothing at all — the page
  // looked empty with the failure only in the console. Keep the
  // message so the page can show it (full screen on first load, a
  // banner when more data fails to load under existing rows).
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadHistoryPage = useCallback(async (sOff: number, aOff: number) => {
    const response = await authedFetch(`/api/history?limit=${PAGE_SIZE}&scanOffset=${sOff}&actionOffset=${aOff}`);
    const result = await readApiJson(response);
    if (!response.ok) throw new Error(result.error || 'Could not load history');
    return result;
  }, []);

  // silent: a background resync after a delete — a failure there
  // must not flash the "Couldn't load your history" screen over a
  // list that is already showing the deletion.
  const fetchHistory = useCallback(async (silent = false) => {
    try {
      const identity = await getCurrentIdentity();
      if (!identity) {
        router.push('/login');
        return;
      }
      setLoadError(null);
      const result = await loadHistoryPage(0, 0);
      setData({
        scans: result.scans || [],
        actions: result.actions || [],
        totalImpact: result.totalImpact || 0,
      });
      setScanOffset(0);
      setActionOffset(0);
      setHasMoreScans(Boolean(result.hasMoreScans));
      setHasMoreActions(Boolean(result.hasMoreActions));
      setTotals({
        totalScans: result.totalScans || 0,
        totalProjects: result.totalProjects || 0,
        totalPending: result.totalPending || 0,
      });
    } catch (e) {
      console.error('Failed to fetch history:', e);
      if (!silent) setLoadError((e as Error).message);
    } finally {
      setIsLoading(false);
    }
  }, [loadHistoryPage, router]);

  // Mount-only load (see dashboard): later refreshes call
  // fetchHistory directly from handlers.
  const initialLoadRef = useRef(fetchHistory);
  useEffect(() => {
    void initialLoadRef.current();
  }, []);

  const loadMoreScans = async () => {
    const next = scanOffset + PAGE_SIZE;
    setIsLoadingMore('scans');
    try {
      const result = await loadHistoryPage(next, 0);
      setData((prev) => (prev ? { ...prev, scans: [...prev.scans, ...(result.scans || [])] } : prev));
      setScanOffset(next);
      setHasMoreScans(Boolean(result.hasMoreScans));
    } catch (e) {
      console.error('Failed to load more scans:', e);
      setLoadError((e as Error).message);
    } finally {
      setIsLoadingMore(null);
    }
  };

  const loadMoreActions = async () => {
    const next = actionOffset + PAGE_SIZE;
    setIsLoadingMore('actions');
    try {
      const result = await loadHistoryPage(0, next);
      setData((prev) => (prev ? { ...prev, actions: [...prev.actions, ...(result.actions || [])] } : prev));
      setActionOffset(next);
      setHasMoreActions(Boolean(result.hasMoreActions));
    } catch (e) {
      console.error('Failed to load more actions:', e);
      setLoadError((e as Error).message);
    } finally {
      setIsLoadingMore(null);
    }
  };

  // Pull the server-computed tab counts out of a delete response,
  // when the server sent them; undefined keeps the old local
  // fallback (decrement totalScans by one) in applyLocalDelete.
  const deleteTotals = (result: { totalScans?: unknown; totalProjects?: unknown; totalPending?: unknown }) =>
    typeof result.totalScans === 'number'
      && typeof result.totalProjects === 'number'
      && typeof result.totalPending === 'number'
      ? { totalScans: result.totalScans, totalProjects: result.totalProjects, totalPending: result.totalPending }
      : undefined;

  // After a delete succeeds, drop the row(s) from the list at once
  // instead of waiting for a full refetch: the refetch used to take
  // seconds (auth + three Supabase queries), so the deleted card
  // sat there with a spinner long after the delete had landed.
  // totalImpact comes from the delete response and is exact, and so
  // do the tab counts now — the server recomputes them from the
  // remaining actions and returns them, so the counts update in the
  // same instant as the list instead of lagging behind it. (The old
  // fallback — decrementing totalScans locally — stays only for a
  // response that carries no totals.) The background refetch after
  // the delete still resyncs everything.
  const applyLocalDelete = (
    type: 'scan' | 'project' | 'all-scans' | 'all-projects',
    id: string | null,
    deletedImpact: number,
    totals?: { totalScans: number; totalProjects: number; totalPending: number },
  ) => {
    setData((prev) => {
      if (!prev) return prev;
      const totalImpact = Math.max(0, prev.totalImpact - deletedImpact);
      if (type === 'all-scans') {
        // Scans go, and the actions linked to them; an action with
        // no scan survives the delete.
        return { scans: [], actions: prev.actions.filter((a) => !a.scan_id), totalImpact };
      }
      if (type === 'all-projects') {
        return { ...prev, actions: [], totalImpact };
      }
      if (type === 'scan') {
        return {
          scans: prev.scans.filter((s) => s.id !== id),
          actions: prev.actions.filter((a) => a.scan_id !== id),
          totalImpact,
        };
      }
      return {
        ...prev,
        actions: prev.actions.filter((a) => a.id !== id),
        totalImpact,
      };
    });
    if (totals) {
      setTotals(totals);
    } else if (type === 'scan' || type === 'all-scans') {
      setTotals((prev) => ({
        ...prev,
        totalScans: type === 'all-scans' ? 0 : Math.max(0, prev.totalScans - 1),
      }));
    }
  };

  const handleDelete = async (type: 'scan' | 'project', id: string) => {
    try {
      const identity = await getCurrentIdentity();
      if (!identity) {
        router.push('/login');
        return;
      }
      setDeletingId(id);
      setDeleteError(null);
      const response = await authedFetch('/api/history', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, id }),
      });
      const result = await readApiJson(response);
      if (!response.ok) {
        throw new Error(result.error || 'Delete failed');
      }
      setPendingDelete(null);
      applyLocalDelete(type, id, result.deletedImpact || 0, deleteTotals(result));
      // Resync the derived totals (project/pending counts) in the
      // background — the list already shows the deletion, so this
      // refetch never blocks the UI.
      void fetchHistory(true);
    } catch (e) {
      setDeleteError((e as Error).message);
    } finally {
      setDeletingId(null);
    }
  };

  // refresh=false ("Continue"): the scan's stored ideas, the same
  // three the results page showed. refresh=true ("Choose again"):
  // the user explicitly asked for different ones.
  const handleAddDiy = async (scan: Scan, refresh = false) => {
    setAddDiyId(scan.id);
    setDiyError(null);
    try {
      await openAddDiy(router, scan.id, refresh);
    } catch (e) {
      setDiyError((e as Error).message);
    } finally {
      setAddDiyId(null);
    }
  };

  // "End it" on a pending project: cancel the pending verification.
  // The pending action has 0 points, so nothing is taken back; the
  // scan falls back to its chosen DIY (Incomplete) and can be
  // retried or re-chosen from there.
  const handleEndPending = async (id: string) => {
    setPendingDelete(null);
    await handleDelete('project', id);
  };

  // "End project" on a chosen-but-unfinished DIY: drop the choice
  // (delete the diy_selected action, 0 points) while the scan
  // stays. The scan falls back to no DIY yet, so "Add DIY" offers
  // the stored ideas again.
  const handleEndProject = async (id: string) => {
    setPendingDelete(null);
    await handleDelete('project', id);
  };

  // Retry a failed scan on its stored photo — no re-upload. The
  // retry route answers with the same shape as a fresh scan, so a
  // success opens the results page exactly like one. A failure
  // keeps the row failed with the new error, and the card is
  // refreshed so the message on it is the latest one.
  const handleRetryScan = async (scan: Scan) => {
    setRetryingId(scan.id);
    setRetryError(null);
    try {
      const response = await authedFetch('/api/scan/retry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scanId: scan.id }),
      });
      const result = await readApiJson(response);
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Could not retry this scan');
      }
      const queryParams = new URLSearchParams({
        scanId: result.scanId || scan.id,
        ...(result.errors && result.errors.length > 0 ? {
          errors: JSON.stringify(result.errors),
        } : {}),
        ...(result.visionFallback ? {
          visionFallback: result.visionFallback,
        } : {}),
        // Degraded save (saved, some fields not stored yet):
        // the results page warns instead of implying a full save.
        ...(result.saveWarning ? {
          saveWarning: result.saveWarning,
        } : {}),
      });
      router.push(`/results?${queryParams.toString()}`);
    } catch (e) {
      setRetryError((e as Error).message);
      await fetchHistory();
    } finally {
      setRetryingId(null);
    }
  };

  const handleDeleteAll = async (scope: 'scans' | 'projects') => {
    try {
      const identity = await getCurrentIdentity();
      if (!identity) {
        router.push('/login');
        return;
      }
      setDeletingAll(scope);
      setDeleteError(null);
      const response = await authedFetch('/api/history', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: scope === 'scans' ? 'all-scans' : 'all-projects',
        }),
      });
      const result = await readApiJson(response);
      if (!response.ok) {
        throw new Error(result.error || 'Delete failed');
      }
      setPendingDelete(null);
      applyLocalDelete(scope === 'scans' ? 'all-scans' : 'all-projects', null, result.deletedImpact || 0, deleteTotals(result));
      // Resync the derived totals in the background — the list
      // already shows the deletion, so this never blocks the UI.
      void fetchHistory(true);
    } catch (e) {
      setDeleteError((e as Error).message);
    } finally {
      setDeletingAll(null);
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-green-50 to-emerald-100">
        <div className="animate-spin w-8 h-8 border-4 border-green-500 border-t-transparent rounded-full"></div>
      </div>
    );
  }

  // First load failed and there is nothing to show: say so and offer
  // a retry, instead of the empty "No projects yet" state that used
  // to hide the failure.
  if (loadError && !data) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-green-50 to-emerald-100 flex items-center justify-center p-4">
        <div className="bg-white rounded-3xl shadow-2xl max-w-md w-full p-8 text-center">
          <h1 className="text-xl font-bold text-gray-900 mb-2">Couldn&apos;t load your history</h1>
          <p className="text-gray-600 mb-6">{loadError}</p>
          <button
            onClick={() => fetchHistory()}
            className="w-full bg-gradient-to-r from-green-700 to-emerald-700 hover:from-green-700 hover:to-emerald-800 text-white font-semibold py-3 px-4 rounded-xl transition-all duration-200"
          >
            Try again
          </button>
          <button
            onClick={() => router.push('/dashboard')}
            className="mt-3 w-full bg-white border-2 border-gray-200 hover:border-green-400 text-gray-700 font-semibold py-3 px-4 rounded-xl transition-all duration-200"
          >
            Back to Dashboard
          </button>
        </div>
      </div>
    );
  }

  // Separate projects by status. A chosen-but-not-attempted DIY shows
  // in Projects as Incomplete; a submitted verification lives in its
  // own Pending tab until it completes. A selected/pending row only
  // counts when it is still the scan's latest DIY state — an older
  // choice superseded by a completed or failed attempt is not listed
  // twice.
  const scanDiy = (scanId: string | null) =>
    scanId ? getScanDiyState(scanId, data?.actions || []) : null;
  const selectedProjects = (data?.actions || []).filter(
    (a) => a.action_type === 'diy_selected' && scanDiy(a.scan_id)?.status === 'selected' && scanDiy(a.scan_id)?.selectedAction?.id === a.id
  );
  const pendingProjects = (data?.actions || []).filter(
    (a) => a.action_type === 'diy_pending' && scanDiy(a.scan_id)?.status === 'pending'
  );
  const failedProjects = data?.actions.filter(a => a.action_type === 'diy_failed') || [];
  const completedProjects = data?.actions.filter(a => a.action_type === 'diy_completed') || [];
  const allProjects = [...selectedProjects, ...failedProjects, ...completedProjects].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  );

  // Points at risk when deleting: scores are derived from the
  // actions, so deleting a project — or a scan, which also deletes
  // its linked projects — takes those points off every display.
  // The confirms below must say so before the user taps delete.
  const projectPoints = allProjects.reduce((s, a) => s + (a.impact_score || 0), 0);
  const pointsByScan = new Map<string, number>();
  for (const a of data?.actions || []) {
    if (a.scan_id && (a.impact_score || 0) > 0) {
      pointsByScan.set(a.scan_id, (pointsByScan.get(a.scan_id) || 0) + (a.impact_score || 0));
    }
  }

  // What the delete popup says, built from the row it was opened
  // on: the scan's linked DIY project and points, the project's
  // points, or the all-scans / all-projects totals. Nothing is
  // deleted from the popup's Cancel — only its Yes button runs.
  const deleteModal = (() => {
    if (!pendingDelete) return null;
    const scanName = (id: string) =>
      (data?.scans || []).find((s) => s.id === id)?.product_name || 'this scan';
    switch (pendingDelete.kind) {
      case 'scan': {
        const diy = scanDiy(pendingDelete.id);
        const pts = pointsByScan.get(pendingDelete.id) || 0;
        return {
          lines: [
            `Delete "${scanName(pendingDelete.id)}"?`,
            ...(diy && diy.status !== 'none'
              ? ['This also deletes the linked DIY project.']
              : []),
            ...(pts > 0 ? [`This removes ${pts} pts.`] : []),
            "This can't be undone.",
          ],
          confirmLabel: 'Yes, delete',
          busy: deletingId === pendingDelete.id,
          onConfirm: () => handleDelete('scan', pendingDelete.id),
        };
      }
      case 'project': {
        const action = (data?.actions || []).find((a) => a.id === pendingDelete.id);
        return {
          lines: [
            `Delete "${action?.project_title || 'this project'}"?`,
            ...(action && action.impact_score > 0
              ? [`This project earned +${action.impact_score} pts. Deleting removes them.`]
              : []),
            "This can't be undone.",
          ],
          confirmLabel: 'Yes, delete',
          busy: deletingId === pendingDelete.id,
          onConfirm: () => handleDelete('project', pendingDelete.id),
        };
      }
      case 'all-scans':
        return {
          lines: [
            `Delete all ${data?.scans.length || 0} scans?`,
            'This also deletes their linked DIY projects.',
            ...((data?.totalImpact || 0) > 0 ? [`This removes ${data?.totalImpact} pts.`] : []),
            "This can't be undone.",
          ],
          confirmLabel: 'Yes, delete all',
          busy: deletingAll === 'scans',
          onConfirm: () => handleDeleteAll('scans'),
        };
      case 'all-projects':
        return {
          lines: [
            `Delete all ${allProjects.length} projects?`,
            ...(projectPoints > 0 ? [`This removes ${projectPoints} pts.`] : []),
            "This can't be undone.",
          ],
          confirmLabel: 'Yes, delete all',
          busy: deletingAll === 'projects',
          onConfirm: () => handleDeleteAll('projects'),
        };
      case 'end-pending':
        return {
          lines: [
            'End this pending verification?',
            'The scan falls back to its chosen DIY and can be retried.',
          ],
          confirmLabel: 'Yes, end it',
          busy: deletingId === pendingDelete.id,
          onConfirm: () => handleEndPending(pendingDelete.id),
        };
      case 'end-project': {
        const action = (data?.actions || []).find((a) => a.id === pendingDelete.id);
        return {
          lines: [
            `End "${action?.project_title || 'this project'}"?`,
            'The scan stays in your history — you can pick a DIY for it again later.',
          ],
          confirmLabel: 'Yes, end it',
          busy: deletingId === pendingDelete.id,
          onConfirm: () => handleEndProject(pendingDelete.id),
        };
      }
    }
  })();

  return (
    <div className="min-h-screen bg-gradient-to-br from-green-50 to-emerald-100 pb-6">
      {deleteModal && (
        <ConfirmModal
          title={pendingDelete?.kind === 'end-project' ? 'End this project?' : 'Are you sure you want to delete?'}
          lines={deleteModal.lines}
          confirmLabel={deleteModal.confirmLabel}
          busy={deleteModal.busy}
          onConfirm={deleteModal.onConfirm}
          onCancel={() => setPendingDelete(null)}
        />
      )}
      {/* Header */}
      <header className="bg-white shadow-sm">
        <div className="max-w-md mx-auto px-4 py-4 flex items-center justify-between">
          <div className="flex items-center">
            <button
              onClick={() => router.push('/dashboard')}
              className="flex items-center text-gray-600 hover:text-gray-900"
            >
              <svg className="w-5 h-5 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
              </svg>
              Back
            </button>
            <h1 className="ml-4 font-bold text-gray-900 text-lg">My History</h1>
          </div>
          <button
            onClick={() => fetchHistory()}
            className="p-2 rounded-lg text-gray-500 hover:text-green-700 hover:bg-green-50 transition-colors"
            title="Refresh"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
          </button>
        </div>
      </header>

      {/* Tabs */}
      <div className="max-w-md mx-auto px-4 py-4">
        <div className="flex bg-white rounded-xl p-1 shadow" role="tablist" aria-label="History">
          <button
            id="tab-projects"
            role="tab"
            aria-selected={activeTab === 'projects'}
            aria-controls="panel-projects"
            onClick={() => setActiveTab('projects')}
            className={`flex-1 py-2 px-4 rounded-lg font-medium transition-colors ${
              activeTab === 'projects'
                ? 'bg-green-700 text-white'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            Projects ({totals.totalProjects})
          </button>
          <button
            id="tab-pending"
            role="tab"
            aria-selected={activeTab === 'pending'}
            aria-controls="panel-pending"
            onClick={() => setActiveTab('pending')}
            className={`flex-1 py-2 px-4 rounded-lg font-medium transition-colors ${
              activeTab === 'pending'
                ? 'bg-green-700 text-white'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            Pending ({totals.totalPending})
          </button>
          <button
            id="tab-scans"
            role="tab"
            aria-selected={activeTab === 'scans'}
            aria-controls="panel-scans"
            onClick={() => setActiveTab('scans')}
            className={`flex-1 py-2 px-4 rounded-lg font-medium transition-colors ${
              activeTab === 'scans'
                ? 'bg-green-700 text-white'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            Scans ({totals.totalScans})
          </button>
        </div>
      </div>

      {/* Status Legend */}
      {activeTab === 'projects' && allProjects.length > 0 && (
        <div className="max-w-md mx-auto px-4 mb-4">
          <div className="flex items-center space-x-4 text-sm">
            <div className="flex items-center">
              <span className="w-3 h-3 bg-amber-400 rounded-full mr-2"></span>
              <span className="text-gray-600">Incomplete ({selectedProjects.length})</span>
            </div>
            <div className="flex items-center">
              <span className="w-3 h-3 bg-red-500 rounded-full mr-2"></span>
              <span className="text-gray-600">Failed ({failedProjects.length})</span>
            </div>
            <div className="flex items-center">
              <span className="w-3 h-3 bg-green-500 rounded-full mr-2"></span>
              <span className="text-gray-600">Approved ({completedProjects.length})</span>
            </div>
          </div>
        </div>
      )}

      {/* Content */}
      <main className="max-w-md mx-auto px-4">
        {/* Summary */}
        <div className="mb-6 bg-gradient-to-r from-green-700 to-emerald-700 rounded-xl p-4 text-white">
          <div className="flex items-center justify-between">
            <span>Total Impact Score</span>
            <span className="text-2xl font-bold">{data?.totalImpact || 0}</span>
          </div>
          <p className="text-white text-sm mt-1">From {completedProjects.length} approved projects</p>
        </div>
        {deleteError && (
          <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg">
            <p className="text-sm text-red-600">Could not delete: {deleteError}</p>
          </div>
        )}
        {loadError && data && (
          <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg">
            <p className="text-sm text-red-600">Could not load more history: {loadError}</p>
            <button
              onClick={() => fetchHistory()}
              className="mt-2 text-sm font-semibold text-red-600 underline"
            >
              Reload history
            </button>
          </div>
        )}
        {diyError && (
          <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg">
            <p className="text-sm text-red-600">Could not load DIY ideas: {diyError}</p>
          </div>
        )}
        {retryError && (
          <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg">
            <p className="text-sm text-red-600">Could not retry the scan: {retryError}</p>
          </div>
        )}
        {activeTab === 'scans' && (
          <div className="space-y-3" role="tabpanel" id="panel-scans" aria-labelledby="tab-scans">
            {(data?.scans.length || 0) > 0 && (
              <div className="flex justify-end">
                <button
                  onClick={() => setPendingDelete({ kind: 'all-scans' })}
                  className={deleteButtonClass}
                  title="Delete all scans"
                >
                  {trashIcon}
                  Delete all
                </button>
              </div>
            )}
            {data?.scans.length === 0 ? (
              <div className="bg-white rounded-2xl shadow-lg p-8 text-center">
                <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-4">
                  <svg className="w-8 h-8 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
                  </svg>
                </div>
                <p className="text-gray-500">No scans yet</p>
                <button
                  onClick={() => router.push('/scan')}
                  className="mt-4 text-green-700 font-medium"
                >
                  Scan your first product →
                </button>
              </div>
            ) : (
              data?.scans.map((scan) => {
                // A failed scan renders as its own card, not as a
                // normal scan: the error is what happened, the
                // photo is shown when it was saved, and Retry
                // re-runs the analysis on that photo. No DIY
                // buttons, no CO2 or recyclability figures — none
                // exist for a scan that never ran. When the photo
                // itself wasn't saved there is nothing to retry, so
                // the card sends the user to the scan page instead.
                if (scan.scan_error) {
                  return (
                    <div key={scan.id} className="bg-white rounded-xl shadow-lg p-4 border-l-4 border-red-400">
                      <div className="flex items-start space-x-3">
                        <Thumb src={scan.image_url} fallback={(
                          <div className="w-16 h-16 bg-red-100 rounded-lg flex items-center justify-center">
                            <svg className="w-6 h-6 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                            </svg>
                          </div>
                        )} />
                        <div className="flex-1">
                          <div className="flex items-center space-x-2">
                            <h2 className="font-semibold text-gray-900">Scan failed</h2>
                            <span className="text-xs px-2 py-0.5 rounded-full bg-red-100 text-red-700 shrink-0">
                              Failed
                            </span>
                          </div>
                          <p className="text-sm text-red-600 mt-1">{scan.scan_error}</p>
                          {scan.product_name !== 'Scan failed' && (
                            <p className="text-xs text-gray-500 mt-1">Product: {scan.product_name}</p>
                          )}
                          {!scan.image_url && (
                            <p className="text-xs text-gray-500 mt-1">Photo wasn&apos;t saved with this scan.</p>
                          )}
                        </div>
                        <div className="flex flex-col items-end space-y-2 shrink-0">
                          <span className="text-xs text-gray-500">
                            {new Date(scan.created_at).toLocaleDateString()}
                          </span>
                          <button
                            onClick={() => setPendingDelete({ kind: 'scan', id: scan.id })}
                            className={deleteButtonClass}
                            title="Delete this scan"
                          >
                            {trashIcon}
                            Delete
                          </button>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 mt-3">
                        {scan.image_url ? (
                          <button
                            onClick={() => handleRetryScan(scan)}
                            disabled={retryingId === scan.id}
                            className={primaryButtonClass}
                          >
                            {retryIcon}
                            {retryingId === scan.id ? 'Retrying…' : 'Retry scan'}
                          </button>
                        ) : (
                          <button
                            onClick={() => router.push('/scan')}
                            className={primaryButtonClass}
                          >
                            {uploadIcon}
                            Scan again
                          </button>
                        )}
                      </div>
                    </div>
                  );
                }
                const diy = getScanDiyState(scan.id, data?.actions || []);
                // The scan shows its chosen project, if any — the
                // project page is where the project actions live
                // (Continue to verify, Choose again, End project),
                // not the scan card. A failed attempt's title comes
                // from the failed action; every other chosen state
                // carries it on the selected action.
                const projectTitle = (diy.selectedAction || diy.failedAction)?.project_title || null;
                const projectUrl = projectTitle
                  ? buildProjectUrl({ scanId: scan.id, projectTitle })
                  : null;
                return (
                <div key={scan.id} className="bg-white rounded-xl shadow-lg p-4">
                  <div className="flex items-start space-x-3">
                    <Thumb src={scan.image_url} fallback={(
                      <div className="w-16 h-16 bg-gray-100 rounded-lg flex items-center justify-center">
                        <svg className="w-6 h-6 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
                        </svg>
                      </div>
                    )} />
                    <div className="flex-1">
                      <div className="flex items-center space-x-2">
                        <h2 className="font-semibold text-gray-900">{displayScanName(scan.product_name, scanPackagingType(scan.id))}</h2>
                        <span className={`text-xs px-2 py-0.5 rounded-full shrink-0 ${
                          diy.status === 'completed'
                            ? 'bg-green-100 text-green-700'
                            : diy.status === 'failed'
                            ? 'bg-red-100 text-red-700'
                            : diy.status === 'pending' || diy.status === 'selected'
                            ? 'bg-amber-100 text-amber-700'
                            : 'bg-gray-100 text-gray-600'
                        }`}>
                          {diy.status === 'completed'
                            ? 'DIY Completed'
                            : diy.status === 'failed'
                            ? 'DIY Failed'
                            : diy.status === 'pending' || diy.status === 'selected'
                            ? 'DIY Incomplete'
                            : 'DIY Unselected'}
                        </span>
                      </div>
                      <p className="text-sm text-gray-500 capitalize">{scan.materials?.join(', ') || 'Unknown materials'}</p>
                      {scanSourceLabel(scan.scan_source) && (
                        <span className="inline-block mt-1 text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-700">
                          {scanSourceLabel(scan.scan_source)}
                        </span>
                      )}
                      <div className="flex items-center mt-2 space-x-3">
                        {scan.carbon_footprint !== null && (
                          <span className="text-xs bg-green-100 text-green-700 px-2 py-1 rounded">
                            {scan.carbon_footprint.toFixed(2)} kg CO₂
                          </span>
                        )}
                        {scan.recyclability_score !== null && (
                          <span className="text-xs bg-blue-100 text-blue-700 px-2 py-1 rounded">
                            {scan.recyclability_score}% recyclable
                          </span>
                        )}
                      </div>
                      {projectTitle && projectUrl && (
                        <p className="text-sm mt-2">
                          <button
                            onClick={() => router.push(projectUrl)}
                            className="font-medium text-green-700 hover:text-green-800"
                          >
                            Project: {projectTitle}
                          </button>
                        </p>
                      )}
                      {!scan.image_url && (
                        <p className="text-xs text-gray-500 mt-2">Photo wasn&apos;t saved with this scan.</p>
                      )}
                    </div>
                    <div className="flex flex-col items-end space-y-2 shrink-0">
                      <span className="text-xs text-gray-500">
                        {new Date(scan.created_at).toLocaleDateString()}
                      </span>
                      <button
                        onClick={() => setPendingDelete({ kind: 'scan', id: scan.id })}
                        className={deleteButtonClass}
                        title="Delete this scan"
                      >
                        {trashIcon}
                        Delete
                      </button>
                    </div>
                  </div>
                  {/* The scan card carries no project actions: a
                      chosen scan shows its project above (the project
                      page holds Continue, Choose again and End
                      project). Only an unchosen scan gets an action —
                      Continue opens its stored ideas to pick one. */}
                  {diy.status === 'none' && (
                    <div className="flex flex-wrap items-center gap-3 mt-3">
                      <button
                        onClick={() => handleAddDiy(scan)}
                        disabled={addDiyId === scan.id}
                        className={primaryButtonClass}
                      >
                        {plusIcon}
                        {addDiyId === scan.id ? 'Loading ideas…' : 'Continue'}
                      </button>
                    </div>
                  )}
                </div>
                );
              })
            )}
            {hasMoreScans && (
              <button
                onClick={loadMoreScans}
                disabled={isLoadingMore === 'scans'}
                className={loadMoreButtonClass}
              >
                {isLoadingMore === 'scans' ? 'Loading…' : (<>{chevronDownIcon} Load more scans</>)}
              </button>
            )}
          </div>
        )}

        {activeTab === 'projects' && (
          <div className="space-y-3" role="tabpanel" id="panel-projects" aria-labelledby="tab-projects">
            {allProjects.length > 0 && (
              <div className="flex justify-end">
                <button
                  onClick={() => setPendingDelete({ kind: 'all-projects' })}
                  className={deleteButtonClass}
                  title="Delete all projects"
                >
                  {trashIcon}
                  Delete all
                </button>
              </div>
            )}
            {allProjects.length === 0 ? (
              <div className="bg-white rounded-2xl shadow-lg p-8 text-center">
                <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-4">
                  <svg className="w-8 h-8 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
                  </svg>
                </div>
                <p className="text-gray-500">No projects yet</p>
                <p className="text-gray-500 text-sm mt-2">Complete a DIY project to see it here</p>
                <button
                  onClick={() => router.push('/scan')}
                  className="mt-4 text-green-700 font-medium"
                >
                  Start your first project →
                </button>
              </div>
            ) : (
              allProjects.map((action) => {
                const isSelected = action.action_type === 'diy_selected';
                const isFailed = action.action_type === 'diy_failed';
                // What was uploaded: the project title saved at
                // verification time, or the scanned product it came
                // from. Older rows have neither, so they keep the
                // generic title.
                const linkedScan = action.scan_id
                  ? data?.scans.find((s) => s.id === action.scan_id)
                  : undefined;
                const projectName = action.project_title || (linkedScan ? displayScanName(linkedScan.product_name, scanPackagingType(linkedScan.id)) : 'DIY Project');
                // Resume verification with this row's chosen idea (the
                // selected action for the scan carries the packaging
                // type and CO2 estimate).
                const diy = action.scan_id ? getScanDiyState(action.scan_id, data?.actions || []) : null;
                const resumeUrl = action.scan_id ? buildVerifyUrl({
                  scanId: action.scan_id,
                  projectTitle: action.project_title || diy?.selectedAction?.project_title || linkedScan?.product_name || 'DIY Project',
                  packagingType: diy?.selectedAction?.packaging_type,
                  estimatedCo2Saved: diy?.selectedAction?.estimated_co2_saved,
                }) : '';
                return (
                  <div key={action.id} className={`bg-white rounded-xl shadow-lg p-4 border-l-4 ${
                    isFailed ? 'border-red-400' : isSelected ? 'border-amber-400' : 'border-green-500'
                  }`}>
                    <div className="flex items-start space-x-3">
                      <Thumb src={action.image_url} fallback={(
                        <div className={`w-16 h-16 rounded-lg flex items-center justify-center ${
                          isFailed ? 'bg-red-100' : isSelected ? 'bg-amber-100' : 'bg-green-100'
                        }`}>
                          {isFailed ? (
                            <svg className="w-6 h-6 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                            </svg>
                          ) : isSelected ? (
                            <svg className="w-6 h-6 text-amber-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                            </svg>
                          ) : (
                            <svg className="w-6 h-6 text-green-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                            </svg>
                          )}
                        </div>
                      )} />
                      <div className="flex-1">
                        <div className="flex items-center space-x-2">
                          <h2 className="font-semibold text-gray-900">{projectName}</h2>
                          <span className={`text-xs px-2 py-0.5 rounded-full ${
                            isFailed
                              ? 'bg-red-100 text-red-700'
                              : isSelected
                              ? 'bg-amber-100 text-amber-700'
                              : 'bg-green-100 text-green-700'
                          }`}>
                            {isFailed ? 'Failed' : isSelected ? 'DIY Incomplete' : 'Verified completion'}
                          </span>
                        </div>
                        <p className="text-sm text-gray-500">
                          {new Date(action.created_at).toLocaleDateString()}
                        </p>
                        {action.project_title && linkedScan && (
                          <p className="text-xs text-gray-500 mt-1">
                            From scan: {displayScanName(linkedScan.product_name, scanPackagingType(linkedScan.id))}
                          </p>
                        )}
                        {!action.image_url && (
                          <p className="text-xs text-gray-500 mt-1">Photo wasn&apos;t saved with this project.</p>
                        )}
                        {isFailed && (
                          <p className="text-xs text-red-600 mt-1">
                            {action.feedback
                              ? `Not approved: ${action.feedback}`
                              : 'Not a completed project — no points earned'}
                          </p>
                        )}
                        {isSelected && (
                          <p className="text-xs text-amber-700 mt-1">
                            DIY chosen — upload a photo to complete it
                          </p>
                        )}
                        {!isFailed && !isSelected && action.feedback && (
                          <p className="text-xs text-gray-500 mt-1">{action.feedback}</p>
                        )}
                        {!isFailed && !isSelected && action.estimated_co2_saved != null && (
                          <p className="text-xs text-gray-500 mt-1">
                            Estimated saving approx. {action.estimated_co2_saved} kg CO₂e — the
                            completion is verified, the saving is an estimate.
                          </p>
                        )}
                      </div>
                      {!isSelected && !isFailed && action.impact_score > 0 && (
                        <span className="text-green-700 font-bold">+{action.impact_score} pts</span>
                      )}
                    </div>
                    {/* Buttons wrap like the Scans tab row: on a
                        narrow screen Continue + Choose again + End
                        project are wider than the card, and without
                        wrapping the row spills off the right edge and
                        the last button needs a sideways scroll. */}
                    <div className="flex flex-wrap items-center justify-between gap-3 mt-3">
                      <span className="flex flex-wrap items-center gap-3 text-xs">
                        {isSelected && (
                          <button
                            onClick={() => router.push(resumeUrl)}
                            className={primaryButtonClass}
                          >
                            {uploadIcon}
                            Continue
                          </button>
                        )}
                        {isFailed && (
                          <button
                            onClick={() => router.push(resumeUrl)}
                            className={primaryButtonClass}
                          >
                            {retryIcon}
                            Try again
                          </button>
                        )}
                        {/* Re-choose only while a choice is live but
                            unsubmitted: on a completed scan the verify
                            route 409s (points already awarded), and on
                            a pending one a new choice would orphan the
                            submitted verification from the Pending tab. */}
                        {linkedScan && (diy?.status === 'selected' || diy?.status === 'failed') && (
                          <button
                            onClick={() => handleAddDiy(linkedScan, true)}
                            disabled={addDiyId === linkedScan.id}
                            className={secondaryButtonClass}
                          >
                            {addDiyId === linkedScan.id ? 'Loading…' : (<>{swapIcon} Choose again</>)}
                          </button>
                        )}
                      </span>
                      {isSelected ? (
                        <button
                          onClick={() => setPendingDelete({ kind: 'end-project', id: action.id })}
                          className={deleteButtonClass}
                          title="End this project — the scan stays"
                        >
                          {xIcon}
                          End project
                        </button>
                      ) : (
                        <button
                          onClick={() => setPendingDelete({ kind: 'project', id: action.id })}
                          className={deleteButtonClass}
                          title="Delete this project"
                        >
                          {trashIcon}
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
            {hasMoreActions && (
              <button
                onClick={loadMoreActions}
                disabled={isLoadingMore === 'actions'}
                className={loadMoreButtonClass}
              >
                {isLoadingMore === 'actions' ? 'Loading…' : (<>{chevronDownIcon} Load more</>)}
              </button>
            )}
          </div>
        )}

        {activeTab === 'pending' && (
          <div className="space-y-3" role="tabpanel" id="panel-pending" aria-labelledby="tab-pending">
            {pendingProjects.length === 0 ? (
              <div className="bg-white rounded-2xl shadow-lg p-8 text-center">
                <p className="text-gray-500">No pending projects</p>
                <p className="text-gray-500 text-sm mt-2">Verifications waiting for a confident result show up here until they complete</p>
              </div>
            ) : (
              pendingProjects.map((action) => {
                const linkedScan = action.scan_id
                  ? data?.scans.find((s) => s.id === action.scan_id)
                  : undefined;
                const projectName = action.project_title || (linkedScan ? displayScanName(linkedScan.product_name, scanPackagingType(linkedScan.id)) : 'DIY Project');
                const diy = action.scan_id ? getScanDiyState(action.scan_id, data?.actions || []) : null;
                const resumeUrl = action.scan_id ? buildVerifyUrl({
                  scanId: action.scan_id,
                  projectTitle: projectName,
                  packagingType: diy?.selectedAction?.packaging_type,
                  estimatedCo2Saved: diy?.selectedAction?.estimated_co2_saved,
                }) : '';
                return (
                  <div key={action.id} className="bg-white rounded-xl shadow-lg p-4 border-l-4 border-amber-400">
                    <div className="flex items-center space-x-2">
                      <h2 className="font-semibold text-gray-900">{projectName}</h2>
                      <span className="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-700">Pending</span>
                    </div>
                    <p className="text-sm text-gray-500 mt-1">
                      {new Date(action.created_at).toLocaleDateString()}
                    </p>
                    {linkedScan && (
                      <p className="text-xs text-gray-500 mt-1">
                        From scan: {displayScanName(linkedScan.product_name, scanPackagingType(linkedScan.id))}
                      </p>
                    )}
                    <p className="text-xs text-amber-700 mt-1">
                      {action.feedback
                        ? action.feedback
                        : 'Awaiting verification (need 85%+ confidence)'}
                    </p>
                    <div className="flex items-center space-x-3 mt-3 text-xs">
                      <button
                        onClick={() => router.push(resumeUrl)}
                        className={primaryButtonClass}
                      >
                        {uploadIcon}
                        Upload again
                      </button>
                      {linkedScan && (
                        <button
                          onClick={() => handleAddDiy(linkedScan, true)}
                          disabled={addDiyId === linkedScan.id}
                          className={secondaryButtonClass}
                        >
                          {addDiyId === linkedScan.id ? 'Loading…' : (<>{swapIcon} Choose again</>)}
                        </button>
                      )}
                      <button
                        onClick={() => setPendingDelete({ kind: 'end-pending', id: action.id })}
                        className={deleteButtonClass}
                      >
                        {xIcon}
                        End it
                      </button>
                    </div>
                  </div>
                );
              })
            )}
            {hasMoreActions && (
              <button
                onClick={loadMoreActions}
                disabled={isLoadingMore === 'actions'}
                className={loadMoreButtonClass}
              >
                {isLoadingMore === 'actions' ? 'Loading…' : (<>{chevronDownIcon} Load more</>)}
              </button>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
