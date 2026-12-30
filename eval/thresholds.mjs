// Acceptance thresholds for EcoVate evaluation.
//
// Two kinds of value live here, and they must not be confused:
//
// 1. SHIPPED_LIB_CONSTANTS — a read-only mirror of constants that
//    already ship in src/lib (checked 2026-12-26). src/lib is the
//    source of truth; this file never overrides it. If a value here
//    disagrees with src/lib, src/lib wins and this mirror is stale.
//    The mirror exists so eval docs/scripts can cite the shipped
//    numbers without importing app code. Changing a shipped value
//    is a src/lib change with its own review, not an edit here.
//
// 2. PROPOSED_ACCEPTANCE_GATES — pass/fail gates proposed in
//    docs/eval/acceptance-thresholds.md. They are NOT owner-approved
//    and NOT enforced by any code or CI today. Release notes record
//    that no accuracy pass mark has been set; these become binding
//    only when the owner adopts them (record the date in the doc).
//    Until then, report metrics against them as "proposed gate:
//    met / not met", never as a release verdict.

export const SHIPPED_LIB_CONSTANTS = Object.freeze({
  checked: "2026-12-26",
  // src/lib/verify/verify-outcome.ts
  approvalConfidence: 0.85, // APPROVAL_CONFIDENCE
  inconclusiveFloor: 0.5, // INCONCLUSIVE_FLOOR
  // src/lib/vision/vision-merge.ts
  secondOpinionConfidence: 0.5, // SECOND_OPINION_CONFIDENCE
  // src/lib/benchmark-cap.ts (env BENCHMARK_DAILY_CAP may raise it
  // temporarily for one run; default restored afterwards)
  benchmarkDailyCapDefault: 40, // BENCHMARK_DAILY_CAP_DEFAULT
  benchmarkWindowMs: 24 * 60 * 60 * 1000, // BENCHMARK_WINDOW_MS
  // src/lib/emission-factors.ts — ASSUMED_WEIGHT_KG_BY_PACKAGING.
  // Assumed, not measured: see docs/eval/weights-validation-protocol.md.
  assumedWeightKgByPackaging: Object.freeze({
    bottle: 0.05,
    box: 0.1,
    bag: 0.02,
    jar: 0.08,
    can: 0.03,
    wrapper: 0.01,
    container: 0.06,
    carton: 0.08,
  }),
  assumedWeightKgUnlistedType: 0.05,
  assumedWeightKgMissingType: null, // no weight, no factor saving
});

export const PROPOSED_ACCEPTANCE_GATES = Object.freeze({
  status: "proposed-not-owner-approved",
  proposed: "2026-12-26",
  // Coarse-material benchmark on a held-out TrashNet sample
  // (disjoint from any tuning fixtures, 50/class, n=300).
  // Reference point, not a guarantee: Gemini held-out 2026-12-25
  // exact 0.913 (274/300), macro F1 0.928, valid rate 0.970
  // (eval/RESULTS.md). Gates sit below that run so ordinary
  // run-to-run variation does not trip them, and above the
  // old-prompt development sample (exact 0.777, macro F1 0.737,
  // trash recall 0) so a regression to that behaviour fails.
  trashnetHeldout: Object.freeze({
    minAttempted: 300,
    minPerClass: 50,
    minExactAttempted: 0.85,
    minExactAttemptedWilson95Lower: 0.8,
    minMacroF1: 0.85,
    minPerClassRecall: 0.75,
    minTrashRecall: 0.8,
    minValidRate: 0.95,
    maxProviderFailureRateFinalFile: 0.02,
    maxValidLatencyP95Ms: 6000,
  }),
  // Household smartphone set (docs/eval/household-smartphone-protocol.md).
  // No such dataset exists yet; these gates apply to its first
  // reporting run and are deliberately reporting gates first:
  // below the minimum n, publish counts/intervals only.
  householdSmartphone: Object.freeze({
    minItemsReporting: 240, // 30 per packaging type x 8 types
    minPerPackagingType: 30,
    minHouseholds: 10,
    minPhoneModels: 5,
    minLabellerAgreementKappa: 0.8,
    minPackagingTypeExact: 0.8,
    minMaterialsExactAttempted: 0.75,
    minPerMaterialRecallWhereSupportAtLeast30: 0.7,
    minValidRate: 0.95,
    maxProviderFailureRateFinalFile: 0.02,
  }),
  // Verification on real labelled photos
  // (docs/verify-real-photo-protocol.md). Synthetic cases in
  // eval/verify/ must never be scored against these gates.
  verificationRealPhotos: Object.freeze({
    minLegitRows: 50,
    minIllegitRows: 65,
    maxFalseAccepts: 0, // any false accept blocks a threshold change
    maxFalseAcceptWilson95Upper: 0.06, // 0/65 gives ~0.056
    maxLegitNotApprovedRate: 0.2,
    maxInconclusiveRateLegit: 0.2,
  }),
  // Disposal-route reliability (docs/eval/acceptance-thresholds.md
  // "Disposal routes"). Two dataset kinds, never pooled:
  //  - oracle: rule-derived labels (eval/disposal/labels.jsonl).
  //    The gate is a consistency/regression bar only — the
  //    production rules encode the same guides, so 117/117 is
  //    not independent accuracy and must never be quoted as such.
  //  - independent: human-labelled items/photos with jurisdiction
  //    stated, labelled without seeing EcoVate output. Only this
  //    kind can support a reliability claim.
  // Checker: eval/check-disposal-thresholds.mjs.
  disposal: Object.freeze({
    oracle: Object.freeze({
      minRouteExact: 1, // 117/117 regression bar
      minRecyclableExact: 1,
      maxFalseRecyclable: 0,
    }),
    independent: Object.freeze({
      // Reporting floor: below this, counts/intervals only.
      minLabelled: 200,
      minSupportPerRoute: 20, // for recycle/compost/general_waste/retail_drop_off/specialist_collection
      minJurisdictions: 3,
      minRouteExact: 0.9,
      minRouteExactWilson95Lower: 0.85,
      minRecyclableExact: 0.95,
      // A false "recyclable" contaminates a load; it is the
      // safety-critical error, gated as a count and a bound.
      // The Wilson bound is on the ALL-items denominator as
      // adopted; the gold-non-recyclable bound (usually far
      // wider) is reported alongside by the checker and is
      // not gated until the owner adopts that tightening
      // (docs/eval/disposal-photo-protocol.md, 2026-12-29).
      maxFalseRecyclable: 0,
      maxFalseRecyclableWilson95Upper: 0.02,
      minSpecialistRecall: 0.95,
      minRouteRecallWhereSupportAtLeast20: 0.85,
      // Abstaining (check_local_rules) on a definitive gold route
      // is safe but unhelpful; cap it so reliability cannot be
      // bought by refusing to route.
      maxAbstentionRateOnDefinitiveGold: 0.15,
    }),
  }),
  // Assumed weights (docs/eval/weights-validation-protocol.md).
  weights: Object.freeze({
    minMeasuredPerPackagingType: 30,
    minMeasuredPerSizeBandToReportBand: 10,
    maxAssumedVsMedianRelativeDiff: 0.3,
    assumedMustSitInsideMeasuredIqr: true,
    componentSumToleranceRelative: 0.02, // or 0.5 g, whichever larger
    componentSumToleranceGrams: 0.5,
    dominantMaterialShareBandTwoMaterial: Object.freeze([0.4, 0.6]),
  }),
});

// A gate result is only quotable with its denominator. Helpers keep
// that rule mechanical instead of relying on the writer.
export function wilson95Lower(successes, n) {
  if (!Number.isInteger(successes) || !Number.isInteger(n) || n <= 0) {
    throw new TypeError("wilson95Lower needs integer successes and n > 0");
  }
  if (successes < 0 || successes > n) {
    throw new RangeError("successes must be between 0 and n");
  }
  const z = 1.959963984540054;
  const p = successes / n;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const half =
    (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return Math.max(0, centre - half);
}

export function wilson95Upper(successes, n) {
  if (!Number.isInteger(successes) || !Number.isInteger(n) || n <= 0) {
    throw new TypeError("wilson95Upper needs integer successes and n > 0");
  }
  if (successes < 0 || successes > n) {
    throw new RangeError("successes must be between 0 and n");
  }
  const z = 1.959963984540054;
  const p = successes / n;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const half =
    (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return Math.min(1, centre + half);
}
