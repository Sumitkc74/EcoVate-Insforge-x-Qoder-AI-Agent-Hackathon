/**
 * Results Page
 * 
 * Displays scan results with 4 tabs: Product Details, Environmental Impact, DIY Upcycling, Recycling.
 */

'use client';

import { useState, useEffect, useCallback, useMemo, useRef, useSyncExternalStore, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { type ScanResult, type DIYIdea } from '@/lib/data/supabase';
import { allSupplies, applyFiltersToSearchParams, filterAndRankIdeas, filtersActive, filtersFromSearchParams, missingSuppliesLabel, relaxationHint, supplyGroups, withEffectiveRequirements, type DiyFilters } from '@/lib/diy-filters';
import { filterFeasibleIdeas } from '@/lib/diy-feasibility';
import { scanSourceLabel } from '@/lib/scan-source';
import { getCurrentIdentity, authedFetch, readApiJson } from '@/lib/auth/client-auth';
import { signInWithGoogle } from '@/lib/auth/auth';
import { buildProjectUrl, displayScanName } from '@/lib/diy-continue';
import { isSavedScanId, mayRenderDataParam, scanResultFromStored } from '@/lib/results-scan';
import { getRecyclingGuidance, recyclabilityExplanation, contaminationGuidance, RECYCLING_LOCAL_RULES_NOTE, cityRecyclingSearchUrl } from '@/lib/recycling-guidance';
import { municipalRulesForPlace } from '@/lib/municipal-recycling';
import { diySafetyWarnings } from '@/lib/diy-safety';
import { earth911RecyclingSearchUrl, RECYCLE_PLACE_STORAGE_KEY } from '@/lib/local-recycling';
import { getSeattleRules, isSeattlePlace, SEATTLE_GENERAL_RULES, SEATTLE_RULES_SOURCE } from '@/lib/seattle-recycling';
import { diyPointsForFactorSaving, environmentalImpactMetrics, formatCo2eRange, formatWeightEstimate, uncertaintyRange, EMISSION_FACTOR_REFERENCES, UPCYCLE_ESTIMATE_LABEL } from '@/lib/emission-factors';
import { correctionFromScanRow, correctionImpact } from '@/lib/scan-corrections';
import UserMenu from '@/components/UserMenu';
import { applyDisposalClarificationAnswer, assessCanonicalDisposal, disposalClarification, disposalLabel, localEligibilityLabel, materialRecyclabilityLabel, recyclingBenefitStatus, type CanonicalDisposalInput, type DisposalClarificationKind } from '@/lib/disposal';
import { materialCompositionNote, normalizeMaterialShares } from '@/lib/primary-material';
import ReportIdeaIssue from '@/components/ReportIdeaIssue';
import { retryIcon } from '@/components/action-buttons';
import { noteSuppliesBaseUpdatedAt, pushSupplies } from '@/lib/supplies-sync';

// Loading fallback
function ResultsLoading() {
  return (
    <div className="min-h-screen flex items-center justify-center">
      <div className="animate-spin w-8 h-8 border-4 border-green-500 border-t-transparent rounded-full"></div>
    </div>
  );
}

// Main results component
function ResultsContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  // Tab rides in the URL (deep links, back from /project); a tap
  // records an override keyed by the param it writes, so URL
  // changes (back/forward) still win over a stale tap.
  const tabParam = searchParams.get('tab');
  const urlTab: 'details' | 'impact' | 'diy' | 'recycle' =
    tabParam === 'diy' || tabParam === 'impact' || tabParam === 'recycle' ? tabParam : 'details';
  const [tabOverride, setTabOverride] = useState<{
    param: string | null;
    tab: 'details' | 'impact' | 'diy' | 'recycle';
  } | null>(null);
  const activeTab = tabOverride && tabOverride.param === tabParam ? tabOverride.tab : urlTab;
  const scanId = searchParams.get('scanId') || '';
  // Unsaved temp_ scan data rides in the URL and is parsed during
  // render; a saved scan's data comes from the ownership-checked
  // API (and corrections/idea refreshes replace it) via an
  // override keyed by scan id, so a different scan never shows
  // the previous scan's data.
  const dataParam = searchParams.get('data');
  const tempScanData = useMemo<ScanResult | null>(() => {
    if (!dataParam || !mayRenderDataParam(scanId || null)) return null;
    try {
      return JSON.parse(dataParam) as ScanResult;
    } catch {
      console.error('Failed to parse scan data');
      return null;
    }
  }, [dataParam, scanId]);
  const [scanDataOverride, setScanDataOverride] = useState<{
    scanId: string;
    data: ScanResult | null;
  } | null>(null);
  const scanData =
    scanDataOverride && scanDataOverride.scanId === scanId ? scanDataOverride.data : tempScanData;
  const setScanData = useCallback(
    (data: ScanResult | null) => setScanDataOverride({ scanId, data }),
    [scanId],
  );
  // Saved scans load from the ownership-checked API; until that
  // answers (or refuses) nothing from the URL renders.
  const [scanLoadState, setScanLoadState] = useState<'idle' | 'loading' | 'denied'>('idle');
  const fetchedScanRef = useRef<string>('');
  const [selectedDIY, setSelectedDIY] = useState<DIYIdea | null>(null);
  // Write the current query params back with a change applied:
  // replace, not push — a filter or tab change is not a new page
  // in history. Other params are preserved, so a refresh keeps
  // the filters and the tab too. A saved scan's legacy data param
  // is stripped, never preserved.
  const replaceUrlParams = (mutate: (params: URLSearchParams) => void) => {
    const params = new URLSearchParams(searchParams.toString());
    if (isSavedScanId(params.get('scanId'))) params.delete('data');
    mutate(params);
    router.replace(`/results?${params.toString()}`, { scroll: false });
  };
  const updateActiveTab = (tab: 'details' | 'impact' | 'diy' | 'recycle') => {
    setTabOverride({ param: tab === 'details' ? null : tab, tab });
    replaceUrlParams((params) => {
      if (tab === 'details') params.delete('tab');
      else params.set('tab', tab);
    });
  };
  // "Use what I have" filters (DIY tab): time budget, no extra
  // supplies, no cutting. Applied client-side to the scan's own
  // ideas. A refresh with filters active re-asks the AI with the
  // constraints in the prompt, then still filters the returned
  // batch. Changing a filter clears the selection, so
  // Start Project can never point at an idea the filter just hid.
  // Filters start from the URL, so going back from /project or
  // /verify restores them; every change writes them back.
  const [diyFilters, setDiyFilters] = useState<DiyFilters>(() => filtersFromSearchParams(searchParams));
  const updateDiyFilters = (next: DiyFilters) => {
    setDiyFilters(next);
    setSelectedDIY(null);
    replaceUrlParams((params) => applyFiltersToSearchParams(params, next));
  };
  // Supplies the user already owns, ticked in the picker below.
  // The browser copy is the instant store; the server copy (one row
  // per user) is what follows them across browsers. Changing the
  // picks clears the selection, like the filters — the ranking can
  // reorder the ideas, so Start Project can never point at a stale
  // order. The browser key is scoped to the signed-in user: the old
  // global key let one account's picks load into another account
  // sharing the browser (and push up to its server row). A legacy
  // global key's picks belong to no known user, so they are never
  // trusted into a signed-in account — the server copy is the
  // source of truth once it exists. Signed-out visitors keep the
  // legacy key, since they have no account to scope to.
  const OWNED_SUPPLIES_KEY = 'ecovate-owned-supplies';
  // The signed-in user's id (undefined until the identity check
  // answers, null when signed out): scopes the browser key above.
  const [suppliesUserId, setSuppliesUserId] = useState<string | null | undefined>(undefined);
  const suppliesKey = suppliesUserId
    ? `${OWNED_SUPPLIES_KEY}:${suppliesUserId}`
    : OWNED_SUPPLIES_KEY;
  // Browser copy for the current key, read once identity is known
  // (undefined until then, so nothing loads into the wrong
  // account); server wins / user toggles land in a keyed override.
  const localSupplies = useMemo<string[]>(() => {
    if (suppliesUserId === undefined) return [];
    try {
      const saved = JSON.parse(localStorage.getItem(suppliesKey) || '[]');
      return Array.isArray(saved)
        ? saved.filter((item): item is string => typeof item === 'string')
        : [];
    } catch {
      // Corrupt saved state: start with nothing owned.
      return [];
    }
  }, [suppliesUserId, suppliesKey]);
  const [ownedOverride, setOwnedOverride] = useState<{ key: string; supplies: string[] } | null>(null);
  const ownedSupplies =
    ownedOverride && ownedOverride.key === suppliesKey ? ownedOverride.supplies : localSupplies;
  const setOwnedSupplies = useCallback(
    (supplies: string[]) => setOwnedOverride({ key: suppliesKey, supplies }),
    [suppliesKey],
  );
  // Whether the server holds these picks (null until the sync check
  // answers): the page says where the picks live.
  const [suppliesSynced, setSuppliesSynced] = useState<boolean | null>(null);
  // Whether the signed-in user is a guest (null until the identity
  // check answers): a guest account lives in this browser only, so
  // it never gets the cross-device wording.
  const [isGuest, setIsGuest] = useState<boolean | null>(null);
  // City/ZIP for the Recycle tab's local search: stored only in
  // this browser (localStorage), never sent to EcoVate's servers.
  // It fills the Earth911 link (material + place) and the city
  // guide fallback search, both of which open in a new tab.
  const storedRecycleCity = useSyncExternalStore(
    () => () => {},
    () => {
      try {
        return localStorage.getItem(RECYCLE_PLACE_STORAGE_KEY) || '';
      } catch {
        // Storage blocked: the field just starts empty.
        return '';
      }
    },
    () => '',
  );
  const [recycleCityOverride, setRecycleCity] = useState<string | null>(null);
  const recycleCity = recycleCityOverride ?? storedRecycleCity;
  const updateRecycleCity = (value: string) => {
    setRecycleCity(value);
    try {
      if (value.trim()) localStorage.setItem(RECYCLE_PLACE_STORAGE_KEY, value);
      else localStorage.removeItem(RECYCLE_PLACE_STORAGE_KEY);
    } catch {
      // Storage full or blocked: the place just doesn't persist.
    }
  };
  useEffect(() => {
    // No identity yet: the browser key depends on who is signed
    // in, so the picks load once the identity check answers.
    if (suppliesUserId === undefined) return;
    // Sync with the server copy: the server wins when it has picks
    // (another browser), otherwise the browser copy is pushed up
    // once. A missing table just leaves the browser copy in place.
    authedFetch('/api/supplies')
      .then((response) => readApiJson(response).then((result) => ({ response, result })))
      .then(({ response, result }) => {
        if (!response.ok || !result.success) return;
        if (!result.serverAvailable) {
          setSuppliesSynced(false);
          return;
        }
        noteSuppliesBaseUpdatedAt(result.updatedAt);
        const serverSupplies = Array.isArray(result.supplies)
          ? result.supplies.filter((s: unknown): s is string => typeof s === 'string' && s.trim() !== '')
          : [];
        if (serverSupplies.length > 0) {
          setOwnedSupplies(serverSupplies);
          try {
            localStorage.setItem(suppliesKey, JSON.stringify(serverSupplies));
          } catch {
            // Storage full or blocked; the server copy stands.
          }
          setSuppliesSynced(true);
        } else if (localSupplies.length > 0) {
          void pushSupplies(localSupplies).then((up) => {
            if (up !== null) setSuppliesSynced(up);
          });
        } else {
          setSuppliesSynced(true);
        }
      })
      .catch(() => {
        // A failed sync leaves the browser copy as the picks.
      });
  }, [suppliesUserId, suppliesKey, localSupplies, setOwnedSupplies]);
  const toggleSupply = (supply: string) => {
    const next = ownedSupplies.includes(supply)
      ? ownedSupplies.filter((s) => s !== supply)
      : [...ownedSupplies, supply];
    setOwnedSupplies(next);
    setSelectedDIY(null);
    try {
      localStorage.setItem(suppliesKey, JSON.stringify(next));
    } catch {
      // Storage full or blocked: the picks just don't persist.
    }
    void pushSupplies(next).then((up) => {
      if (up !== null) setSuppliesSynced(up);
    });
  };
  const clearSupplies = () => {
    setOwnedSupplies([]);
    setSelectedDIY(null);
    try {
      localStorage.removeItem(suppliesKey);
    } catch {
      // Nothing to clear.
    }
    void pushSupplies([]).then((up) => {
      if (up !== null) setSuppliesSynced(up);
    });
  };
  // Feasibility first: an older stored or URL-carried idea that
  // this packaging cannot support is dropped before display, so
  // the user may see fewer than three ideas. The filters then
  // leave the ideas that fit, fewest missing supplies first when
  // the picker is active, then quickest and simplest. The
  // effective lists add any required item named only in a step, so
  // an older stored idea cannot claim it needs nothing extra.
  const storedVisibleIdeas = (scanData?.diy_ideas || []).filter((idea) => !idea.reported_example && !idea.chosen_snapshot);
  const feasibleIdeas = filterFeasibleIdeas(
    storedVisibleIdeas,
    scanData?.packaging_type,
    scanData?.detected_materials || [],
  );
  const visibleIdeas = filterAndRankIdeas(feasibleIdeas, diyFilters, ownedSupplies)
    .map(withEffectiveRequirements);
  // Recycle tab: guidance per detected material. The breakdown's
  // names are the research agent's canonical ones, so they match the
  // guidance table; fall back to the scan's material list. The
  // packaging type rides along so a lined carton shows the single
  // assembled-carton entry instead of one line per layer.
  const recyclingMaterials =
    scanData?.material_breakdown && scanData.material_breakdown.length > 0
      ? scanData.material_breakdown.map((item) => item.material)
      : scanData?.detected_materials ?? [];
  const recyclingEntries = getRecyclingGuidance(recyclingMaterials, scanData?.packaging_type);
  // Seattle pilot: only when the saved city/ZIP is Seattle.
  // Rules are hand-curated from seattle.gov (see
  // lib/seattle-recycling.ts); anywhere else keeps the
  // generic guidance + Earth911 link above.
  const seattleRules = isSeattlePlace(recycleCity)
    ? getSeattleRules(recyclingMaterials, scanData?.packaging_type)
    : [];
  // Interactive disposal clarification: when the route is still
  // undecided, one targeted question with answer buttons. An
  // answer updates the canonical input in this browser and the
  // recommendation below recomputes from the same deterministic
  // rules — no rescan, no AI. That update is TEMPORARY and
  // labelled as such; "Save corrected details" sends the
  // answers to /api/scan-clarification, which replays them
  // over the stored input, persists the observations and
  // recalculates the dependent figures. A different scan
  // starts from its own observations again. Answers are keyed
  // by scan id: a different scan derives the empty state
  // again, no reset effect needed.
  const [clarificationState, setClarificationState] = useState<{
    scanId: string;
    input: CanonicalDisposalInput | null;
    answered: DisposalClarificationKind[];
    answers: { kind: DisposalClarificationKind; optionId: string }[];
    note: string | null;
  }>({ scanId: '', input: null, answered: [], answers: [], note: null });
  const clarificationForScan =
    clarificationState.scanId === scanId
      ? clarificationState
      : { scanId, input: null, answered: [], answers: [], note: null };
  const clarifiedDisposalInput = clarificationForScan.input;
  const answeredClarifications = clarificationForScan.answered;
  const clarificationNote = clarificationForScan.note;
  // Jurisdiction-aware disposal: recomputed here, in the
  // browser, from the saved place (which never leaves this
  // browser) plus the item form. The server-side assessment
  // has no place, so it stays jurisdiction-blind fail-safe;
  // typing a covered city/ZIP above refines the route live.
  const baseDisposalInput: CanonicalDisposalInput | null = scanData?.disposal_input
    ?? (scanData?.disposal
      ? {
          physical_material: scanData.disposal.physical_material,
          contamination: scanData.material_condition ?? scanData.disposal.contamination,
          item: scanData.product_name,
          packaging_type: scanData.packaging_type,
        }
      : null);
  const effectiveDisposalInput = clarifiedDisposalInput ?? baseDisposalInput;
  const effectiveDisposal = effectiveDisposalInput
    ? assessCanonicalDisposal(effectiveDisposalInput, recycleCity)
    : scanData?.disposal;
  const clarification = disposalClarification(effectiveDisposal, answeredClarifications);
  const answerClarification = (optionId: string) => {
    if (!clarification || !effectiveDisposalInput) return;
    // "Parts come apart" reopens what the separated part is
    // made of and its condition, so those may be asked again.
    const kept = clarification.kind === 'separability' && optionId === 'separable'
      ? answeredClarifications.filter((kind) => kind !== 'material' && kind !== 'condition')
      : answeredClarifications;
    setClarificationState({
      scanId,
      input: applyDisposalClarificationAnswer(effectiveDisposalInput, clarification.kind, optionId),
      answered: [...kept, clarification.kind],
      answers: [...clarificationForScan.answers, { kind: clarification.kind, optionId }],
      note: optionId === 'not_sure'
        ? 'Kept the safer recommendation. This is temporary — not saved yet.'
        : 'Updated from your answer. This is temporary — not saved yet.',
    });
  };
  const resetClarification = () => {
    setClarificationState({ scanId, input: null, answered: [], answers: [], note: null });
  };
  const [clarificationSaving, setClarificationSaving] = useState(false);
  const [clarificationSaveNote, setClarificationSaveNote] = useState<string | null>(null);
  const saveClarification = async () => {
    if (!scanId || scanId.startsWith('temp_') || clarificationForScan.answers.length === 0) return;
    setClarificationSaving(true);
    setClarificationSaveNote(null);
    try {
      const response = await authedFetch('/api/scan-clarification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scanId, answers: clarificationForScan.answers }),
      });
      const result = await readApiJson(response);
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Could not save your corrected details');
      }
      if (scanData) {
        // Refresh every dependent figure from the saved
        // response: disposal, materials, footprint, score and
        // breakdown now price the corrected observations.
        // A corrected null is a real result (unknown), not a
        // missing field: it must replace the old figure, never
        // fall back to it. Only an absent key keeps the old
        // value (older response shape).
        const pick = <T,>(key: string, fallback: T): T =>
          (key in result ? (result[key] as T) : fallback);
        setScanData({
          ...scanData,
          detected_materials: pick('materials', scanData.detected_materials),
          material_condition: pick('materialCondition', scanData.material_condition),
          disposal: pick('disposal', scanData.disposal),
          disposal_input: pick('disposalInput', scanData.disposal_input),
          carbon_footprint_kg: pick('carbonFootprintKg', scanData.carbon_footprint_kg),
          recyclability_score: pick('recyclabilityScore', scanData.recyclability_score),
          estimated_weight_kg: pick('estimatedWeightKg', scanData.estimated_weight_kg),
          weight_estimate: pick('weightEstimate', null),
          material_breakdown: pick('materialBreakdown', scanData.material_breakdown),
          material_breakdown_basis: pick('materialBreakdownBasis', scanData.material_breakdown_basis),
          material_breakdown_estimated: pick('materialBreakdownEstimated', scanData.material_breakdown_estimated),
          material_breakdown_note: pick('materialBreakdownNote', scanData.material_breakdown_note),
          corrected_weight_kg: pick('correctedWeightKg', null),
          corrected_material_breakdown: pick('correctedMaterialBreakdown', null),
        });
      }
      resetClarification();
      setClarificationSaveNote(
        result.saveWarning
          ? `Saved. ${result.saveWarning}`
          : 'Saved. Reopening this scan keeps your corrected details and figures.',
      );
    } catch (e) {
      setClarificationSaveNote((e as Error).message);
    } finally {
      setClarificationSaving(false);
    }
  };
  // Material recycling potential: a material-based hypothetical
  // (published factor table, estimated weight/split) that does
  // NOT change when the place changes. Whether it may count as
  // a saving depends on the route here (recyclingBenefitStatus):
  // only an accepted recycling route makes it countable, and
  // only if the item is actually recycled. Null when no
  // material has a factor — no figure is invented.
  const weightRange = scanData?.weight_estimate
    ? { low: scanData.weight_estimate.lowKg, central: scanData.weight_estimate.centralKg, high: scanData.weight_estimate.highKg }
    : null;
  // One metrics calculation for every Impact figure and the
  // points preview (environmentalImpactMetrics): a saved
  // correction prices on its own weight/shares with no assumed
  // weight range, and points carry the same reward cap the
  // award applies — the preview used to skip that cap.
  const savedCorrection = scanData
    ? correctionFromScanRow({
        materials: scanData.detected_materials,
        corrected_weight_kg: scanData.corrected_weight_kg,
        corrected_material_breakdown: scanData.corrected_material_breakdown,
      })
    : null;
  const impactMetrics = scanData && (scanData.material_breakdown?.length || 0) > 0 &&
      (savedCorrection || scanData.estimated_weight_kg != null)
    ? environmentalImpactMetrics({
        materials: scanData.detected_materials,
        packagingType: scanData.packaging_type,
        sizeBand: scanData.packaging_size_band,
        corrected: savedCorrection,
        breakdown: scanData.material_breakdown || [],
        weightKg: scanData.estimated_weight_kg,
        weightRangeKg: savedCorrection ? null : weightRange,
      })
    : null;
  const recyclingPotential = impactMetrics?.recycling ?? null;
  const benefitStatus = recyclingBenefitStatus(effectiveDisposal);
  // Upcycle route, separate from recycling: landfill diversion
  // plus a disclosed half-displacement production scenario
  // (lib/emission-factors). The two potentials are alternatives
  // for one item and are never added together.
  const upcyclePotential = impactMetrics?.upcycle ?? null;
  // Same factor basis for the production footprint, only to
  // surface its known share: a material with no published
  // factor contributes nothing to the figure, and the Impact
  // tab says what share of the packaging it covers (mirrors
  // the potential-saving note below).
  const productionEstimate = impactMetrics?.production ?? null;
  // A DIY project's estimated saving and points use the
  // UPCYCLE basis above (not the recycling figure), recomputed
  // server-side — the AI idea's own CO2 estimate is not shown
  // as the saving and never drives points. Completion can be
  // verified; the saving itself stays an estimate.
  const diyPointsIfVerified = impactMetrics?.pointsIfVerified ?? diyPointsForFactorSaving(null);
  // Weight/material corrections (Impact tab): validated and
  // persisted via /api/scan-corrections, which recalculates the
  // footprint and points basis. Until the correction columns
  // exist server-side, the API says persisted:false and the
  // correction is labelled preview-only here.
  // Keyed by scan + product: a different scan starts from its
  // own assumed figures again, no reset effect needed.
  const correctionKey = `${scanId}\n${scanData?.product_name ?? ''}`;
  const [correctionState, setCorrectionState] = useState<{
    key: string;
    weightG: string | null;
    shares: string[] | null;
  }>({ key: '', weightG: null, shares: null });
  const correctionForScan =
    correctionState.key === correctionKey
      ? correctionState
      : { key: correctionKey, weightG: null, shares: null };
  const correctedWeightG = correctionForScan.weightG;
  const correctedShares = correctionForScan.shares;
  // Functional updates: save/reset clears weight and shares in
  // the same tick, and a stale spread would resurrect the first.
  const setCorrectedWeightG = (weightG: string | null) =>
    setCorrectionState((prev) => ({
      ...(prev.key === correctionKey ? prev : correctionForScan),
      weightG,
    }));
  const setCorrectedShares = (shares: string[] | null) =>
    setCorrectionState((prev) => ({
      ...(prev.key === correctionKey ? prev : correctionForScan),
      shares,
    }));
  const breakdown = scanData?.material_breakdown ?? [];
  const assumedWeightG =
    scanData?.estimated_weight_kg != null ? Math.round(scanData.estimated_weight_kg * 1000) : null;
  const weightGText = correctedWeightG ?? (assumedWeightG != null ? String(assumedWeightG) : '');
  const shareTexts = breakdown.map(
    (item, i) => correctedShares?.[i] ?? String(item.percentage),
  );
  const parsedWeightG = Number(weightGText);
  const weightValid =
    weightGText.trim() !== '' && Number.isFinite(parsedWeightG) && parsedWeightG >= 1 && parsedWeightG <= 5000;
  const parsedShares = shareTexts.map((text) => Number(text));
  const sharesValid = parsedShares.every(
    (share) => Number.isFinite(share) && share >= 0 && share <= 100,
  );
  const shareSum = parsedShares.reduce((sum, share) => sum + (Number.isFinite(share) ? share : 0), 0);
  // Same normalizer the server validates with, so the preview
  // shares are exactly the shares that would save.
  const correctedBreakdown =
    sharesValid && shareSum > 0
      ? normalizeMaterialShares(breakdown.map((item, i) => ({
          material: item.material,
          percentage: parsedShares[i],
        })))
      : null;
  // Preview through correctionImpact — the exact function the
  // saved correction and (via environmentalImpactMetrics) the
  // reward use. The footprint preview used to scale the old
  // footprint by the weight ratio, ignoring share changes,
  // and points skipped the reward cap.
  const correctedImpact =
    correctedBreakdown && weightValid
      ? correctionImpact(
          { weightKg: parsedWeightG / 1000, breakdown: correctedBreakdown },
          {
            materials: scanData?.detected_materials,
            packagingType: scanData?.packaging_type,
            sizeBand: scanData?.packaging_size_band,
          },
        )
      : null;
  const correctedRecyclingPotential = correctedImpact?.recycling ?? null;
  const correctedUpcyclePotential = correctedImpact?.upcycle ?? null;
  const [correctionSaving, setCorrectionSaving] = useState(false);
  const [correctionNote, setCorrectionNote] = useState<string | null>(null);
  const saveCorrection = async () => {
    if (!correctedBreakdown || !weightValid || !scanId || scanId.startsWith('temp_')) return;
    setCorrectionSaving(true);
    setCorrectionNote(null);
    try {
      const response = await authedFetch('/api/scan-corrections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scanId,
          weightGrams: parsedWeightG,
          shares: correctedBreakdown,
        }),
      });
      const result = await readApiJson(response);
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Could not save the correction');
      }
      setCorrectionNote(
        result.persisted
          ? `Saved. Footprint and points preview now use your numbers (${result.pointsIfVerified} points if a project is verified; the final award is set at verification).`
          : 'Preview only — the server cannot store corrections yet, so your saved scan is unchanged.',
      );
      if (result.persisted && scanData) {
        // Refresh every derived metric from the saved response:
        // leaving weight_estimate in place kept the assumed
        // range in the ranges/text, and the score, corrected
        // basis, and intensities went stale until a reload.
        setScanData({
          ...scanData,
          estimated_weight_kg: result.correctedWeightKg,
          weight_estimate: null,
          corrected_weight_kg: result.correctedWeightKg,
          corrected_material_breakdown: result.correctedMaterialBreakdown,
          recyclability_score: 'recyclabilityScore' in result ? result.recyclabilityScore : scanData.recyclability_score,
          material_breakdown: (result.materialBreakdown || result.correctedMaterialBreakdown || []).map(
            (b: { material: string; percentage: number; carbon_intensity?: number }) => ({
              ...b,
              carbon_intensity: b.carbon_intensity ?? scanData.material_breakdown.find(
                (m) => m.material === b.material,
              )?.carbon_intensity,
            }),
          ),
          carbon_footprint_kg: result.carbonFootprintKg,
          material_breakdown_basis: 'materialBreakdownBasis' in result ? result.materialBreakdownBasis : 'user_corrected',
          material_breakdown_estimated: 'materialBreakdownEstimated' in result ? result.materialBreakdownEstimated : false,
          material_breakdown_note: 'materialBreakdownNote' in result ? result.materialBreakdownNote : materialCompositionNote('user_corrected', breakdown.length),
        });
        setCorrectedWeightG(null);
        setCorrectedShares(null);
      }
    } catch (e) {
      setCorrectionNote((e as Error).message);
    } finally {
      setCorrectionSaving(false);
    }
  };
  const correctedProduction = correctedImpact?.production ?? null;
  const correctionsChanged =
    correctedWeightG !== null || correctedShares !== null;
  const resetCorrections = () => {
    setCorrectedWeightG(null);
    setCorrectedShares(null);
  };
  // Signed-in user for the header menu (name + Sign out dropdown).
  const [headerUser, setHeaderUser] = useState<{
    name: string | null;
    email: string | null;
    avatar: string | null;
    hasCustomAvatar?: boolean;
  } | null>(null);
  const saveError = searchParams.get('saveError');
  // Degraded save: the scan saved, but some fields could not be
  // stored yet (a migration has not run). Shown as its own
  // warning, never folded into the not-saved error above.
  const saveWarning = searchParams.get('saveWarning');
  const apiVersion = searchParams.get('version') || '';
  const imageUploadError = searchParams.get('imageUploadError');
  const detailWarning = searchParams.get('detailWarning');
  const visionFallback = searchParams.get('visionFallback');
  // Parts of the scan that failed (research, DIY): shown as a banner
  // instead of presenting partial figures as a full success.
  const scanErrors = useMemo<string[]>(() => {
    try {
      const parsed = JSON.parse(searchParams.get('errors') || '[]');
      return Array.isArray(parsed)
        ? parsed.filter((item): item is string => typeof item === 'string')
        : [];
    } catch {
      return [];
    }
  }, [searchParams]);

  useEffect(() => {
    const dataParam = searchParams.get('data');
    const idParam = searchParams.get('scanId');

    if (isSavedScanId(idParam)) {
      // Saved scan: never render the URL data param (bearer data,
      // no ownership check). Strip it and fetch by scanId with
      // auth; the API refuses scans that are not the caller's.
      if (dataParam) {
        const params = new URLSearchParams(searchParams.toString());
        params.delete('data');
        // replaceState, not router.replace: stripping must happen
        // even though only the query changes.
        window.history.replaceState(null, '', `/results?${params.toString()}`);
      }
      if (fetchedScanRef.current !== idParam) {
        fetchedScanRef.current = idParam as string;
        setScanLoadState('loading');
        void (async () => {
          try {
            const response = await authedFetch(
              `/api/diy-ideas?scanId=${encodeURIComponent(idParam as string)}&storedOnly=1`,
            );
            const result = await readApiJson(response);
            const mapped = response.ok && result.success ? scanResultFromStored(result) : null;
            if (!mapped) {
              setScanData(null);
              setScanLoadState('denied');
              return;
            }
            setScanData(mapped);
            setScanLoadState('idle');
          } catch {
            setScanData(null);
            setScanLoadState('denied');
          }
        })();
      }
    }
    // Unsaved temp_ scan data, the tab, and the URL-carried
    // notices are derived from searchParams during render above.
    // Signed-in user for the header menu (name + Sign out dropdown).
    getCurrentIdentity().then((identity) => {
      if (identity) {
        setHeaderUser({
          name: identity.name,
          email: identity.email,
          avatar: identity.avatar,
          hasCustomAvatar: identity.hasCustomAvatar ?? false,
        });
        setIsGuest(identity.isAnonymous);
        setSuppliesUserId(identity.id ?? null);
      } else {
        // Signed out: the legacy browser key is the only store.
        setSuppliesUserId(null);
      }
    }).catch(() => {
      setSuppliesUserId(null);
    });
  }, [searchParams, router, setScanData]);

  const handleDIYSelect = (diy: DIYIdea) => {
    // Tapping only highlights the idea; the choice is recorded when
    // the user taps Start Project or Upload later, so re-tapping
    // ideas does not create a row per tap.
    setSelectedDIY(diy);
  };

  // Refreshing ideas: the user explicitly asked for a fresh set,
  // so the AI runs again and the stored set is replaced. The
  // ideas shown otherwise are the scan's own — generated on the
  // first open of this tab and stored on the scan row — and
  // "Add DIY" later shows those same three. Both refresh buttons
  // ("Get different ideas" and the empty state's "Generate ideas
  // that fit these filters") run the same request, with the
  // active filters riding along so the new batch is asked to fit
  // them; the client still filters the returned batch, because
  // the model can miss. Each refresh costs one idea refresh.
  const [isRefreshingIdeas, setIsRefreshingIdeas] = useState(false);
  const [refreshIdeasError, setRefreshIdeasError] = useState<string | null>(null);
  // A refresh (plain or fitted) replaces the stored set; the
  // results page re-reads stored ideas from the server on load,
  // so going back from /verify shows the refreshed set.
  const replaceIdeasInUrl = (nextIdeas: DIYIdea[]) => {
    if (!scanData) return;
    const next = { ...scanData, diy_ideas: nextIdeas };
    setScanData(next);
    // Ideas are stored on the scan row server-side; never put scan
    // data back in the URL (bearer data). Strip any legacy param.
    // Keep tab=diy explicit: this request can finish from a closure
    // created before the tab navigation landed, and replacing with
    // those older params dropped the tab and bounced the page back
    // to Details. Skip the navigation entirely when nothing changes.
    const params = new URLSearchParams(searchParams.toString());
    params.delete('data');
    params.set('tab', 'diy');
    if (params.toString() !== searchParams.toString()) {
      router.replace(`/results?${params.toString()}`, { scroll: false });
    }
  };
  const runRefresh = async (setLoading: (loading: boolean) => void) => {
    if (!scanId || scanId.startsWith('temp_')) return;
    setLoading(true);
    setRefreshIdeasError(null);
    try {
      const params = new URLSearchParams({ scanId, refresh: '1' });
      if (diyFilters.maxMinutes !== null) params.set('maxMinutes', String(diyFilters.maxMinutes));
      if (diyFilters.noExtraSupplies) params.set('noSupplies', '1');
      if (diyFilters.noCutting) params.set('noCutting', '1');
      const response = await authedFetch(`/api/diy-ideas?${params.toString()}`);
      const result = await readApiJson(response);
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Could not load different ideas');
      }
      replaceIdeasInUrl(result.diyIdeas || []);
      setSelectedDIY(null);
    } catch (e) {
      setRefreshIdeasError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };
  const handleRefreshIdeas = () => void runRefresh(setIsRefreshingIdeas);

  // DIY ideas load separately from the scan: the scan saves
  // identification + research only, and this tab generates the
  // ideas on first open. A failed generation keeps the rest of
  // the results and shows Try again here — it never fails the
  // scan. Each generation costs one idea refresh, exactly like
  // "Get different ideas".
  const [isLoadingIdeas, setIsLoadingIdeas] = useState(false);
  const [loadIdeasError, setLoadIdeasError] = useState<string | null>(null);
  // Guards the auto-load so one open spends exactly one refresh:
  // without it a re-render (or StrictMode's double effect in dev)
  // would fire the generation twice.
  const ideasLoadAttemptedRef = useRef(false);
  const ideasLoadInFlightRef = useRef(false);
  const loadIdeas = async () => {
    if (!scanId || scanId.startsWith('temp_') || ideasLoadInFlightRef.current) return;
    ideasLoadInFlightRef.current = true;
    setIsLoadingIdeas(true);
    setLoadIdeasError(null);
    try {
      const response = await authedFetch(`/api/diy-ideas?scanId=${encodeURIComponent(scanId)}`);
      const result = await readApiJson(response);
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Could not generate DIY ideas');
      }
      replaceIdeasInUrl(result.diyIdeas || []);
      setSelectedDIY(null);
    } catch (e) {
      setLoadIdeasError((e as Error).message);
    } finally {
      ideasLoadInFlightRef.current = false;
      setIsLoadingIdeas(false);
    }
  };
  // First open of the DIY tab with no ideas yet: generate them.
  // loadIdeas is deliberately not in the deps: the ref above is
  // the real guard, and the effect always runs with the fresh
  // closure when its listed deps change.
  useEffect(() => {
    if (activeTab !== 'diy') return;
    if (feasibleIdeas.length > 0) return;
    if (!scanId || scanId.startsWith('temp_')) return;
    if (ideasLoadAttemptedRef.current) return;
    ideasLoadAttemptedRef.current = true;
    void loadIdeas();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, scanData, scanId]);

  // The empty state's "Generate ideas that fit these filters":
  // the same refresh as "Get different ideas" (runRefresh above),
  // with its own loading state for its own label. A new batch can
  // still come back with zero matches — the model can miss — and
  // the empty state says so.
  const [isGeneratingFitting, setIsGeneratingFitting] = useState(false);
  const handleGenerateFittingIdeas = () => {
    if (!filtersActive(diyFilters)) return;
    void runRefresh(setIsGeneratingFitting);
  };

  // Record the chosen idea (title and packaging type) so it can
  // be resumed later from the dashboard or History. Awaited by
  // the handlers below: /api/verify requires this saved choice,
  // so the row must exist before navigating. No CO2 number is
  // sent — the server derives the factor-based saving itself.
  const logSelection = async (diy: DIYIdea): Promise<void> => {
    await authedFetch('/api/actions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scanId,
        actionType: 'diy_selected',
        projectTitle: diy.title,
        packagingType: scanData?.packaging_type,
      }),
    }).catch(console.error);
  };

  const handleSaveForLater = async () => {
    if (selectedDIY) {
      await logSelection(selectedDIY);
      router.push('/dashboard');
    }
  };

  // Start Project opens the project page — materials, steps and
  // checklist — the same page Upload later → Continue opens, not
  // the verification screen: the instructions come first and the
  // user opens verification from there when ready. The choice is
  // still logged first, so the project shows on the dashboard as
  // a Continue item either way.
  const handleStartProject = async () => {
    if (selectedDIY && scanData) {
      await logSelection(selectedDIY);
      router.push(buildProjectUrl({ scanId, projectTitle: selectedDIY.title, filters: diyFilters }));
    }
  };

  if (!scanData) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <p className="text-gray-600 mb-4">
            {scanLoadState === 'loading'
              ? 'Loading your scan…'
              : scanLoadState === 'denied'
                ? 'This scan is not available on your account.'
                : 'No scan data found'}
          </p>
          <button
            onClick={() => router.push('/scan')}
            className="bg-green-700 text-white px-4 py-2 rounded-lg"
          >
            Go Back to Scan
          </button>
        </div>
      </div>
    );
  }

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
            <span className="font-bold text-gray-900">Scan Results</span>
          </div>
          <UserMenu
            user={headerUser}
            onNameChange={(name) => setHeaderUser((prev) => (prev ? { ...prev, name } : prev))}
            onAvatarChange={(avatar, hasCustomAvatar) => setHeaderUser((prev) => (prev ? { ...prev, avatar, hasCustomAvatar } : prev))}
          />
        </div>
      </header>

      {/* Product Header */}
      <main className="max-w-md mx-auto px-4 py-6">
        {(saveError || scanId.startsWith('temp_')) && (
          <div className="bg-red-50 border border-red-200 rounded-2xl p-4 mb-6">
            <p className="text-sm font-semibold text-red-700">This scan was not saved to your history.</p>
            {saveError && <p className="text-sm text-red-600 mt-1">{saveError}</p>}
            {apiVersion && <p className="text-xs text-red-500 mt-1">Scan API: {apiVersion}</p>}
          </div>
        )}
        {saveWarning && !saveError && !scanId.startsWith('temp_') && (
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 mb-6">
            <p className="text-sm font-semibold text-amber-700">This scan was only partly saved.</p>
            <p className="text-sm text-amber-700 mt-1">{saveWarning}</p>
          </div>
        )}
        {imageUploadError && (
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 mb-6">
            <p className="text-sm font-semibold text-amber-700">Your photo could not be uploaded, so it won&apos;t show in History.</p>
            <p className="text-sm text-amber-700 mt-1">{imageUploadError}</p>
          </div>
        )}
        {detailWarning && (
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 mb-6">
            <p className="text-sm font-semibold text-amber-700">Double-check the details for this scan.</p>
            <p className="text-sm text-amber-700 mt-1">{detailWarning}</p>
          </div>
        )}
        {visionFallback && (
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 mb-6">
            <p className="text-sm font-semibold text-amber-700">This scan used the on-device reading.</p>
            <p className="text-sm text-amber-700 mt-1">{visionFallback}</p>
          </div>
        )}
        {scanErrors.length > 0 && (
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 mb-6">
            <p className="text-sm font-semibold text-amber-700">Some parts of this scan didn&apos;t work — the figures below are partial.</p>
            {scanErrors.map((err, idx) => (
              <p key={idx} className="text-sm text-amber-700 mt-1">{err}</p>
            ))}
          </div>
        )}
        <div className="bg-white rounded-2xl shadow-lg p-6 mb-6">
          <h1 className="text-xl font-bold text-gray-900 mb-1">{displayScanName(scanData.product_name, scanData.packaging_type)}</h1>
          <p className="text-gray-500 capitalize">{scanData.packaging_type}</p>
          {scanSourceLabel(scanData.scan_source) && (
            <span className="inline-block mt-2 text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-700">
              {scanSourceLabel(scanData.scan_source)}
            </span>
          )}
        </div>

        {/* Tabs */}
        <div className="bg-white rounded-2xl shadow-lg overflow-hidden">
          <div
            className="flex border-b border-gray-200"
            role="tablist"
            aria-label="Scan results"
            onKeyDown={(event) => {
              const tabs = ['details', 'impact', 'diy', 'recycle'] as const;
              const i = tabs.indexOf(activeTab);
              let next: number | null = null;
              if (event.key === 'ArrowRight') next = (i + 1) % tabs.length;
              if (event.key === 'ArrowLeft') next = (i - 1 + tabs.length) % tabs.length;
              if (event.key === 'Home') next = 0;
              if (event.key === 'End') next = tabs.length - 1;
              if (next === null) return;
              event.preventDefault();
              updateActiveTab(tabs[next]);
              document.getElementById(`tab-${tabs[next]}`)?.focus();
            }}
          >
            <button
              id="tab-details"
              role="tab"
              aria-selected={activeTab === 'details'}
              aria-controls="panel-details"
              tabIndex={activeTab === 'details' ? 0 : -1}
              onClick={() => updateActiveTab('details')}
              className={`flex-1 py-4 px-4 text-sm font-medium transition-colors ${
                activeTab === 'details'
                  ? 'text-green-700 border-b-2 border-green-700 bg-green-50'
                  : 'text-gray-500 hover:text-gray-700'
              }`}
            >
              Details
            </button>
            <button
              id="tab-impact"
              role="tab"
              aria-selected={activeTab === 'impact'}
              aria-controls="panel-impact"
              tabIndex={activeTab === 'impact' ? 0 : -1}
              onClick={() => updateActiveTab('impact')}
              className={`flex-1 py-4 px-4 text-sm font-medium transition-colors ${
                activeTab === 'impact'
                  ? 'text-green-700 border-b-2 border-green-700 bg-green-50'
                  : 'text-gray-500 hover:text-gray-700'
              }`}
            >
              Impact
            </button>
            <button
              id="tab-diy"
              role="tab"
              aria-selected={activeTab === 'diy'}
              aria-controls="panel-diy"
              tabIndex={activeTab === 'diy' ? 0 : -1}
              onClick={() => updateActiveTab('diy')}
              className={`flex-1 py-4 px-4 text-sm font-medium transition-colors ${
                activeTab === 'diy'
                  ? 'text-green-700 border-b-2 border-green-700 bg-green-50'
                  : 'text-gray-500 hover:text-gray-700'
              }`}
            >
              DIY Ideas
            </button>
            <button
              id="tab-recycle"
              role="tab"
              aria-selected={activeTab === 'recycle'}
              aria-controls="panel-recycle"
              tabIndex={activeTab === 'recycle' ? 0 : -1}
              onClick={() => updateActiveTab('recycle')}
              className={`flex-1 py-4 px-4 text-sm font-medium transition-colors ${
                activeTab === 'recycle'
                  ? 'text-green-700 border-b-2 border-green-700 bg-green-50'
                  : 'text-gray-500 hover:text-gray-700'
              }`}
            >
              Recycle
            </button>
          </div>

          {/* Tab Content */}
          <div className="p-6">
            {activeTab === 'details' && (
              <div className="space-y-6" role="tabpanel" id="panel-details" aria-labelledby="tab-details">
                {/* Materials */}
                <div>
                  <h2 className="font-semibold text-gray-900 mb-3 flex items-center">
                    <svg className="w-5 h-5 mr-2 text-green-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
                    </svg>
                    Detected Materials
                  </h2>
                  <div className="flex flex-wrap gap-2">
                    {scanData.detected_materials.map((material, idx) => (
                      <span
                        key={idx}
                        className="px-3 py-1 bg-green-100 text-green-700 rounded-full text-sm font-medium"
                      >
                        {material}
                      </span>
                    ))}
                  </div>
                  {scanData.material_unknown && (
                    <p className="text-xs text-amber-700 mt-2">
                      Material uncertain — score is an estimate.
                    </p>
                  )}
                </div>

                {/* Label Text */}
                {scanData.label_text && (
                  <div>
                    <h2 className="font-semibold text-gray-900 mb-3 flex items-center">
                      <svg className="w-5 h-5 mr-2 text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z" />
                      </svg>
                      Label Information
                    </h2>
                    <p className="text-gray-600 bg-gray-50 p-3 rounded-lg">{scanData.label_text}</p>
                  </div>
                )}

                {/* Packaging Type */}
                <div>
                  <h2 className="font-semibold text-gray-900 mb-3 flex items-center">
                    <svg className="w-5 h-5 mr-2 text-amber-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
                    </svg>
                    Packaging Type
                  </h2>
                  <p className="text-gray-600 capitalize bg-gray-50 p-3 rounded-lg">{scanData.packaging_type}</p>
                </div>
              </div>
            )}

            {activeTab === 'impact' && (
              <div className="space-y-6" role="tabpanel" id="panel-impact" aria-labelledby="tab-impact">
                {/* Estimated footprint (scan): a range, not a point
                    value — the weight is assumed from the packaging
                    type and the factors are published averages, so
                    roughly +/-30% is the honest precision. */}
                <div className="bg-gradient-to-br from-red-50 to-orange-50 rounded-xl p-4">
                  <div className="flex items-center justify-between mb-2">
                    <h2 className="font-semibold text-gray-900">Estimated Carbon Footprint</h2>
                    <span className="text-2xl font-bold text-red-600">{scanData.carbon_footprint_kg == null ? 'Unavailable' : formatCo2eRange(productionEstimate ?? uncertaintyRange(scanData.carbon_footprint_kg))}</span>
                  </div>
                  <p className="text-sm text-gray-600">{scanData.carbon_footprint_kg == null ? 'No figure is available for this scan.' : savedCorrection ? `Estimated CO₂ equivalent from production, using standard factors and your corrected weight of ${Math.round(savedCorrection.weightKg * 1000)} g. The range covers the factor range; it is an estimate, not a measurement.${productionEstimate && productionEstimate.knownSharePercent < 100 ? ` It covers about ${productionEstimate.knownSharePercent}% of the packaging, since the rest has no published factor.` : ''}` : scanData.weight_estimate ? `Estimated CO₂ equivalent from production, using standard factors and an assumed weight of ${formatWeightEstimate(scanData.weight_estimate)}. ${scanData.weight_estimate.basis} The range covers that weight range and the factor range; it is an estimate, not a measurement.${productionEstimate && productionEstimate.knownSharePercent < 100 ? ` It covers about ${productionEstimate.knownSharePercent}% of the packaging, since the rest has no published factor.` : ''}` : 'Estimate from standard factors, with roughly 30% allowed either way. Not a measurement.'}</p>
                </div>

                {/* Two alternative routes for one item, shown
                    separately and never added: recycling
                    (published WARM avoided-vs-landfill) and
                    upcycling (landfill diversion + disclosed
                    half-displacement scenario). Both are
                    potential/estimated; only a DIY completion
                    can be verified, and even then the saving
                    stays an estimate. */}
                <div className="bg-gradient-to-br from-green-50 to-emerald-50 rounded-xl p-4">
                  <div className="flex items-center justify-between mb-2">
                    <h2 className="font-semibold text-gray-900">Material Recycling Potential</h2>
                    <span className="text-2xl font-bold text-green-700">{recyclingPotential ? formatCo2eRange(recyclingPotential) : 'Unavailable'}</span>
                  </div>
                  <p className="text-sm text-gray-600">{recyclingPotential ? `Hypothetical for the material, compared with landfill, using published recycling factors and ${savedCorrection ? 'your corrected weight' : 'the estimated weight'}${recyclingPotential.knownSharePercent < 100 ? ` — this covers about ${recyclingPotential.knownSharePercent}% of the packaging, since the rest has no published factor` : ''}. This figure does not change with your place. ${benefitStatus === 'countable_if_recycled' ? 'The route here is recycling, so it counts only if the item is actually recycled — not saved yet.' : `The route here is ${effectiveDisposal ? disposalLabel(effectiveDisposal.disposal_recommendation).toLowerCase() : 'not confirmed'}, so this is not a saving for this item here; it would only count if a program accepted and recycled it.`}` : 'No published emission factor covers this material, so no potential figure is shown rather than a guessed one.'}</p>
                </div>
                <div className="bg-gradient-to-br from-teal-50 to-green-50 rounded-xl p-4">
                  <div className="flex items-center justify-between mb-2">
                    <h2 className="font-semibold text-gray-900">Estimated Saving if Upcycled</h2>
                    <span className="text-2xl font-bold text-green-700">{upcyclePotential ? formatCo2eRange(upcyclePotential) : 'Unavailable'}</span>
                  </div>
                  <p className="text-sm text-gray-600">{upcyclePotential ? `${UPCYCLE_ESTIMATE_LABEL} It is potential until your completion photo is verified — verification proves the project was made, the saving itself stays an estimate. Worth ${diyPointsIfVerified} points if verified.` : 'No published factor covers this material, so no upcycle saving figure is shown; finishing a project still earns the base points if verified.'}</p>
                  <p className="text-xs text-gray-500 mt-2">
                    Factor sources:{' '}
                    {EMISSION_FACTOR_REFERENCES.map((ref, i) => (
                      <span key={ref.url}>
                        {i > 0 ? ' · ' : ''}
                        <a href={ref.url} target="_blank" rel="noreferrer" className="underline hover:text-gray-700">
                          {ref.label}
                        </a>
                      </span>
                    ))}
                  </p>
                </div>

                {/* Recyclability Score */}
                <div>
                  <h2 className="font-semibold text-gray-900 mb-3">Recyclability Score (material estimate)</h2>
                  <div className="relative pt-1">
                    <div className="flex mb-2 items-center justify-between">
                      <div>
                        <span className="text-xs font-semibold inline-block py-1 px-2 uppercase rounded-full text-green-800 bg-green-200">
                          Score
                        </span>
                      </div>
                      <div className="text-right">
                        {scanData.recyclability_score == null ? (
                          <span className="text-lg font-bold text-gray-500">Recyclability unknown</span>
                        ) : (
                          <span className="text-2xl font-bold text-green-700">{scanData.recyclability_score}%</span>
                        )}
                      </div>
                    </div>
                    <div
                      className="overflow-hidden h-4 mb-4 text-xs flex rounded-full bg-gray-200"
                      role="meter"
                      aria-label="Recyclability score"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={scanData.recyclability_score ?? undefined}
                      aria-valuetext={scanData.recyclability_score == null ? 'Recyclability unknown' : `${scanData.recyclability_score} percent`}
                    >
                      <div
                        style={{ width: `${scanData.recyclability_score ?? 0}%` }}
                        className="shadow-none flex flex-col text-center whitespace-nowrap text-white justify-center bg-gradient-to-r from-green-400 to-green-600 transition-all duration-500"
                      ></div>
                    </div>
                    {scanData.recyclability_score == null && (
                      <p className="text-sm text-gray-600">No score — not enough evidence.</p>
                    )}
                    {scanData.recyclability_score != null && (
                      <p className="text-sm text-gray-600">{recyclabilityExplanation(scanData.packaging_type)}</p>
                    )}
                  </div>
                </div>

                {/* Material Breakdown — hidden when there is no
                    breakdown to show (the material was never
                    determined): the heading and the split note
                    would describe rows that are not there. */}
                {(scanData.material_breakdown?.length || 0) > 0 && (
                <div>
                  <h2 className="font-semibold text-gray-900 mb-3">Material Breakdown</h2>
                  <p className="text-sm text-gray-600 mb-3">{scanData.material_breakdown_note ?? materialCompositionNote(scanData.corrected_material_breakdown ? 'user_corrected' : 'estimated', scanData.material_breakdown.length)}</p>
                  <div className="space-y-3">
                    {scanData.material_breakdown?.map((item, idx) => (
                      <div key={idx} className="flex items-center">
                        <div className="w-24 text-sm text-gray-600">{item.material}{item.carbon_intensity != null && (<span className="block text-xs text-gray-500">{item.carbon_intensity} kg CO₂e per kg</span>)}</div>
                        <div className="flex-1 mx-3">
                          <div className="h-2 bg-gray-200 rounded-full overflow-hidden">
                            <div
                              style={{ width: `${item.percentage}%` }}
                              className="h-full bg-blue-500 rounded-full"
                            ></div>
                          </div>
                        </div>
                        <div className="w-12 text-sm font-medium text-gray-900 text-right">{item.percentage}%</div>
                      </div>
                    ))}
                  </div>
                </div>
                )}

                {/* Correct the assumptions: validated server-side
                    and persisted on the scan; figures and the
                    points basis recalculate from them. */}
                {breakdown.length > 0 && (
                  <div className="bg-gray-50 rounded-xl p-4">
                    <h2 className="font-semibold text-gray-900 mb-1">Correct the weight or split</h2>
                    <p className="text-sm text-gray-600 mb-4">
                      Know the real weight, or that one material is most of the item? Change the
                      numbers, then save — the footprint and points preview recalculate from
                      your numbers.
                    </p>
                    <label className="block text-sm font-medium text-gray-700 mb-3">
                      Weight (grams)
                      <input
                        type="number"
                        inputMode="decimal"
                        min={1}
                        max={5000}
                        value={weightGText}
                        onChange={(e) => setCorrectedWeightG(e.target.value)}
                        className="mt-1 block w-32 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900"
                      />
                    </label>
                    {!weightValid && (
                      <p className="text-sm text-red-600 mb-3">Enter a weight between 1 and 5000 grams.</p>
                    )}
                    <div className="space-y-2 mb-3">
                      {breakdown.map((item, i) => (
                        <label key={i} className="flex items-center gap-3 text-sm text-gray-700">
                          <span className="w-24 shrink-0">{item.material}</span>
                          <input
                            type="number"
                            inputMode="decimal"
                            min={0}
                            max={100}
                            value={shareTexts[i]}
                            onChange={(e) => {
                              const next = [...shareTexts];
                              next[i] = e.target.value;
                              setCorrectedShares(next);
                            }}
                            className="w-20 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900"
                            aria-label={`${item.material} share in percent`}
                          />
                          <span>%</span>
                          {correctedBreakdown && (
                            <span className="text-xs text-gray-500">
                              counted as {Math.round(correctedBreakdown[i].percentage)}%
                            </span>
                          )}
                        </label>
                      ))}
                    </div>
                    {!sharesValid || shareSum <= 0 ? (
                      <p className="text-sm text-red-600 mb-3">
                        Each share must be 0–100, and at least one must be above 0.
                      </p>
                    ) : Math.round(shareSum) !== 100 ? (
                      <p className="text-sm text-gray-600 mb-3">
                        Shares add to {Math.round(shareSum)}% — they are scaled to 100% for the
                        calculation.
                      </p>
                    ) : null}
                    <div className="space-y-1 text-sm text-gray-600">
                      <p>
                        If recycled, with your numbers:{' '}
                        <span className="font-semibold text-green-700">
                          {correctedRecyclingPotential ? formatCo2eRange(correctedRecyclingPotential) : 'Unavailable'}
                        </span>
                      </p>
                      <p>
                        If upcycled, with your numbers:{' '}
                        <span className="font-semibold text-green-700">
                          {correctedUpcyclePotential ? formatCo2eRange(correctedUpcyclePotential) : 'Unavailable'}
                        </span>{' '}
                        (alternatives — not added together)
                      </p>
                      {correctedProduction != null && (
                        <p>
                          Footprint with your numbers:{' '}
                          <span className="font-semibold text-gray-900">
                            {formatCo2eRange(correctedProduction)}
                          </span>
                        </p>
                      )}
                      <p>
                        Points preview on the upcycle basis: {correctedImpact?.pointsIfVerified ?? diyPointsForFactorSaving(null)}{' '}
                        (scan basis: {diyPointsIfVerified}). The final award is set when your
                        project completion is verified.
                      </p>
                    </div>
                    {correctionsChanged && (
                      <button
                        type="button"
                        disabled={correctionSaving || !weightValid || !correctedBreakdown || !scanId || scanId.startsWith('temp_')}
                        onClick={() => void saveCorrection()}
                        className="mt-3 mr-2 inline-flex items-center gap-1 whitespace-nowrap shrink-0 rounded-lg bg-green-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-green-800 transition-colors disabled:opacity-50"
                      >
                        {correctionSaving ? 'Saving…' : 'Save correction'}
                      </button>
                    )}
                    {correctionNote && (
                      <p className="text-sm text-gray-600 mt-2">{correctionNote}</p>
                    )}
                    {correctionsChanged && (
                      <button
                        type="button"
                        onClick={resetCorrections}
                        className="mt-3 inline-flex items-center gap-1 whitespace-nowrap shrink-0 rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:border-gray-300 hover:bg-gray-50 transition-colors"
                      >
                        Reset to scan estimates
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'diy' && (
              <div className="space-y-4" role="tabpanel" id="panel-diy" aria-labelledby="tab-diy">
                <p className="text-gray-600 mb-4">Choose a project to upcycle this packaging:</p>

                {/* No ideas yet: the scan saves identification +
                    research only, and ideas generate on first open
                    of this tab. A failed generation shows Try again
                    here and leaves the rest of the results alone. */}
                {feasibleIdeas.length === 0 && (
                  <div className="text-center border-2 border-dashed border-gray-200 rounded-xl p-6">
                    {isLoadingIdeas ? (
                      <>
                        <p className="text-sm font-semibold text-gray-900 mb-1">Generating DIY ideas…</p>
                        <p className="text-sm text-gray-600">This takes a few seconds. Uses one idea refresh from your daily allowance (first set free; what is left today is on your dashboard).</p>
                      </>
                    ) : loadIdeasError ? (
                      <>
                        <p className="text-sm font-semibold text-gray-900 mb-1">Couldn&apos;t generate DIY ideas.</p>
                        <p className="text-sm text-gray-600 mb-3">{loadIdeasError}</p>
                        {/sign in with google/i.test(loadIdeasError) && (
                          <button
                            type="button"
                            onClick={() => {
                              const params = new URLSearchParams(window.location.search);
                              params.delete('data');
                              params.set('tab', 'diy');
                              void signInWithGoogle(`/results?${params.toString()}`);
                            }}
                            className="w-full inline-flex items-center justify-center rounded-xl bg-green-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-green-800 transition-colors mb-2"
                          >
                            Sign in with Google
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void loadIdeas()}
                          disabled={isLoadingIdeas}
                          className="w-full inline-flex items-center justify-center rounded-xl bg-green-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-green-800 transition-colors disabled:opacity-50 mb-2"
                        >
                          Try again
                        </button>
                        <p className="text-xs text-gray-500">Uses one idea refresh from your daily allowance (first set free; what is left today is on your dashboard).</p>
                      </>
                    ) : scanId.startsWith('temp_') ? (
                      <p className="text-sm text-gray-600">This scan wasn&apos;t saved, so DIY ideas can&apos;t be generated for it.</p>
                    ) : (
                      <>
                        <p className="text-sm text-gray-600 mb-3">{storedVisibleIdeas.length > 0 ? 'No feasible DIY ideas for this packaging yet.' : 'No DIY ideas yet for this scan.'}</p>
                        <button
                          type="button"
                          onClick={() => void loadIdeas()}
                          disabled={isLoadingIdeas}
                          className="w-full inline-flex items-center justify-center rounded-xl bg-green-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-green-800 transition-colors disabled:opacity-50 mb-2"
                        >
                          Generate DIY ideas
                        </button>
                        <p className="text-xs text-gray-500">Uses one idea refresh from your daily allowance (first set free; what is left today is on your dashboard).</p>
                      </>
                    )}
                  </div>
                )}

                {/* Use what I have: filter the ideas by time, extra
                    supplies, and cutting. Client-side only — the
                    ideas are the scan's stored set. */}
                {feasibleIdeas.length > 0 && (
                  <div className="border border-gray-200 rounded-xl p-4 space-y-3">
                    <p className="text-sm font-semibold text-gray-900">Find a project that fits what you have</p>
                    <div className="flex flex-wrap gap-2" role="group" aria-label="Time available">
                      {([
                        { label: 'Any time', value: null },
                        { label: '15 min or less', value: 15 },
                        { label: '30 min or less', value: 30 },
                      ] as const).map((option) => (
                        <button
                          key={option.label}
                          type="button"
                          aria-pressed={diyFilters.maxMinutes === option.value}
                          onClick={() => updateDiyFilters({ ...diyFilters, maxMinutes: option.value })}
                          className={`px-3 py-1.5 rounded-full text-sm font-medium transition-colors ${
                            diyFilters.maxMinutes === option.value
                              ? 'bg-green-700 text-white'
                              : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                          }`}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                    <label className="flex items-center gap-2 text-sm text-gray-700">
                      <input
                        type="checkbox"
                        checked={diyFilters.noExtraSupplies}
                        onChange={(e) => updateDiyFilters({ ...diyFilters, noExtraSupplies: e.target.checked })}
                        className="w-4 h-4 accent-green-700"
                      />
                      No extra supplies
                    </label>
                    <label className="flex items-center gap-2 text-sm text-gray-700">
                      <input
                        type="checkbox"
                        checked={diyFilters.noCutting}
                        onChange={(e) => updateDiyFilters({ ...diyFilters, noCutting: e.target.checked })}
                        className="w-4 h-4 accent-green-700"
                      />
                      No cutting
                    </label>
                    {allSupplies(feasibleIdeas).length > 0 && (
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <p className="text-sm font-medium text-gray-700">What do you already have?</p>
                          {ownedSupplies.length > 0 && (
                            <button
                              type="button"
                              onClick={clearSupplies}
                              className="text-xs text-gray-500 underline hover:text-gray-700"
                            >
                              Clear
                            </button>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-2" role="group" aria-label="Supplies you already own">
                          {allSupplies(feasibleIdeas).map((supply) => {
                            const owned = ownedSupplies.includes(supply);
                            return (
                              <button
                                key={supply}
                                type="button"
                                aria-pressed={owned}
                                onClick={() => toggleSupply(supply)}
                                className={`px-3 py-1.5 rounded-full text-sm font-medium transition-colors ${
                                  owned
                                    ? 'bg-green-700 text-white'
                                    : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                                }`}
                              >
                                {supply}
                              </button>
                            );
                          })}
                        </div>
                        <p className="text-xs text-gray-500 mt-2">
                          {suppliesSynced !== null && (
                            <>
                              {suppliesSynced && isGuest === false
                                ? 'Saved to your account — your picks follow you across devices.'
                                : suppliesSynced
                                  ? 'Saved to your guest account in this browser.'
                                  : 'Saved in this browser.'}
                              {' '}
                            </>
                          )}
                          Ideas needing the fewest things you don&apos;t have come first.
                        </p>
                      </div>
                    )}
                    {filtersActive(diyFilters) && (
                      <p className="text-sm text-gray-600">
                        {visibleIdeas.length} of {feasibleIdeas.length} ideas match
                      </p>
                    )}
                    {filtersActive(diyFilters) && visibleIdeas.length < feasibleIdeas.length && (
                      <button
                        type="button"
                        onClick={handleGenerateFittingIdeas}
                        disabled={isGeneratingFitting}
                        className="inline-flex items-center justify-center rounded-xl border border-green-600 bg-white px-4 py-2 text-sm font-medium text-green-700 hover:bg-green-50 transition-colors disabled:opacity-50"
                      >
                        {isGeneratingFitting ? 'Generating ideas that fit…' : 'Generate more ideas that fit'}
                      </button>
                    )}
                  </div>
                )}

                {visibleIdeas.map((idea, idx) => (
                  <div
                    key={idx}
                    className={`w-full border-2 rounded-xl p-4 transition-all ${
                      selectedDIY?.title === idea.title
                        ? 'border-green-500 bg-green-50'
                        : 'border-gray-200 hover:border-green-300'
                    }`}
                  >
                  <button
                    type="button"
                    onClick={() => handleDIYSelect(idea)}
                    aria-pressed={selectedDIY?.title === idea.title}
                    className="w-full text-left"
                  >
                    <span className="flex items-start justify-between mb-2">
                      <span className="font-bold text-gray-900">{idea.title}</span>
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
                    </span>

                    <span className="block text-sm text-gray-600 mb-1">
                      <span className="font-medium">Construction materials:</span>{' '}
                      {supplyGroups(idea).constructionMaterials.length > 0 ? supplyGroups(idea).constructionMaterials.join(', ') : 'None — just the packaging'}
                    </span>

                    <span className="block text-sm text-gray-600 mb-1">
                      <span className="font-medium">Time:</span>{' '}
                      {idea.estimated_time_minutes != null
                        ? `About ${idea.estimated_time_minutes} min`
                        : 'Time not listed'}
                    </span>

                    {/* Tools on their own line, apart from the supplies
                        gap below: the user can tell at a glance whether
                        they can start, without mixing the two lists. */}
                    {supplyGroups(idea).tools.length > 0 && (
                      <span className="block text-sm text-gray-600 mb-1">
                        <span className="font-medium">Tools:</span>{' '}
                        {supplyGroups(idea).tools.join(', ')}
                      </span>
                    )}
                    {supplyGroups(idea).protectiveGear.length > 0 && (
                      <span className="block text-sm text-gray-600 mb-1">
                        <span className="font-medium">Protective gear:</span>{' '}
                        {supplyGroups(idea).protectiveGear.join(', ')}
                      </span>
                    )}
                    {supplyGroups(idea).heldItems.length > 0 && (
                      <span className="block text-sm text-gray-600 mb-3">
                        <span className="font-medium">Holds:</span>{' '}
                        {supplyGroups(idea).heldItems.join(', ')}
                      </span>
                    )}

                    {ownedSupplies.length > 0 && (
                      <span className="block text-sm text-gray-600 mb-3">
                        {missingSuppliesLabel(idea, ownedSupplies)}
                      </span>
                    )}

                    <span className="flex items-center justify-between">
                      <span className="text-sm text-green-700 font-medium">
                        {upcyclePotential
                          ? `Estimated upcycle saving if finished: ${formatCo2eRange(upcyclePotential)} — separate from the recycling figure, worth ${diyPointsIfVerified} points if the completion is verified`
                          : `No published factor for this material, so no saving figure — finishing earns the base ${diyPointsIfVerified} points if the completion is verified`}
                      </span>
                      {selectedDIY?.title === idea.title && (
                        <svg className="w-5 h-5 text-green-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                        </svg>
                      )}
                    </span>
                  </button>
                  <ReportIdeaIssue
                    scanId={scanId}
                    ideaTitle={idea.title}
                    initialReportedReasons={(idea.issue_reports || []).map((report) => report.reason)}
                  />
                  </div>
                ))}

                {visibleIdeas.length === 0 && feasibleIdeas.length > 0 && (
                  <div className="text-center border-2 border-dashed border-gray-200 rounded-xl p-6">
                    <p className="text-sm font-semibold text-gray-900 mb-1">No ideas match these filters.</p>
                    <p className="text-sm text-gray-600 mb-3">{relaxationHint(feasibleIdeas, diyFilters) ?? 'Try a longer time, or allow extra supplies or cutting.'}</p>
                    <button
                      type="button"
                      onClick={handleGenerateFittingIdeas}
                      disabled={isGeneratingFitting}
                      className="w-full inline-flex items-center justify-center rounded-xl bg-green-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-green-800 transition-colors disabled:opacity-50 mb-2"
                    >
                      {isGeneratingFitting ? 'Generating ideas that fit…' : 'Generate ideas that fit these filters'}
                    </button>
                    <p className="text-xs text-gray-500 mb-3">Uses one idea refresh from your daily allowance (first set free; what is left today is on your dashboard).</p>
                    <button
                      type="button"
                      onClick={() => updateDiyFilters({ maxMinutes: null, noExtraSupplies: false, noCutting: false })}
                      className="inline-flex items-center justify-center rounded-xl border border-gray-200 bg-white px-4 py-2.5 text-sm font-medium text-gray-700 hover:border-gray-300 hover:bg-gray-50 transition-colors"
                    >
                      Show all ideas
                    </button>
                  </div>
                )}

                {!scanId.startsWith('temp_') && feasibleIdeas.length > 0 && (
                  <div className="mt-2">
                    <button
                      onClick={handleRefreshIdeas}
                      disabled={isRefreshingIdeas}
                      className="w-full inline-flex items-center justify-center gap-1 rounded-xl border border-gray-200 bg-white py-2.5 text-sm font-medium text-gray-700 hover:border-gray-300 hover:bg-gray-50 transition-colors disabled:opacity-50"
                    >
                      {isRefreshingIdeas ? 'Loading different ideas…' : (<>{retryIcon} Get different ideas</>)}
                    </button>
                    <p className="text-xs text-gray-500 text-center mt-2">Uses one idea refresh from your daily allowance (first set free; what is left today is on your dashboard).</p>
                    {refreshIdeasError && (
                      <p className="text-sm text-red-600 text-center">{refreshIdeasError}</p>
                    )}
                  </div>
                )}

                {selectedDIY && (
                  <div className="bg-amber-50 border border-amber-200 rounded-xl p-4" role="note" aria-label="Safety warnings">
                    <h2 className="font-semibold text-gray-900 mb-2">Safety warnings</h2>
                    <ul className="list-disc pl-5 space-y-1">
                      {diySafetyWarnings([selectedDIY.title, selectedDIY.steps, selectedDIY.materials_needed]).map((warning) => (
                        <li key={warning} className="text-sm text-gray-700">{warning}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {selectedDIY && (
                  <div className="space-y-2 mt-4">
                    <button
                      onClick={handleStartProject}
                      className="w-full bg-gradient-to-r from-green-700 to-emerald-700 hover:from-green-700 hover:to-emerald-800 text-white font-semibold py-3 px-4 rounded-xl transition-all duration-200 shadow-md"
                    >
                      I&apos;ll do this! Start Project
                    </button>
                    {!scanId.startsWith('temp_') && (
                      <button
                        onClick={handleSaveForLater}
                        className="w-full bg-white border-2 border-gray-200 hover:border-green-400 text-gray-700 font-semibold py-3 px-4 rounded-xl transition-all duration-200"
                      >
                        Upload later
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'recycle' && (
              <div className="space-y-4" role="tabpanel" id="panel-recycle" aria-labelledby="tab-recycle">
                {/* The caveat leads, before any bin instructions: the
                    guidance below only applies if the local program takes
                    this packaging, and the link is how to check. */}
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
                  <p className="text-sm text-gray-700 mb-2">{RECYCLING_LOCAL_RULES_NOTE}</p>
                  <a
                    href={earth911RecyclingSearchUrl(recyclingEntries[0]?.material, recycleCity)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-sm font-medium text-green-700 underline"
                  >
                    Find local recycling rules on Earth911 (external search)
                  </a>
                  {/* Fallback when Earth911 is down (it timed out on
                      30 Nov 2026): search the user's own city or
                      hauler guide instead. The query goes to Google
                      in a new tab; nothing is sent to our servers.
                      A real form, so Enter in the field and the
                      Search button do the same thing. */}
                  <form
                    className="mt-3 pt-3 border-t border-amber-200"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const url = cityRecyclingSearchUrl(recycleCity);
                      if (url) window.open(url, '_blank', 'noopener,noreferrer');
                    }}
                  >
                    <label htmlFor="recycle-city" className="block text-sm text-gray-700 mb-1">
                      Your city or ZIP code:
                    </label>
                    <p className="text-xs text-gray-700 mb-2">Saved only in this browser. Rules vary by place, so check your local program.</p>
                    <div className="flex gap-2">
                      <input
                        id="recycle-city"
                        type="text"
                        value={recycleCity}
                        onChange={(e) => updateRecycleCity(e.target.value)}
                        placeholder="City or ZIP code"
                        className="min-w-0 flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900"
                      />
                      <button
                        type="submit"
                        disabled={recycleCity.trim() === ''}
                        className="shrink-0 rounded-xl bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800 transition-colors disabled:opacity-50"
                      >
                        Search
                      </button>
                    </div>
                  </form>
                </div>
                {effectiveDisposal && (
                  <div className="bg-white border border-gray-200 rounded-xl p-4 space-y-2">
                    {/* Four separate questions, so changing the
                        place above cannot contradict itself: the
                        material and its recycling potential stay
                        the same; only local eligibility and the
                        route here change. */}
                    <h2 className="font-semibold text-gray-900">Disposal: {disposalLabel(effectiveDisposal.disposal_recommendation)}</h2>
                    <p className="text-sm text-gray-600">
                      <span className="font-medium text-gray-900">Material:</span>{' '}
                      {effectiveDisposal.physical_material ?? 'unknown'} — {materialRecyclabilityLabel(effectiveDisposal.material_recyclability).toLowerCase()}.
                      This does not change with your place.
                    </p>
                    <p className="text-sm text-gray-600">
                      <span className="font-medium text-gray-900">Local eligibility:</span>{' '}
                      {localEligibilityLabel(effectiveDisposal)}.
                    </p>
                    <p className="text-sm text-gray-600">
                      <span className="font-medium text-gray-900">Route here:</span>{' '}
                      {disposalLabel(effectiveDisposal.disposal_recommendation)}. {effectiveDisposal.disposal_note}
                    </p>
                    {effectiveDisposal.preparation_required.length > 0 && (
                      <p className="text-sm text-gray-600">
                        <span className="font-medium text-gray-900">Preparation:</span>{' '}
                        {effectiveDisposal.preparation_required.join('; ')}.
                      </p>
                    )}
                    <p className="text-sm text-gray-600">
                      <span className="font-medium text-gray-900">Recycling benefit:</span>{' '}
                      {benefitStatus === 'countable_if_recycled'
                        ? 'the material potential on the Impact tab counts only if this item is actually recycled.'
                        : benefitStatus === 'hypothetical_only'
                          ? 'the material potential on the Impact tab is hypothetical for this item here — local recycling acceptance is not confirmed for this route, so it is not a saving unless a program accepts and recycles it.'
                          : 'no recycling saving applies to this material.'}
                    </p>
                    {clarification && (
                      <div className="space-y-2">
                        <p className="text-sm text-gray-600">
                          <span className="font-medium text-gray-900">To be sure:</span>{' '}
                          {clarification.question} Tap an answer and the recommendation updates here — no new scan needed.
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {clarification.options.map((option) => (
                            <button
                              key={option.id}
                              type="button"
                              onClick={() => answerClarification(option.id)}
                              className="bg-white border-2 border-gray-200 hover:border-green-400 text-gray-700 text-sm font-semibold py-2 px-3 rounded-xl transition-all duration-200"
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {clarificationNote && (
                      <div className="space-y-2">
                        <p className="text-sm text-gray-600" role="status">
                          {clarificationNote}{' '}
                          <button
                            type="button"
                            onClick={resetClarification}
                            className="font-medium text-green-700 underline"
                          >
                            Undo my answers
                          </button>
                        </p>
                        {scanId && !scanId.startsWith('temp_') && clarificationForScan.answers.length > 0 && (
                          <button
                            type="button"
                            onClick={saveClarification}
                            disabled={clarificationSaving}
                            className="bg-white border-2 border-gray-200 hover:border-green-400 text-gray-700 text-sm font-semibold py-2 px-3 rounded-xl transition-all duration-200 disabled:opacity-50"
                          >
                            {clarificationSaving ? 'Saving…' : 'Save corrected details'}
                          </button>
                        )}
                      </div>
                    )}
                    {clarificationSaveNote && (
                      <p className="text-sm text-gray-600" role="status">{clarificationSaveNote}</p>
                    )}
                    {effectiveDisposal.contamination && <p className="text-sm text-gray-600">Condition used: {effectiveDisposal.contamination.replace('_',' ')}.</p>}
                  </div>
                )}
                {scanData.recyclability_score != null ? (
                  <p className="text-sm text-gray-600">
                    Material recyclability estimate: {scanData.recyclability_score}% (material only — local eligibility and the route above decide what to do here). {recyclabilityExplanation(scanData.packaging_type)}
                  </p>
                ) : (
                  <p className="text-sm text-gray-600">Recyclability unknown.</p>
                )}
                {isSeattlePlace(recycleCity) && (
                  <div className="bg-green-50 border border-green-200 rounded-xl p-4 space-y-2">
                    <h2 className="font-semibold text-gray-900">Seattle rules</h2>
                    <p className="text-sm text-gray-700">
                      Seattle only — check your hauler if you are outside Seattle collection.
                    </p>
                    {seattleRules.map((entry) => (
                      <p key={entry.material} className="text-sm text-gray-700">
                        <span className="font-medium capitalize">{entry.material}:</span> {entry.rule}
                      </p>
                    ))}
                    <ul className="list-disc pl-5 space-y-1">
                      {SEATTLE_GENERAL_RULES.map((rule) => (
                        <li key={rule} className="text-sm text-gray-700">{rule}</li>
                      ))}
                    </ul>
                    <p className="text-xs text-gray-500">
                      Source:{' '}
                      <a
                        href={SEATTLE_RULES_SOURCE.source_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium text-green-700 underline"
                      >
                        Seattle Public Utilities, How to Sort at Home
                      </a>{' '}
                      (checked {SEATTLE_RULES_SOURCE.checked_date}).
                    </p>
                  </div>
                )}
                {!isSeattlePlace(recycleCity) && municipalRulesForPlace(recycleCity) && (
                  <div className="bg-green-50 border border-green-200 rounded-xl p-4 space-y-2">
                    <h2 className="font-semibold text-gray-900">{municipalRulesForPlace(recycleCity)!.label}</h2>
                    <p className="text-sm text-gray-700">{municipalRulesForPlace(recycleCity)!.scopeNote}</p>
                    <ul className="list-disc pl-5 space-y-1">
                      {municipalRulesForPlace(recycleCity)!.generalRules.map((rule) => (
                        <li key={rule} className="text-sm text-gray-700">{rule}</li>
                      ))}
                    </ul>
                    <p className="text-xs text-gray-500">
                      Source:{' '}
                      <a href={municipalRulesForPlace(recycleCity)!.source.source_url} target="_blank" rel="noopener noreferrer" className="font-medium text-green-700 underline">
                        {municipalRulesForPlace(recycleCity)!.source.publisher}, {municipalRulesForPlace(recycleCity)!.source.title}
                      </a>{' '}
                      (checked {municipalRulesForPlace(recycleCity)!.source.checked_date}).
                    </p>
                  </div>
                )}
                <div className="bg-white border border-gray-200 rounded-xl p-4 space-y-2">
                  <h2 className="font-semibold text-gray-900">Contamination and mixed materials (general guidance)</h2>
                  <ul className="list-disc pl-5 space-y-1">
                    {contaminationGuidance(recyclingMaterials.length).map((line) => (
                      <li key={line} className="text-sm text-gray-700">{line}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <h2 className="font-semibold text-gray-900">General guidance</h2>
                  <p className="text-sm text-gray-600">This is general guidance for the material. It is not checked against your city&apos;s rules, so your local program&apos;s list wins.</p>
                </div>
                {recyclingEntries.length === 0 ? (
                  <p className="text-sm text-gray-600">No specific guidance. Check local rules.</p>
                ) : (
                  recyclingEntries.map((entry) => (
                    <div key={entry.material}>
                      <h2 className="font-semibold text-gray-900 capitalize">{entry.material}</h2>
                      <p className="text-sm text-gray-600">{entry.guidance}</p>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}

// Main export with suspense boundary
export default function ResultsPage() {
  return (
    <Suspense fallback={<ResultsLoading />}>
      <ResultsContent />
    </Suspense>
  );
}
