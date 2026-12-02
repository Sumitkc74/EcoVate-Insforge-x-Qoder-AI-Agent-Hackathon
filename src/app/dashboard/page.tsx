/**
 * Dashboard Page
 * 
 * Main hub with two options: Scan Products and View History
 */

'use client';

import { useState, useEffect } from 'react';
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
  const [guestUsage, setGuestUsage] = useState<{ scans: number; verifications: number } | null>(null);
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

  // The signed-in user's own leaderboard row, so their rank stays
  // visible even when the list scrolls past it.
  const myEntry =
    leaderboard !== null && user !== null
      ? leaderboard.find((entry) => entry.id === user.id) ?? null
      : null;

  useEffect(() => {
    checkAuth();
  }, []);

  const checkAuth = async () => {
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
      await Promise.allSettled([dashboardTask, leaderboardTask]);
    } catch (e) {
      router.push('/login');
    } finally {
      setIsLoading(false);
    }
  };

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
                  ? `Guest — ${guestUsage.scans}/2 scans · ${guestUsage.verifications}/2 verifications${refreshUsage ? ` · ${refreshUsage.used}/${refreshUsage.cap} idea refreshes` : ''} used today`
                  : 'Guest — 2 scans and 2 verifications a day, in this browser only.'}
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
          <h2 className="text-lg font-semibold text-gray-900 mb-4">Leaderboard</h2>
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
          {myEntry && (
            <p className="text-sm text-gray-600 -mt-2 mb-3">
              You are <span className="font-semibold text-gray-900">#{myEntry.rank}</span> with{' '}
              <span className="font-semibold text-green-700">{myEntry.sustainability_score} pts</span>
            </p>
          )}
          {leaderboardError ? (
            <p className="text-sm text-gray-500">Leaderboard unavailable right now.</p>
          ) : leaderboard === null ? (
            <p className="text-sm text-gray-500">Loading leaderboard…</p>
          ) : leaderboard.length === 0 ? (
            <p className="text-sm text-gray-500">No scores yet — complete a DIY project to be first.</p>
          ) : (
            <div>
              {/* Five rows fit in view (5 x 48px rows + gaps); more
                  entries scroll inside the box. */}
              <div className="max-h-72 overflow-y-auto pr-1">
            <ol className="space-y-3">
              {leaderboard.map((entry) => {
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
