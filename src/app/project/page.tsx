/**
 * Project Page
 *
 * Resume a chosen DIY project: the materials and steps for the
 * idea the user picked, with an optional checklist that remembers
 * which steps are done so the user can pick up where they left
 * off. The checks live in this browser only (localStorage) — there
 * is no server table for them, and the page says so. Verify from
 * here when the project is finished.
 *
 * The idea comes from the scan's stored ideas (/api/diy-ideas,
 * no refresh, no cap burned). When the chosen title is not in the
 * stored set anymore — the ideas were refreshed after the choice —
 * the page says so instead of showing the wrong project.
 */

'use client';

import { useState, useEffect, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { type DIYIdea } from '@/lib/data/supabase';
import { getCurrentIdentity, authedFetch, readApiJson } from '@/lib/auth/client-auth';
import { buildVerifyUrl, displayScanName, openAddDiy } from '@/lib/diy-continue';
import { filtersFromSearchParams, supplyGroups, withEffectiveRequirements } from '@/lib/diy-filters';
import { diySafetyWarnings } from '@/lib/diy-safety';
import { diyPointsForFactorSaving, environmentalImpactMetrics, formatCo2eRange, type AvoidedEstimate } from '@/lib/emission-factors';
import { correctionFromScanRow } from '@/lib/scan-corrections';
import UserMenu from '@/components/UserMenu';
import ReportIdeaIssue from '@/components/ReportIdeaIssue';

// Loading fallback
function ProjectLoading() {
  return (
    <div className="min-h-screen flex items-center justify-center">
      <div className="animate-spin w-8 h-8 border-4 border-green-500 border-t-transparent rounded-full"></div>
    </div>
  );
}

// Where this project's checks live: one key per scan + title, so
// two projects from the same scan never share a checklist.
function checklistKey(scanId: string, projectTitle: string): string {
  return `ecovate-project-steps:${scanId}:${encodeURIComponent(projectTitle)}`;
}

// Save a checklist to the server in the background. Fire-and-
// forget: the browser copy is already saved, so a failed sync
// loses nothing — the next open retries. Returns whether the
// server is up (true/false), or null when the attempt itself
// failed, so the page can say where the checks live.
let checklistBaseUpdatedAt: string | null = null;
async function pushChecklist(scanId: string, projectTitle: string, steps: number[]): Promise<boolean | null> {
  try {
    const response = await authedFetch('/api/project-checklist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scanId, projectTitle, checkedSteps: steps, baseUpdatedAt: checklistBaseUpdatedAt ?? undefined }),
    });
    const result = await readApiJson(response);
    if (typeof result.updatedAt === 'string') checklistBaseUpdatedAt = result.updatedAt;
    if (result.serverAvailable === true) return true;
    if (result.serverAvailable === false) return false;
    return null;
  } catch {
    return null;
  }
}

// Main project component
function ProjectContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  // The results page's active filters, carried in this page's URL:
  // "Pick another idea" and "Verify this project" hand them on so
  // the return trip lands back on the same filtered results.
  const filters = filtersFromSearchParams(searchParams);
  const scanId = searchParams.get('scanId') || '';
  const projectTitle = searchParams.get('projectTitle') || '';
  const [idea, setIdea] = useState<DIYIdea | null>(null);
  const [productName, setProductName] = useState('');
  const [packagingType, setPackagingType] = useState('packaging');
  const [loadingState, setLoading] = useState(true);
  const [errorState, setError] = useState<string | null>(null);
  // A link without scan/title is known during render, not in an effect.
  const missingLink = !scanId || !projectTitle;
  const loading = missingLink ? false : loadingState;
  const error = missingLink ? 'This project link is missing its scan.' : errorState;
  const [choosingAgain, setChoosingAgain] = useState(false);
  // Signed-in user for the header menu (name + Sign out dropdown).
  const [headerUser, setHeaderUser] = useState<{
    name: string | null;
    email: string | null;
    avatar: string | null;
    hasCustomAvatar?: boolean;
  } | null>(null);
  // Indexes of the steps done. Restored from this browser when the
  // idea loads; a saved index past the end (the steps changed) is
  // dropped, not rendered.
  const [checkedSteps, setCheckedSteps] = useState<number[]>([]);
  // Whether the server holds this checklist (null until the sync
  // check answers): the page says where the checks live.
  const [checklistSynced, setChecklistSynced] = useState<boolean | null>(null);
  // Whether the signed-in user is a guest (null until the identity
  // check answers): a guest account lives in this browser only, so
  // it never gets the cross-device wording.
  const [isGuest, setIsGuest] = useState<boolean | null>(null);
  // Factor-based potential saving for this scan (materials +
  // assumed weight x published factors), from the research
  // figures /api/diy-ideas recomputes. This — not the AI
  // idea's own estimate — is what points come from. Null when
  // no factor covers the material: base points, no figure.
  const [factorSaving, setFactorSaving] = useState<AvoidedEstimate | null>(null);
  // Reward points from the same metrics calculation the award
  // uses (corrected basis + cap), not the saving central alone.
  const [factorPoints, setFactorPoints] = useState<number | null>(null);

  useEffect(() => {
    const id = searchParams.get('scanId') || '';
    const title = searchParams.get('projectTitle') || '';
    getCurrentIdentity().then((identity) => {
      if (identity) {
        setHeaderUser({
          name: identity.name,
          email: identity.email,
          avatar: identity.avatar,
          hasCustomAvatar: identity.hasCustomAvatar ?? false,
        });
        setIsGuest(identity.isAnonymous);
      }
    }).catch(() => {});
    if (!id || !title) return;
    (async () => {
      // The checklist fetch is independent of the ideas fetch: start
      // it now so it runs alongside, and process its answer once the
      // idea is known. The .catch keeps a failed fetch from ever
      // surfacing as an unhandled rejection.
      const checklistPromise = authedFetch(`/api/project-checklist?scanId=${encodeURIComponent(id)}&projectTitle=${encodeURIComponent(title)}`)
        .then((response) => readApiJson(response).then((result) => ({ response, result })))
        .catch(() => null);
      try {
        const response = await authedFetch(`/api/diy-ideas?scanId=${encodeURIComponent(id)}&storedOnly=1`);
        const result = await readApiJson(response);
        if (!response.ok || !result.success) {
          throw new Error(result.error || 'Could not load this project');
        }
        const ideas = (result.diyIdeas || []) as DIYIdea[];
        const found = ideas.find((d) => d.title === title);
        if (!found) {
          setError('This project is not in the scan’s saved ideas anymore — the ideas may have been refreshed. Pick a different one.');
          return;
        }
        setIdea(withEffectiveRequirements(found));
        setProductName(result.scan?.product_name || '');
        setPackagingType(result.packagingType || 'packaging');
        const metrics = environmentalImpactMetrics({
          materials: result.scan?.materials || [],
          packagingType: result.packagingType || null,
          sizeBand: result.research?.packaging_size_band,
          corrected: correctionFromScanRow({
            materials: result.scan?.materials || [],
            corrected_weight_kg: result.research?.corrected_weight_kg,
            corrected_material_breakdown: result.research?.corrected_material_breakdown,
          }),
          breakdown: result.research?.material_breakdown || [],
          weightKg: result.research?.estimated_weight_kg,
          weightRangeKg: result.research?.weight_estimate
            ? { low: result.research.weight_estimate.lowKg, central: result.research.weight_estimate.centralKg, high: result.research.weight_estimate.highKg }
            : null,
        });
        setFactorSaving(metrics.upcycle);
        setFactorPoints(metrics.pointsIfVerified);
        let localSteps: number[] = [];
        try {
          const saved = JSON.parse(localStorage.getItem(checklistKey(id, title)) || '[]');
          if (Array.isArray(saved)) {
            localSteps = saved.filter((n) => typeof n === 'number' && n >= 0 && n < found.steps.length);
          }
        } catch {
          // Corrupt saved state: start unchecked.
        }
        setCheckedSteps(localSteps);
        // Sync with the server copy: the server wins when it has
        // checks (another browser), otherwise the browser copy is
        // pushed up once. A missing table just leaves the browser
        // copy in place.
        checklistPromise
          .then((checklist) => {
            if (!checklist) return;
            const { response, result } = checklist;
            if (!response.ok || !result.success) return;
            if (!result.serverAvailable) {
              setChecklistSynced(false);
              return;
            }
            if (typeof result.updatedAt === 'string') checklistBaseUpdatedAt = result.updatedAt;
            const serverSteps = Array.isArray(result.checkedSteps)
              ? result.checkedSteps.filter((n: unknown): n is number => typeof n === 'number' && n >= 0 && n < found.steps.length)
              : [];
            if (serverSteps.length > 0) {
              setCheckedSteps(serverSteps);
              try {
                localStorage.setItem(checklistKey(id, title), JSON.stringify(serverSteps));
              } catch {
                // Storage full or blocked; the server copy stands.
              }
              setChecklistSynced(true);
            } else if (localSteps.length > 0) {
              void pushChecklist(id, title, localSteps).then((up) => {
                if (up !== null) setChecklistSynced(up);
              });
            } else {
              setChecklistSynced(true);
            }
          })
          .catch(() => {
            // A failed sync leaves the browser copy as the checklist.
          });
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
      }
    })();
  }, [searchParams]);

  const toggleStep = (idx: number) => {
    const next = checkedSteps.includes(idx)
      ? checkedSteps.filter((n) => n !== idx)
      : [...checkedSteps, idx].sort((a, b) => a - b);
    setCheckedSteps(next);
    try {
      localStorage.setItem(checklistKey(scanId, projectTitle), JSON.stringify(next));
    } catch {
      // Storage full or blocked: the checks just don't persist.
    }
    void pushChecklist(scanId, projectTitle, next).then((up) => {
      if (up !== null) setChecklistSynced(up);
    });
  };

  const clearChecks = () => {
    setCheckedSteps([]);
    try {
      localStorage.removeItem(checklistKey(scanId, projectTitle));
    } catch {
      // Nothing to clear.
    }
    void pushChecklist(scanId, projectTitle, []).then((up) => {
      if (up !== null) setChecklistSynced(up);
    });
  };

  const handleChooseAgain = async () => {
    if (!scanId) return;
    setChoosingAgain(true);
    setError(null);
    try {
      await openAddDiy(router, scanId, false, filters);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setChoosingAgain(false);
    }
  };

  if (loading) return <ProjectLoading />;

  return (
    <div className="min-h-screen bg-gradient-to-br from-green-50 to-emerald-100 pb-20">
      {/* Header: back arrow + page title on the left, signed-in user
          on the right — same nav as Scan and Dashboard. */}
      <header className="bg-white shadow-sm sticky top-0 z-10">
        <div className="max-w-md mx-auto px-4 py-4 flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <button
              onClick={() => router.back()}
              aria-label="Back"
              className="p-2 text-gray-700 hover:text-gray-900 hover:bg-gray-100 rounded-lg transition-colors"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
              </svg>
            </button>
            <span className="font-bold text-gray-900">Your Project</span>
          </div>
          <UserMenu
            user={headerUser}
            onNameChange={(name) => setHeaderUser((prev) => (prev ? { ...prev, name } : prev))}
            onAvatarChange={(avatar, hasCustomAvatar) => setHeaderUser((prev) => (prev ? { ...prev, avatar, hasCustomAvatar } : prev))}
          />
        </div>
      </header>

      <main className="max-w-md mx-auto px-4 py-6">
        {error && (
          <div className="bg-white rounded-2xl shadow-lg p-6 mb-6">
            <p className="text-sm font-semibold text-red-700 mb-1">Couldn’t open this project.</p>
            <p className="text-sm text-gray-600 mb-4">{error}</p>
            <div className="space-y-2">
              {scanId && (
                <button
                  onClick={handleChooseAgain}
                  disabled={choosingAgain}
                  className="w-full bg-gradient-to-r from-green-700 to-emerald-700 hover:from-green-700 hover:to-emerald-800 text-white font-semibold py-3 px-4 rounded-xl transition-all duration-200 shadow-md disabled:opacity-50"
                >
                  {choosingAgain ? 'Loading ideas…' : 'Pick another idea'}
                </button>
              )}
              <button
                onClick={() => router.push('/dashboard')}
                className="w-full bg-white border-2 border-gray-200 hover:border-green-400 text-gray-700 font-semibold py-3 px-4 rounded-xl transition-all duration-200"
              >
                Back to dashboard
              </button>
            </div>
          </div>
        )}

        {idea && (
          <div className="space-y-6">
            <div className="bg-white rounded-2xl shadow-lg p-6">
              <h1 className="text-xl font-bold text-gray-900 mb-1">{idea.title}</h1>
              {productName && (
                <p className="text-gray-500 text-sm mb-3">From scan: {displayScanName(productName, packagingType)}</p>
              )}
              <div className="flex flex-wrap gap-2">
                <span
                  className={`px-2 py-1 rounded-full text-xs font-medium ${
                    idea.difficulty === 'easy'
                      ? 'bg-green-100 text-green-700'
                      : idea.difficulty === 'medium'
                      ? 'bg-yellow-100 text-yellow-700'
                      : 'bg-red-100 text-red-700'
                  }`}
                >
                  {idea.difficulty}
                </span>
                {idea.estimated_time_minutes != null && (
                  <span className="px-2 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-700">
                    About {idea.estimated_time_minutes} min
                  </span>
                )}
                <span className="px-2 py-1 rounded-full text-xs font-medium bg-green-100 text-green-700">
                  {factorSaving
                    ? `Estimated upcycle saving ${formatCo2eRange(factorSaving)}`
                    : 'No published factor for this material'}
                </span>
              </div>
              <p className="text-xs text-gray-500 mt-2">
                {factorSaving
                  ? `Upcycle estimate (landfill diversion + half-displacement scenario), separate from recycling. Finishing earns ${factorPoints ?? diyPointsForFactorSaving(factorSaving.central)} points if the completion is verified \u2014 the saving stays an estimate, and the AI idea\u2019s own estimate is not used for points.`
                  : `No saving figure is shown rather than a guessed one. Finishing earns the base ${diyPointsForFactorSaving(null)} points if the completion is verified \u2014 the saving stays an estimate, and the AI idea\u2019s own estimate is not used for points.`}
              </p>
            </div>

            {/* Materials */}
            <div className="bg-white rounded-2xl shadow-lg p-6">
              <h2 className="font-semibold text-gray-900 mb-3">What you need</h2>
              {supplyGroups(idea).constructionMaterials.length > 0 ? (
                <>
                  <p className="text-sm font-medium text-gray-700">Construction materials</p>
                  <ul className="text-sm text-gray-600 space-y-1">
                    {supplyGroups(idea).constructionMaterials.map((material, idx) => (
                      <li key={idx}>• {material}</li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="text-sm text-gray-600">No construction materials — just the packaging.</p>
              )}
              {supplyGroups(idea).tools.length > 0 && (
                <p className="text-sm text-gray-600 mt-2">
                  <span className="font-medium">Tools:</span> {supplyGroups(idea).tools.join(', ')}
                </p>
              )}
              {supplyGroups(idea).protectiveGear.length > 0 && (
                <p className="text-sm text-gray-600 mt-2">
                  <span className="font-medium">Protective gear:</span> {supplyGroups(idea).protectiveGear.join(', ')}
                </p>
              )}
              {supplyGroups(idea).heldItems.length > 0 && (
                <p className="text-sm text-gray-600 mt-2">
                  <span className="font-medium">Holds:</span> {supplyGroups(idea).heldItems.join(', ')}
                </p>
              )}
            </div>

            {/* Safety warnings: text, before the steps, so the
                hazard is read before the instruction that has it. */}
            <div className="bg-amber-50 border border-amber-200 rounded-2xl shadow-lg p-6" role="note" aria-label="Safety warnings">
              <h2 className="font-semibold text-gray-900 mb-2">Safety warnings</h2>
              <ul className="list-disc pl-5 space-y-1">
                {diySafetyWarnings([idea.title, idea.steps, idea.materials_needed]).map((warning) => (
                  <li key={warning} className="text-sm text-gray-700">{warning}</li>
                ))}
              </ul>
            </div>

            {/* Steps checklist */}
            <div className="bg-white rounded-2xl shadow-lg p-6">
              <div className="flex items-baseline justify-between mb-1">
                <h2 className="font-semibold text-gray-900">Steps</h2>
                {checkedSteps.length > 0 && (
                  <button
                    type="button"
                    onClick={clearChecks}
                    className="text-xs font-medium text-gray-500 hover:text-gray-700"
                  >
                    Clear checks
                  </button>
                )}
              </div>
              <p className="text-sm text-gray-500 mb-3">
                {checkedSteps.length} of {idea.steps.length} steps done
                {checklistSynced !== null && (
                  <>
                    {' — '}
                    {checklistSynced
                      ? isGuest === false
                        ? 'your checks are saved to your account and follow you across devices.'
                        : 'your checks are saved to your guest account in this browser.'
                      : 'your checks are saved in this browser.'}
                  </>
                )}
              </p>
              <div className="space-y-2">
                {idea.steps.map((step, idx) => {
                  const checked = checkedSteps.includes(idx);
                  return (
                    <label
                      key={idx}
                      className={`flex items-start gap-3 rounded-xl border p-3 cursor-pointer transition-colors ${
                        checked ? 'border-green-200 bg-green-50' : 'border-gray-200 hover:border-green-300'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleStep(idx)}
                        className="mt-0.5 w-5 h-5 accent-green-700 shrink-0"
                      />
                      <span className={`text-sm ${checked ? 'text-gray-500 line-through' : 'text-gray-700'}`}>
                        <span className="font-medium mr-1">{idx + 1}.</span>
                        {step}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="bg-white rounded-2xl shadow-lg p-6">
              <ReportIdeaIssue
                scanId={scanId}
                ideaTitle={idea.title}
                initialReportedReasons={(idea.issue_reports || []).map((report) => report.reason)}
              />
            </div>

            {/* Verify + choose again */}
            <div className="space-y-2">
              <button
                onClick={() =>
                  router.push(
                    buildVerifyUrl({
                      scanId,
                      projectTitle: idea.title,
                      packagingType,
                      // Factor central for display on the verify
                      // page (0 = no factor figure); points are
                      // recomputed server-side either way.
                      estimatedCo2Saved: factorSaving?.central ?? 0,
                      filters,
                    }),
                  )
                }
                className="w-full bg-gradient-to-r from-green-700 to-emerald-700 hover:from-green-700 hover:to-emerald-800 text-white font-semibold py-3 px-4 rounded-xl transition-all duration-200 shadow-md"
              >
                Verify this project
              </button>
              <button
                onClick={handleChooseAgain}
                disabled={choosingAgain}
                className="w-full text-sm font-medium text-green-700 hover:text-green-700 disabled:opacity-50 py-1"
              >
                {choosingAgain ? 'Loading ideas…' : 'Pick another idea'}
              </button>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

// Main export with suspense boundary
export default function ProjectPage() {
  return (
    <Suspense fallback={<ProjectLoading />}>
      <ProjectContent />
    </Suspense>
  );
}
