/**
 * Dashboard Page
 * 
 * Main hub with two options: Scan Products and View History
 */

'use client';

import { useState, useEffect, useCallback, useRef, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import {
  getCurrentIdentity,
  authedFetch,
  readAnonSession,
  clearAnonSession,
  type AnonSession,
  readApiJson,
} from '@/lib/auth/client-auth';
import LeafLogo from '@/components/LeafLogo';
import UserMenu from '@/components/UserMenu';
import ConfirmModal from '@/components/ConfirmModal';
import {
  deleteButtonClass,
  primaryButtonClass,
  secondaryButtonClass,
  uploadIcon,
  swapIcon,
  plusIcon,
  xIcon,
  playIcon,
} from '@/components/action-buttons';
import {
  getScanDiyState,
  buildVerifyUrl,
  buildProjectUrl,
  displayScanName,
  openAddDiy,
  type DiyActionLike,
  type DiyScanLike,
} from '@/lib/diy-continue';

interface UserData {
  id: string;
  email: string;
  name: string | null;
  avatar: string | null;
  hasCustomAvatar: boolean;
  sustainability_score: number;
  isAnonymous: boolean;
}

interface LeaderboardEntry {
  rank: number;
  id: string;
  name: string | null;
  avatar: string | null;
  sustainability_score: number;
}

// A guest with no custom name is not on the leaderboard (see GET
// /api/leaderboard): null, empty, or the 'Guest' placeholder.
function hasCustomName(name: string | null): boolean {
  const trimmed = (name || '').trim().toLowerCase();
  return trimmed !== '' && trimmed !== 'guest';
}


interface DashboardStats {
  totalScans: number;
  completedProjects: number;
  totalImpact: number;
  // Deprecated unsourced per-scan multipliers: now null.
  estimatedWaterSaved: number | null;
  estimatedPlasticDiverted: number | null;
  // Estimated saving attached to verified completions only,
  // deduped per scan (server analytics; see lib/analytics.ts).
  verifiedEstimatedCo2Kg?: number;
  materialBreakdown?: { material: string; scans: number; sharePercent: number }[];
  analyticsIncomplete?: boolean;
}

// Rows from GET /api/history (the same rows History shows). Only
// the fields analytics, badges, and export use are typed; image
// URLs are deliberately left out so exports never carry signed
// photo links.
interface HistoryScan {
  id: string;
  product_name: string;
  materials: string[] | null;
  carbon_footprint: number | null;
  recyclability_score: number | null;
  corrected_weight_kg?: number | null;
  corrected_material_breakdown?: { material: string; percentage: number }[] | null;
  created_at: string;
}

interface HistoryAction {
  id: string;
  scan_id: string | null;
  action_type: string;
  impact_score: number | null;
  project_title?: string | null;
  packaging_type?: string | null;
  estimated_co2_saved?: number | null;
  created_at: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function inWindow(iso: string, from: number, to: number): boolean {
  const time = new Date(iso).getTime();
  return Number.isFinite(time) && time >= from && time < to;
}

// One bar of the activity chart: scans and finished projects in a
// day (weekly view) or a calendar month (monthly view).
interface ActivityBucket {
  label: string;
  scans: number;
  completed: number;
}

function activityBuckets(
  scans: HistoryScan[],
  actions: HistoryAction[],
  view: 'week' | 'month',
  now: number,
): ActivityBucket[] {
  const completed = actions.filter((a) => a.action_type === 'diy_completed');
  const count = (rows: { created_at: string }[], from: number, to: number) =>
    rows.filter((row) => inWindow(row.created_at, from, to)).length;
  if (view === 'week') {
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    return Array.from({ length: 7 }, (_, i) => {
      const from = today.getTime() - (6 - i) * DAY_MS;
      return {
        label: new Date(from).toLocaleDateString(undefined, { weekday: 'narrow' }),
        scans: count(scans, from, from + DAY_MS),
        completed: count(completed, from, from + DAY_MS),
      };
    });
  }
  const thisMonth = new Date(now);
  thisMonth.setDate(1);
  thisMonth.setHours(0, 0, 0, 0);
  return Array.from({ length: 6 }, (_, i) => {
    const from = new Date(thisMonth.getFullYear(), thisMonth.getMonth() - (5 - i), 1);
    const to = new Date(from.getFullYear(), from.getMonth() + 1, 1);
    return {
      label: from.toLocaleDateString(undefined, { month: 'short' }),
      scans: count(scans, from.getTime(), to.getTime()),
      completed: count(completed, from.getTime(), to.getTime()),
    };
  });
}

interface Badge {
  label: string;
  detail: string;
  earned: boolean;
}

// Badges are read off numbers the dashboard already has (totals
// plus the history rows) — nothing new is stored.
function badgesFor(
  stats: DashboardStats | null,
  scans: HistoryScan[],
  actions: HistoryAction[],
  score: number,
): Badge[] {
  const totalScans = stats?.totalScans ?? scans.length;
  const completed =
    stats?.completedProjects ??
    actions.filter((a) => a.action_type === 'diy_completed').length;
  const materials = new Set(
    scans.flatMap((scan) => (scan.materials ?? []).map((m) => m.trim().toLowerCase())),
  );
  materials.delete('');
  const defs: { label: string; value: number; target: number; unit: string }[] = [
    { label: 'First scan', value: totalScans, target: 1, unit: 'scans' },
    { label: 'Scanner', value: totalScans, target: 10, unit: 'scans' },
    { label: 'Packaging pro', value: totalScans, target: 25, unit: 'scans' },
    { label: 'First project', value: completed, target: 1, unit: 'projects finished' },
    { label: 'Maker', value: completed, target: 5, unit: 'projects finished' },
    { label: 'Upcycler', value: completed, target: 10, unit: 'projects finished' },
    { label: '50 points', value: score, target: 50, unit: 'points' },
    { label: '100 points', value: score, target: 100, unit: 'points' },
    { label: 'Material explorer', value: materials.size, target: 5, unit: 'materials seen' },
  ];
  return defs.map((def) => ({
    label: def.label,
    detail: `${Math.min(def.value, def.target)}/${def.target} ${def.unit}`,
    earned: def.value >= def.target,
  }));
}

function downloadFile(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function csvCell(value: string | number | null | undefined): string {
  const text = value == null ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export default function DashboardPage() {
  const router = useRouter();
  const [user, setUser] = useState<UserData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[] | null>(null);
  const [leaderboardError, setLeaderboardError] = useState(false);
  const [continueData, setContinueData] = useState<{ scans: DiyScanLike[]; actions: DiyActionLike[] } | null>(null);
  const [addDiyId, setAddDiyId] = useState<string | null>(null);
  const [diyError, setDiyError] = useState<string | null>(null);
  // Ending a chosen-but-unfinished DIY from Continue: the same
  // confirm popup as History, then the choice is dropped (the scan
  // stays, "Add DIY" offers it again).
  const [pendingEnd, setPendingEnd] = useState<{ id: string; title: string } | null>(null);
  const [endingId, setEndingId] = useState<string | null>(null);
  const [endError, setEndError] = useState<string | null>(null);
  // This guest's own daily use, from the dashboard API (guests
  // only): scans and verifications are separate caps of 2 each.
  const [guestUsage, setGuestUsage] = useState<{ scans: number; verifications: number; scanCap?: number; verifyCap?: number } | null>(null);
  const [guestPoolExhausted, setGuestPoolExhausted] = useState(false);
  // DIY idea refreshes used today, from the dashboard API (both
  // guests and signed-in users): 10/day for guests, 30/day
  // signed-in. Shown so the cap is visible before the DIY tab
  // refuses a refresh, instead of only in its error.
  const [refreshUsage, setRefreshUsage] = useState<{ used: number; cap: number } | null>(null);
  // A leftover guest session in this browser while signed in with
  // Google — the callback normally moves it, this is the retry.
  const [leftoverGuest, setLeftoverGuest] = useState<AnonSession | null>(null);
  const [isMigrating, setIsMigrating] = useState(false);
  const [migrateError, setMigrateError] = useState<string | null>(null);
  const [migrated, setMigrated] = useState(false);
  // Asks the header menu to open its edit-profile form (the
  // leaderboard-name nudge below). A counter, so tapping the nudge
  // twice still re-opens it.
  const [editProfileRequest, setEditProfileRequest] = useState(0);
  // Totals from the dashboard API (it always sent them; the page
  // used to drop them) and the signed-in verification allowance,
  // which only the verify page showed before.
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [verifyUsage, setVerifyUsage] = useState<{ used: number; cap: number } | null>(null);
  // Signed-in scan allowance from server usage_attempts (not
  // scans saved today, which deletes/retries move).
  const [scanUsage, setScanUsage] = useState<{ used: number; cap: number } | null>(null);
  const [leaderboardPeriod, setLeaderboardPeriod] = useState<'all' | 'week' | 'month'>('all');
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState<string | null>(null);
  // History rows for analytics, badges, and export, paged from the
  // existing /api/history (50 a page, up to 200 of each). Null
  // until loaded; analytics then falls back to the dashboard's
  // recent rows, so a failed history fetch never breaks the page.
  const [historyData, setHistoryData] = useState<{
    scans: HistoryScan[];
    actions: HistoryAction[];
    truncated: boolean;
    totalScans: number;
    totalActions: number;
  } | null>(null);
  const [activityView, setActivityView] = useState<'week' | 'month'>('week');
  // Leaderboard opt-out. There is no server field for this yet, so
  // the choice is saved in this browser (hiding your own row here)
  // and offered to the profile API in case it gains the field;
  // the note under the toggle says which of the two happened.
  // Browser-only value: read through useSyncExternalStore so the
  // server render (off) hydrates cleanly and the stored choice
  // applies without a setState-in-effect cascade. Toggling writes
  // localStorage and an override that wins for this visit.
  const storedOptOut = useSyncExternalStore(
    () => () => {},
    () => {
      try {
        return localStorage.getItem('ecovate-leaderboard-opt-out') === '1';
      } catch {
        return false;
      }
    },
    () => false,
  );
  const [optOutOverride, setLeaderboardOptOut] = useState<boolean | null>(null);
  const leaderboardOptOut = optOutOverride ?? storedOptOut;
  const [optOutNote, setOptOutNote] = useState<string | null>(null);
  const [optOutBusy, setOptOutBusy] = useState(false);
  // Analytics "now", stamped when data loads (render stays pure).
  const [now, setNow] = useState(0);

  // The signed-in user's own leaderboard row, so their rank stays
  // visible even when the list scrolls past it.
  const myEntry =
    leaderboard !== null && user !== null
      ? leaderboard.find((entry) => entry.id === user.id) ?? null
      : null;

  const checkAuth = useCallback(async () => {
    try {
      // Google users and guests both land here.
      const identity = await getCurrentIdentity();
      if (!identity) {
        router.push('/login');
        return;
      }
      setUser({
        id: identity.id,
        email: identity.email || '',
        name: identity.name,
        avatar: identity.avatar,
        hasCustomAvatar: identity.hasCustomAvatar ?? false,
        sustainability_score: 0,
        isAnonymous: identity.isAnonymous,
      });
      // A Google user with a guest session still in this browser:
      // the callback normally moves it, this is the retry.
      if (!identity.isAnonymous) setLeftoverGuest(readAnonSession());
      
      // Dashboard data and the leaderboard are independent: fetch
      // both at once instead of one after the other, so a cold start
      // is only paid once. Each half keeps its own error handling —
      // the page never breaks because the bonus section failed, and
      // each half still updates as soon as its own call resolves.
      const dashboardTask = (async () => {
        try {
          const response = await authedFetch('/api/dashboard', {
            method: 'POST',
          });
          const data = await readApiJson(response);
          if (data.guestUsage) setGuestUsage(data.guestUsage);
          if (typeof data.guestPoolExhausted === 'boolean') setGuestPoolExhausted(data.guestPoolExhausted);
          if (data.refreshUsage) setRefreshUsage(data.refreshUsage);
          if (data.stats) setStats(data.stats);
          if (data.verifyUsage) setVerifyUsage(data.verifyUsage);
          if (data.scanUsage) setScanUsage(data.scanUsage);
          if (data.profile) {
            setUser(prev => prev ? { ...prev, sustainability_score: data.profile.sustainability_score || 0 } : null);
          }
          if (Array.isArray(data.recentScans) && Array.isArray(data.recentActions)) {
            setContinueData({ scans: data.recentScans, actions: data.recentActions });
          }
        } catch (e) {
          console.error('Failed to fetch dashboard data:', e);
        }
      })();
      const leaderboardTask = (async () => {
        try {
          const leaderboardResponse = await fetch('/api/leaderboard');
          const leaderboardData = await readApiJson(leaderboardResponse);
          if (leaderboardResponse.ok && leaderboardData.success && Array.isArray(leaderboardData.leaderboard)) {
            // The API returns the top 20; the list below shows the top
            // five and scrolls the rest.
            setLeaderboard(leaderboardData.leaderboard);
          } else {
            setLeaderboardError(true);
          }
        } catch (e) {
          console.error('Failed to fetch leaderboard:', e);
          setLeaderboardError(true);
        }
      })();
      const historyTask = (async () => {
        try {
          const pageSize = 50;
          const maxRows = 200;
          const fetchPage = async (scanOffset: number, actionOffset: number) => {
            const response = await authedFetch(
              `/api/history?limit=${pageSize}&scanOffset=${scanOffset}&actionOffset=${actionOffset}`,
            );
            const data = await readApiJson(response);
            if (!response.ok || !data.success) throw new Error('history unavailable');
            return data;
          };
          const first = await fetchPage(0, 0);
          const scans: HistoryScan[] = Array.isArray(first.scans) ? first.scans : [];
          const actions: HistoryAction[] = Array.isArray(first.actions) ? first.actions : [];
          const totalScans = typeof first.totalScans === 'number' ? first.totalScans : scans.length;
          const totalActions = typeof first.totalActions === 'number' ? first.totalActions : actions.length;
          const extraPages: Promise<void>[] = [];
          for (let offset = pageSize; offset < Math.min(totalScans, maxRows); offset += pageSize) {
            extraPages.push(
              fetchPage(offset, 0).then((data) => {
                if (Array.isArray(data.scans)) scans.push(...data.scans);
              }),
            );
          }
          for (let offset = pageSize; offset < Math.min(totalActions, maxRows); offset += pageSize) {
            extraPages.push(
              fetchPage(0, offset).then((data) => {
                if (Array.isArray(data.actions)) actions.push(...data.actions);
              }),
            );
          }
          await Promise.allSettled(extraPages);
          // Pages land in any order, and a scan added mid-fetch can
          // repeat a row across pages: dedupe by id, newest first.
          const dedupe = <T extends { id: string; created_at: string }>(rows: T[]): T[] =>
            [...new Map(rows.map((row) => [row.id, row])).values()].sort(
              (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
            );
          const dedupedScans = dedupe(scans);
          const dedupedActions = dedupe(actions);
          setHistoryData({
            scans: dedupedScans,
            actions: dedupedActions,
            truncated: totalScans > dedupedScans.length || totalActions > dedupedActions.length,
            totalScans,
            totalActions,
          });
        } catch {
          // Analytics falls back to the dashboard's recent rows.
        }
      })();
      await Promise.allSettled([dashboardTask, leaderboardTask, historyTask]);
    } catch {
      router.push('/login');
    } finally {
      setNow(Date.now());
      setIsLoading(false);
    }
  }, [router]);

  // Mount-only load: the ref pins the first checkAuth (its
  // setters/router are stable), so the effect runs once; later
  // refreshes call checkAuth directly from handlers.
  const initialLoadRef = useRef(checkAuth);
  useEffect(() => {
    void initialLoadRef.current();
  }, []);

  // Retry moving a leftover guest session onto this Google account
  // (the callback normally does it; this covers a failed attempt).
  const handleMigrateGuest = async () => {
    if (!leftoverGuest) return;
    setIsMigrating(true);
    setMigrateError(null);
    try {
      const response = await authedFetch('/api/migrate-guest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guestToken: leftoverGuest.token }),
      });
      const result = await readApiJson(response);
      if (!response.ok) throw new Error(result.error || 'Could not move the guest history');
      clearAnonSession();
      setLeftoverGuest(null);
      setMigrated(true);
      await checkAuth();
    } catch (e) {
      setMigrateError((e as Error).message);
    } finally {
      setIsMigrating(false);
    }
  };

  // refresh=false ("Add DIY"): the scan's stored ideas, the same
  // three the results page showed. refresh=true ("Choose again"):
  // the user explicitly asked for different ones.
  const handleAddDiy = async (scan: DiyScanLike, refresh = false) => {
    if (!user?.id) {
      setDiyError('Please log in again');
      return;
    }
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

  // "End project" on a chosen-but-unfinished DIY: drop the choice
  // (delete the diy_selected action, 0 points) while the scan
  // stays. Same call History uses; refresh so the card leaves
  // Continue and the scan comes back as "Add DIY".
  const handleEndProject = async () => {
    if (!pendingEnd) return;
    setEndingId(pendingEnd.id);
    setEndError(null);
    try {
      const response = await authedFetch('/api/history', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'project', id: pendingEnd.id }),
      });
      const result = await readApiJson(response);
      if (!response.ok) throw new Error(result.error || 'Could not end this project');
      setPendingEnd(null);
      await checkAuth();
    } catch (e) {
      setEndError((e as Error).message);
    } finally {
      setEndingId(null);
    }
  };

  // Rows analytics/badges/export read: the paged history when it
  // loaded, else the dashboard's recent rows (10 scans, 20
  // actions) so the sections still show something honest.
  const analyticsScans: HistoryScan[] =
    historyData?.scans ??
    ((continueData?.scans ?? []) as unknown as HistoryScan[]);
  const analyticsActions: HistoryAction[] =
    historyData?.actions ??
    ((continueData?.actions ?? []) as unknown as HistoryAction[]);
  const periodDays = activityView === 'week' ? 7 : 30;
  const period = (from: number, to: number) => ({
    scans: analyticsScans.filter((row) => inWindow(row.created_at, from, to)).length,
    completed: analyticsActions.filter(
      (row) => row.action_type === 'diy_completed' && inWindow(row.created_at, from, to),
    ).length,
    points: analyticsActions
      .filter((row) => inWindow(row.created_at, from, to))
      .reduce((sum, row) => sum + (row.impact_score || 0), 0),
  });
  const thisPeriod = period(now - periodDays * DAY_MS, now + DAY_MS);
  const lastPeriod = period(now - 2 * periodDays * DAY_MS, now - periodDays * DAY_MS);
  const buckets = activityBuckets(analyticsScans, analyticsActions, activityView, now);
  const bucketMax = Math.max(1, ...buckets.map((bucket) => Math.max(bucket.scans, bucket.completed)));
  const badges = badgesFor(stats, analyticsScans, analyticsActions, user?.sustainability_score || 0);

  // Full export: page through ALL of /api/history (50 a page)
  // until the server totals are reached — the analytics rows
  // above are capped at 200 and must never silently become
  // "your history". If any page fails or rows are missing,
  // the download is labelled incomplete in the UI note and in
  // the JSON metadata, with exported/total counts.
  const exportHistory = async (format: 'csv' | 'json') => {
    if (exporting) return;
    setExporting(true);
    setExportNote(null);
    try {
      const pageSize = 50;
      const fetchPage = async (scanOffset: number, actionOffset: number) => {
        const response = await authedFetch(
          `/api/history?limit=${pageSize}&scanOffset=${scanOffset}&actionOffset=${actionOffset}`,
        );
        const data = await readApiJson(response);
        if (!response.ok || !data.success) throw new Error('history unavailable');
        return data;
      };
      const first = await fetchPage(0, 0);
      const totalScans = typeof first.totalScans === 'number' ? first.totalScans : 0;
      const totalActions = typeof first.totalActions === 'number' ? first.totalActions : 0;
      const scans: HistoryScan[] = Array.isArray(first.scans) ? [...first.scans] : [];
      const actions: HistoryAction[] = Array.isArray(first.actions) ? [...first.actions] : [];
      let failedPages = 0;
      const jobs: Promise<void>[] = [];
      for (let offset = pageSize; offset < totalScans; offset += pageSize) {
        jobs.push(
          fetchPage(offset, 0)
            .then((data) => { if (Array.isArray(data.scans)) scans.push(...data.scans); })
            .catch(() => { failedPages += 1; }),
        );
      }
      for (let offset = pageSize; offset < totalActions; offset += pageSize) {
        jobs.push(
          fetchPage(0, offset)
            .then((data) => { if (Array.isArray(data.actions)) actions.push(...data.actions); })
            .catch(() => { failedPages += 1; }),
        );
      }
      await Promise.all(jobs);
      const dedupe = <T extends { id: string; created_at: string }>(rows: T[]): T[] =>
        [...new Map(rows.map((row) => [row.id, row])).values()].sort(
          (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
        );
      const exportScans = dedupe(scans);
      const exportActions = dedupe(actions);
      const complete =
        failedPages === 0 &&
        exportScans.length >= totalScans &&
        exportActions.length >= totalActions;
      const stamp = new Date().toISOString().slice(0, 10);
      if (format === 'json') {
        downloadFile(
          `ecovate-history-${stamp}.json`,
          JSON.stringify(
            {
              exportedAt: new Date().toISOString(),
              complete,
              exportedScans: exportScans.length,
              totalScans,
              exportedActions: exportActions.length,
              totalActions,
              score: user?.sustainability_score || 0,
              stats,
              scans: exportScans.map((scan) => ({
                id: scan.id,
                product_name: scan.product_name,
                materials: scan.materials,
                carbon_footprint: scan.carbon_footprint,
                recyclability_score: scan.recyclability_score,
                corrected_weight_kg: scan.corrected_weight_kg ?? null,
                corrected_material_breakdown: scan.corrected_material_breakdown ?? null,
                created_at: scan.created_at,
              })),
              actions: exportActions.map((action) => ({
                id: action.id,
                scan_id: action.scan_id,
                action_type: action.action_type,
                project_title: action.project_title ?? null,
                packaging_type: action.packaging_type ?? null,
                impact_score: action.impact_score,
                // Estimated saving; verified only when
                // action_type is diy_completed.
                estimated_co2_saved: action.estimated_co2_saved ?? null,
                created_at: action.created_at,
              })),
            },
            null,
            2,
          ),
          'application/json',
        );
      } else {
        const lines = [
          'date,type,name,materials,action,points,recyclability_score,carbon_footprint,estimated_co2_saved',
          ...exportScans.map((scan) =>
            [
              scan.created_at,
              'scan',
              scan.product_name,
              (scan.materials ?? []).join('; '),
              '',
              '',
              scan.recyclability_score,
              scan.carbon_footprint,
              '',
            ]
              .map(csvCell)
              .join(','),
          ),
          ...exportActions.map((action) =>
            [
              action.created_at,
              'action',
              action.project_title ?? '',
              action.packaging_type ?? '',
              action.action_type,
              action.impact_score,
              '',
              '',
              action.estimated_co2_saved ?? '',
            ]
              .map(csvCell)
              .join(','),
          ),
        ];
        downloadFile(`ecovate-history-${stamp}.csv`, lines.join('\n'), 'text/csv');
      }
      setExportNote(
        complete
          ? `Exported all ${exportScans.length} scans and ${exportActions.length} actions.`
          : `Incomplete export: ${exportScans.length} of ${totalScans} scans and ${exportActions.length} of ${totalActions} actions — some pages could not be loaded. Try again.`,
      );
    } catch {
      setExportNote('Export failed — your history could not be loaded. Nothing was downloaded.');
    } finally {
      setExporting(false);
    }
  };

  // Weekly/monthly boards come from user_actions dates on the
  // server (?period=week|month, rolling 7/30 days).
  const changeLeaderboardPeriod = async (period: 'all' | 'week' | 'month') => {
    setLeaderboardPeriod(period);
    setLeaderboard(null);
    setLeaderboardError(false);
    try {
      const response = await fetch(
        period === 'all' ? '/api/leaderboard' : `/api/leaderboard?period=${period}`,
      );
      const data = await readApiJson(response);
      if (response.ok && data.success && Array.isArray(data.leaderboard)) {
        setLeaderboard(data.leaderboard);
      } else {
        setLeaderboardError(true);
      }
    } catch {
      setLeaderboardError(true);
    }
  };

  const handleOptOut = async (next: boolean) => {
    setLeaderboardOptOut(next);
    setOptOutBusy(true);
    try {
      localStorage.setItem('ecovate-leaderboard-opt-out', next ? '1' : '0');
    } catch {
      // Storage blocked: the choice lasts for this visit only.
    }
    try {
      // Offered in case the profile API gains the field. Today it
      // ignores unknown fields, so only an echoed value counts as
      // saved on the server — anything else is browser-only.
      const response = await authedFetch('/api/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ leaderboard_opt_out: next }),
      });
      const data = await readApiJson(response);
      setOptOutNote(
        response.ok && data.leaderboard_opt_out === next
          ? next
            ? 'You are hidden from the leaderboard.'
            : 'You are back on the leaderboard.'
          : 'Saved in this browser only. Hiding from other people needs a server update.',
      );
    } catch {
      setOptOutNote('Saved in this browser only. Hiding from other people needs a server update.');
    } finally {
      setOptOutBusy(false);
    }
  };

  // Scans to pick back up: a DIY chosen but not completed, or just
  // scanned with no DIY yet. Most recent first, max 5.
  const continueItems = (() => {
    if (!continueData) return [];
    const items: { key: string; scanId: string; title: string; subtitle: string; cta: string; onClick: () => void; onUploadPhoto?: () => void; onChooseAgain?: () => void; onEndProject?: () => void }[] = [];
    for (const scan of continueData.scans) {
      // Packaging type for the display name, from the scan's
      // 'scanned' action — the scan row itself carries none.
      const scannedPackaging = continueData.actions.find(
        (a) => a.scan_id === scan.id && a.action_type === 'scanned',
      )?.packaging_type ?? null;
      const diy = getScanDiyState(scan.id, continueData.actions);
      if (diy.status === 'selected' && diy.selectedAction) {
        const sel = diy.selectedAction;
        items.push({
          key: `chosen-${scan.id}`,
          scanId: scan.id,
          title: sel.project_title || displayScanName(scan.product_name, scannedPackaging),
          subtitle: `From scan: ${displayScanName(scan.product_name, scannedPackaging)} — DIY chosen, not completed yet`,
          cta: 'Continue',
          onClick: () => router.push(buildProjectUrl({
            scanId: scan.id,
            projectTitle: sel.project_title || scan.product_name,
          })),
          onUploadPhoto: () => router.push(buildVerifyUrl({
            scanId: scan.id,
            projectTitle: sel.project_title || scan.product_name,
            packagingType: sel.packaging_type,
            estimatedCo2Saved: sel.estimated_co2_saved,
          })),
          onChooseAgain: () => handleAddDiy(scan, true),
          onEndProject: () => setPendingEnd({ id: sel.id, title: sel.project_title || scan.product_name }),
        });
      }
    }
    for (const scan of continueData.scans) {
      if (getScanDiyState(scan.id, continueData.actions).status === 'none') {
        items.push({
          key: `scanned-${scan.id}`,
          scanId: scan.id,
          title: displayScanName(
            scan.product_name,
            continueData.actions.find(
              (a) => a.scan_id === scan.id && a.action_type === 'scanned',
            )?.packaging_type ?? null,
          ),
          subtitle: 'Just scanned — no DIY project yet',
          cta: 'Add DIY',
          onClick: () => handleAddDiy(scan),
        });
      }
    }
    return items.slice(0, 5);
  })();

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-green-50 to-emerald-100">
        <div className="animate-spin w-8 h-8 border-4 border-green-500 border-t-transparent rounded-full"></div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-green-50 to-emerald-100">
      {pendingEnd && (
        <ConfirmModal
          title="End this project?"
          lines={[
            `End "${pendingEnd.title}"?`,
            'The scan stays in your history — you can pick a DIY for it again later.',
          ]}
          confirmLabel="Yes, end it"
          busy={endingId === pendingEnd.id}
          onConfirm={handleEndProject}
          onCancel={() => setPendingEnd(null)}
        />
      )}
      {/* Header: logo + name on the left, signed-in user on the right.
          Tapping the name opens a dropdown with Sign out. */}
      <header className="bg-white shadow-sm">
        <div className="max-w-md mx-auto px-4 py-4 flex items-center justify-between">
          <LeafLogo />
          <UserMenu
            user={user}
            showEmail
            editProfileRequest={editProfileRequest}
            onNameChange={(name) => setUser((prev) => (prev ? { ...prev, name } : prev))}
            onAvatarChange={(avatar, hasCustomAvatar) => setUser((prev) => (prev ? { ...prev, avatar, hasCustomAvatar } : prev))}
          />
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-md mx-auto px-4 py-6 space-y-6">
        <h1 className="text-xl font-bold text-gray-900">Dashboard</h1>

        {/* Main Menu */}
        <div className="space-y-4">
          <h2 className="text-lg font-semibold text-gray-700">What would you like to do?</h2>
          
          {/* Scan Products Option */}
          <button
            onClick={() => router.push('/scan')}
            className="w-full bg-white rounded-2xl shadow-lg p-6 text-left hover:shadow-xl transition-all duration-200 border-2 border-transparent hover:border-green-500"
          >
            <div className="flex items-center space-x-4">
              <div className="w-14 h-14 bg-gradient-to-br from-green-700 to-emerald-700 rounded-2xl flex items-center justify-center">
                <svg className="w-7 h-7 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
              </div>
              <div className="flex-1">
                <h3 className="font-bold text-gray-900 text-lg">Scan Products</h3>
                <p className="text-gray-500 text-sm">Scan product packaging to get upcycling ideas</p>
              </div>
              <svg className="w-6 h-6 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
              </svg>
            </div>
          </button>
          {user?.isAnonymous && (
            <p className="text-xs text-gray-500 text-center">
              {guestPoolExhausted
                ? 'Guest logins are exhausted for the day — sign in with Google to continue.'
                : guestUsage
                  ? `Guest — ${guestUsage.scans}/${guestUsage.scanCap ?? 2} scans · ${guestUsage.verifications}/${guestUsage.verifyCap ?? 2} verifications${refreshUsage ? ` · ${refreshUsage.used}/${refreshUsage.cap} idea refreshes` : ''} used today`
                  : 'Guest — daily scans and verifications in this browser only.'}
            </p>
          )}
          {user && !user.isAnonymous && refreshUsage && (
            <p className="text-xs text-gray-500 text-center">
              {`${refreshUsage.used}/${refreshUsage.cap} idea refreshes used today`}
            </p>
          )}

          {/* View History Option */}
          <button
            onClick={() => router.push('/history')}
            className="w-full bg-white rounded-2xl shadow-lg p-6 text-left hover:shadow-xl transition-all duration-200 border-2 border-transparent hover:border-blue-500"
          >
            <div className="flex items-center space-x-4">
              <div className="w-14 h-14 bg-gradient-to-br from-blue-500 to-indigo-600 rounded-2xl flex items-center justify-center">
                <svg className="w-7 h-7 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
                </svg>
              </div>
              <div className="flex-1">
                <h3 className="font-bold text-gray-900 text-lg">View History</h3>
                <p className="text-gray-500 text-sm">See all your scanned products and DIY projects</p>
              </div>
              <svg className="w-6 h-6 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
              </svg>
            </div>
          </button>
        </div>


        {/* Google user with a guest session left in this browser:
            the callback normally moves it; this is the retry. */}
        {user && !user.isAnonymous && leftoverGuest && (
          <div className="bg-white rounded-2xl shadow-lg p-6">
            <h2 className="text-lg font-semibold text-gray-900 mb-1">Guest history found</h2>
            <p className="text-sm text-gray-500 mb-3">
              You have scans from a guest session in this browser ({leftoverGuest.name}). Move them to this account?
            </p>
            <button
              onClick={handleMigrateGuest}
              disabled={isMigrating}
              className="w-full bg-green-700 hover:bg-green-800 text-white text-sm font-semibold py-2 px-4 rounded-xl transition-colors disabled:opacity-50"
            >
              {isMigrating ? 'Moving…' : 'Move guest history to this account'}
            </button>
            {migrateError && <p className="text-sm text-red-600 mt-2">{migrateError}</p>}
          </div>
        )}
        {migrated && (
          <p className="text-sm text-green-700 text-center">Guest history moved to this account.</p>
        )}

        {/* Score Card */}
        <div className="bg-gradient-to-r from-green-700 to-emerald-700 rounded-2xl shadow-lg p-6 text-white text-center">
          <p className="text-white text-sm mb-1">Your Sustainability Score</p>
          <p className="text-5xl font-bold">{user?.sustainability_score || 0}</p>
          <p className="text-white text-sm mt-2">points earned</p>
        </div>

        {/* What is left today — every number and cap from the
            server's usage counts (usage_attempts), never derived
            from rows in this browser. */}
        {(guestUsage || verifyUsage || refreshUsage || scanUsage) && (
          <div className="bg-white rounded-2xl shadow-lg p-6">
            <h2 className="text-lg font-semibold text-gray-900 mb-3">Left today</h2>
            <div className="grid grid-cols-3 gap-3 text-center">
              <div className="bg-green-50 rounded-xl p-3">
                <p className="text-2xl font-bold text-green-700">
                  {user?.isAnonymous && guestUsage
                    ? Math.max(0, (guestUsage.scanCap ?? 2) - guestUsage.scans)
                    : scanUsage
                      ? Math.max(0, scanUsage.cap - scanUsage.used)
                      : '\u2014'}
                </p>
                <p className="text-xs text-gray-600">scans left</p>
              </div>
              <div className="bg-green-50 rounded-xl p-3">
                <p className="text-2xl font-bold text-green-700">
                  {user?.isAnonymous && guestUsage
                    ? Math.max(0, (guestUsage.verifyCap ?? 2) - guestUsage.verifications)
                    : verifyUsage
                      ? Math.max(0, verifyUsage.cap - verifyUsage.used)
                      : '\u2014'}
                </p>
                <p className="text-xs text-gray-600">verifications left</p>
              </div>
              <div className="bg-green-50 rounded-xl p-3">
                <p className="text-2xl font-bold text-green-700">
                  {refreshUsage ? Math.max(0, refreshUsage.cap - refreshUsage.used) : '\u2014'}
                </p>
                <p className="text-xs text-gray-600">idea refreshes left</p>
              </div>
            </div>
          </div>
        )}

        {/* Activity: last 7 days by day, or last 6 months by
            month, from your history rows. Totals compare the last
            7 or 30 days with the period before. */}
        <div className="bg-white rounded-2xl shadow-lg p-6">
          <div className="flex items-center justify-between mb-1">
            <h2 className="text-lg font-semibold text-gray-900">Your activity</h2>
            <div className="flex gap-2" role="group" aria-label="Activity period">
              {(['week', 'month'] as const).map((view) => (
                <button
                  key={view}
                  type="button"
                  aria-pressed={activityView === view}
                  onClick={() => setActivityView(view)}
                  className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                    activityView === view
                      ? 'bg-green-700 text-white'
                      : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                  }`}
                >
                  {view === 'week' ? 'Weekly' : 'Monthly'}
                </button>
              ))}
            </div>
          </div>
          <p className="text-sm text-gray-500 mb-4">
            {activityView === 'week' ? 'Last 7 days' : 'Last 30 days'}: {thisPeriod.scans} scans,{' '}
            {thisPeriod.completed} projects finished, {thisPeriod.points} points
            {' '}(before: {lastPeriod.scans} scans, {lastPeriod.completed} finished, {lastPeriod.points} points).
          </p>
          <div className="flex items-end gap-2 h-28" aria-hidden="true">
            {buckets.map((bucket, i) => (
              <div key={i} className="flex-1 flex flex-col items-center gap-1">
                <div className="flex items-end gap-0.5 h-20">
                  <div
                    className="w-2.5 bg-green-700 rounded-t"
                    style={{ height: `${Math.max(4, (bucket.scans / bucketMax) * 100)}%` }}
                  />
                  <div
                    className="w-2.5 bg-blue-500 rounded-t"
                    style={{ height: `${Math.max(4, (bucket.completed / bucketMax) * 100)}%` }}
                  />
                </div>
                <span className="text-xs text-gray-500">{bucket.label}</span>
              </div>
            ))}
          </div>
          <p className="text-xs text-gray-500 mt-2">
            <span className="inline-block w-2.5 h-2.5 bg-green-700 rounded-sm mr-1" />Scans
            <span className="inline-block w-2.5 h-2.5 bg-blue-500 rounded-sm ml-3 mr-1" />Projects finished
          </p>
          {stats && (
            <p className="text-sm text-gray-500 mt-3">
              All time: {stats.totalScans} scans, {stats.completedProjects} projects finished.
            </p>
          )}
          {historyData?.truncated && (
            <p className="text-xs text-amber-700 mt-1">
              Incomplete: chart and badges use your latest {historyData.scans.length} of{' '}
              {historyData.totalScans} scans and {historyData.actions.length} of{' '}
              {historyData.totalActions} actions. Export below includes everything.
            </p>
          )}
          {!historyData && (
            <p className="text-xs text-amber-700 mt-1">
              Incomplete: full history could not be loaded, so this uses only recent rows.
            </p>
          )}
          {stats?.analyticsIncomplete && (
            <p className="text-xs text-amber-700 mt-1">
              Totals below are incomplete — analytics could not be loaded.
            </p>
          )}
          {stats && typeof stats.verifiedEstimatedCo2Kg === 'number' && (
            <p className="text-sm text-gray-500 mt-3">
              Verified completions: {stats.completedProjects} project
              {stats.completedProjects === 1 ? '' : 's'} finished and photo-verified, with an{' '}
              <span className="font-semibold text-green-700">
                estimated saving of approx. {stats.verifiedEstimatedCo2Kg} kg CO₂e
              </span>
              . The completion is verified; the saving is an estimate from published
              factors, counted once per scan. Recycling potential is not added to it.
            </p>
          )}
          {stats?.materialBreakdown && stats.materialBreakdown.length > 0 && (
            <>
              <h3 className="text-base font-semibold text-gray-900 mt-6 mb-3">Materials in your scans</h3>
              <div className="space-y-2">
                {stats.materialBreakdown.map((entry) => (
                  <div key={entry.material} className="flex items-center gap-3 text-sm">
                    <span className="w-28 shrink-0 text-gray-700">{entry.material}</span>
                    <span className="flex-1 h-2 bg-gray-200 rounded-full overflow-hidden">
                      <span
                        className="block h-full bg-green-700 rounded-full"
                        style={{ width: `${Math.min(100, entry.sharePercent)}%` }}
                      />
                    </span>
                    <span className="w-24 shrink-0 text-right text-gray-500">
                      {entry.scans} scan{entry.scans === 1 ? '' : 's'} · {entry.sharePercent}%
                    </span>
                  </div>
                ))}
              </div>
              <p className="text-xs text-gray-500 mt-2">
                A scan with several materials counts once under each, so shares can add to more than 100%.
              </p>
            </>
          )}

          <h3 className="text-base font-semibold text-gray-900 mt-6 mb-3">Badges</h3>
          <div className="flex flex-wrap gap-2">
            {badges.map((badge) => (
              <span
                key={badge.label}
                className={`rounded-full px-3 py-1.5 text-xs font-medium ${
                  badge.earned ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'
                }`}
                title={badge.detail}
              >
                {badge.label} · {badge.detail}
              </span>
            ))}
          </div>

          <h3 className="text-base font-semibold text-gray-900 mt-6 mb-1">Export your history</h3>
          <p className="text-sm text-gray-500 mb-3">
            Downloads all your scans and actions (every page, not just the latest 200). Photos are not included.
          </p>
          <div className="flex gap-2">
            <button type="button" onClick={() => void exportHistory('csv')} disabled={exporting} className={secondaryButtonClass}>
              Export CSV
            </button>
            <button type="button" onClick={() => void exportHistory('json')} disabled={exporting} className={secondaryButtonClass}>
              Export JSON
            </button>
          </div>
          {exporting && <p className="text-xs text-gray-500 mt-2">Preparing export…</p>}
          {exportNote && <p className="text-xs text-gray-500 mt-2">{exportNote}</p>}
        </div>

        {/* Continue where you left off */}
        {continueItems.length > 0 && (
          <div className="bg-white rounded-2xl shadow-lg p-6">
            <h2 className="text-lg font-semibold text-gray-900 mb-1">Continue</h2>
            <p className="text-sm text-gray-500 mb-4">Pick up a scan or finish a DIY project.</p>
            {diyError && (
              <p className="text-sm text-red-600 mb-3">Could not load DIY ideas: {diyError}
                {diyError === 'Please log in again' && (
                  <>
                    {' '}
                    <button type="button" onClick={() => router.push('/login')} className="font-semibold underline">Sign in</button>
                  </>
                )}
              </p>
            )}
            {endError && (
              <p className="text-sm text-red-600 mb-3">Could not end the project: {endError}</p>
            )}
            <div className="space-y-3">
              {continueItems.map((item) => (
                <div key={item.key} className="rounded-xl bg-gray-50 px-3 py-3">
                  <div className="min-w-0">
                    <p className="font-medium text-gray-900 truncate">{item.title}</p>
                    {/* No truncate here: the status line is longer than
                        one line at phone width, and the ellipsis was
                        cutting off the final word ("yet"). It wraps
                        to a second line instead. */}
                    <p className="text-sm text-gray-500">{item.subtitle}</p>
                  </div>
                  {/* Buttons on their own row below the text, not
                      beside it: four one-line buttons are wider than
                      the card on a phone, and a side-by-side row did
                      not wrap — it squeezed the project name to
                      nothing and spilled ~64 px past the card (live
                      check, 29 Nov). Stacked, the group wraps inside
                      the card width at any screen size. */}
                  <span className="mt-2 flex flex-wrap items-center gap-2">
                    <button
                      onClick={item.onClick}
                      disabled={item.cta === 'Add DIY' && addDiyId === item.scanId}
                      className={primaryButtonClass}
                    >
                      {item.cta === 'Add DIY' ? plusIcon : item.cta === 'Continue' ? playIcon : uploadIcon}
                      {item.cta === 'Add DIY' && addDiyId === item.scanId ? 'Loading…' : item.cta}
                    </button>
                    {item.onUploadPhoto && (
                      <button
                        onClick={item.onUploadPhoto}
                        className={secondaryButtonClass}
                      >
                        {uploadIcon} Upload photo
                      </button>
                    )}
                    {item.onChooseAgain && (
                      <button
                        onClick={item.onChooseAgain}
                        disabled={addDiyId === item.scanId}
                        className={secondaryButtonClass}
                      >
                        {addDiyId === item.scanId ? 'Loading…' : (<>{swapIcon} Choose again</>)}
                      </button>
                    )}
                    {item.onEndProject && (
                      <button
                        onClick={item.onEndProject}
                        className={deleteButtonClass}
                        title="End this project — the scan stays"
                      >
                        {xIcon}
                        End project
                      </button>
                    )}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}


        {/* Leaderboard */}
        <div className="bg-white rounded-2xl shadow-lg p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-gray-900">Leaderboard</h2>
            <div className="flex gap-2" role="group" aria-label="Leaderboard period">
              {(
                [
                  ['all', 'All time'],
                  ['week', 'This week'],
                  ['month', 'This month'],
                ] as const
              ).map(([period, label]) => (
                <button
                  key={period}
                  type="button"
                  aria-pressed={leaderboardPeriod === period}
                  onClick={() => void changeLeaderboardPeriod(period)}
                  className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                    leaderboardPeriod === period
                      ? 'bg-green-700 text-white'
                      : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {leaderboardPeriod !== 'all' && (
            <p className="text-xs text-gray-500 -mt-2 mb-3">
              Points earned in the last {leaderboardPeriod === 'week' ? '7' : '30'} days.
            </p>
          )}
          {/* Only for users not on the board yet: someone already
              listed (myEntry) does not need the rule explained. The
              leaderboard must have loaded first, or the note would
              flash on every visit while it loads. */}
          {leaderboard !== null && !myEntry && (
            <p className="text-xs text-gray-500 -mt-2 mb-3">
              You need more than 0 points to appear on the leaderboard.
            </p>
          )}
          {user?.isAnonymous && (user.sustainability_score || 0) > 0 && !hasCustomName(user.name) && (
            <button
              type="button"
              onClick={() => setEditProfileRequest((n) => n + 1)}
              className="block text-sm text-green-700 font-medium hover:underline -mt-2 mb-3 text-left"
            >
              Add your name to appear on the leaderboard
            </button>
          )}
          {myEntry && !leaderboardOptOut && (
            <p className="text-sm text-gray-600 -mt-2 mb-3">
              You are <span className="font-semibold text-gray-900">#{myEntry.rank}</span> with{' '}
              <span className="font-semibold text-green-700">{myEntry.sustainability_score} pts</span>
            </p>
          )}
          {leaderboardOptOut && (
            <p className="text-sm text-gray-600 -mt-2 mb-3">
              Your row is hidden in this browser.
            </p>
          )}
          {leaderboardError ? (
            <p className="text-sm text-gray-500">Leaderboard unavailable right now.</p>
          ) : leaderboard === null ? (
            <p className="text-sm text-gray-500">Loading leaderboard…</p>
          ) : leaderboard.length === 0 ? (
            <p className="text-sm text-gray-500">{leaderboardPeriod === 'all' ? 'No scores yet — complete a DIY project to be first.' : 'No points earned in this period yet.'}</p>
          ) : (
            <div>
              {/* Five rows fit in view (5 x 48px rows + gaps); more
                  entries scroll inside the box. */}
              <div className="max-h-72 overflow-y-auto pr-1">
            <ol className="space-y-3">
              {leaderboard
                .filter((entry) => !(leaderboardOptOut && user !== null && entry.id === user.id))
                .map((entry) => {
                const isCurrentUser = user !== null && entry.id === user.id;
                return (
                  <li
                    key={entry.id}
                    className={`flex items-center space-x-3 rounded-xl px-3 py-2 ${
                      isCurrentUser ? 'bg-green-50 ring-1 ring-green-500' : ''
                    }`}
                  >
                    <span
                      className={`w-8 h-8 shrink-0 rounded-full flex items-center justify-center text-sm font-bold ${
                        entry.rank === 1
                          ? 'bg-amber-100 text-amber-700'
                          : entry.rank === 2
                          ? 'bg-gray-100 text-gray-700'
                          : entry.rank === 3
                          ? 'bg-orange-100 text-orange-700'
                          : 'bg-gray-50 text-gray-500'
                      }`}
                    >
                      {entry.rank}
                    </span>
                    {entry.avatar ? (
                      <img src={entry.avatar} alt={entry.name || ''} className="w-8 h-8 rounded-full" />
                    ) : (
                      <div className="w-8 h-8 bg-gradient-to-br from-green-700 to-emerald-700 rounded-full flex items-center justify-center">
                        <span className="text-white text-sm font-bold">
                          {(entry.name || 'E')[0].toUpperCase()}
                        </span>
                      </div>
                    )}
                    <span className="flex-1 font-medium text-gray-900 truncate">
                      {entry.name || 'EcoVate user'}
                      {isCurrentUser && (
                        <span className="ml-2 text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded-full">You</span>
                      )}
                    </span>
                    <span className="text-sm font-bold text-green-700">{entry.sustainability_score} pts</span>
                  </li>
                );
              })}
            </ol>
              </div>
              {leaderboard.length > 5 && (
                <p className="text-xs text-gray-500 mt-3 text-center">Scroll for more</p>
              )}
            </div>
          )}
          <label className="flex items-start gap-2 text-sm text-gray-700 mt-4 pt-4 border-t border-gray-100">
            <input
              type="checkbox"
              checked={leaderboardOptOut}
              disabled={optOutBusy}
              onChange={(e) => void handleOptOut(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-green-700"
            />
            <span>Hide me from the leaderboard</span>
          </label>
          {optOutNote && <p className="text-xs text-gray-500 mt-2">{optOutNote}</p>}
        </div>

        {/* App Info */}
        <div className="text-center pt-4">
          <p className="text-gray-500 text-sm">
            ♻️ Ecovate - Turn waste into wonder
          </p>
        </div>
      </main>
    </div>
  );
}
