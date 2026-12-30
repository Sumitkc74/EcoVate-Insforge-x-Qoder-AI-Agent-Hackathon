/**
 * Same-photo scan dedupe decisions (pure, unit-tested).
 *
 * Re-scanning the identical photo returns the stored scan with
 * no AI call and no attempt spent — but only when nothing the
 * user submitted changed. Product/packaging/materials changes
 * invalidate dedupe (fresh analysis). A material-condition
 * change does not need new AI: disposal is a deterministic
 * function of material + condition (lib/disposal.ts), so the
 * deduped answer recalculates it and the route persists the
 * new condition/disposal on the stored row. The recyclability
 * score is a material estimate, independent of condition and
 * disposal route: contaminated cardboard keeps its cardboard
 * score while its route changes. Before this, dedupe dropped
 * the disposal fields entirely and ignored condition, so a
 * clean cardboard box re-scanned as contaminated came back
 * with no disposal route.
 */
import { derivePrimaryMaterial } from './primary-material';
import { correctionFromScanRow } from './scan-corrections';
import type { CorrectedBasis } from './emission-factors';
import { assessCanonicalDisposal, parseCanonicalDisposalInput, parseMaterialConditionValue, type CanonicalDisposalInput, type DisposalAssessment } from './disposal';
import type { MaterialCondition } from './vision/material-prompt';

export interface StoredScanForDedupe {
  product_name?: unknown;
  materials?: unknown;
  material_condition?: unknown;
  disposal_recommendation?: unknown;
  disposal_input?: unknown;
  recyclability_score?: unknown;
  corrected_weight_kg?: unknown;
  corrected_material_breakdown?: unknown;
}

export interface SubmittedScanDetails {
  productName: string;
  packagingType: string;
  materials: string[];
  /** Null = not submitted; the stored condition stands. */
  materialCondition: MaterialCondition | null;
}

export interface DedupeDecision {
  /** True: product/packaging/materials changed — run a fresh scan. */
  invalidate: boolean;
  /** Condition the deduped answer must carry. */
  materialCondition: MaterialCondition | null;
  /** True when the submitted condition differs from the stored one. */
  conditionChanged: boolean;
  /** Disposal recalculated for materialCondition (never stale). */
  disposal: DisposalAssessment;
  disposalInput: CanonicalDisposalInput;
  /**
   * Material recyclability score, independent of condition and
   * disposal route (never zeroed because the route here is not
   * recycling). The route's recomputed research score wins
   * whenever supplied — it also repairs legacy rows whose
   * stored score was zeroed by the old disposal override.
   * Without a recomputed score the stored score stands, except
   * a suspect legacy 0 (see `scoreStale`), which is served as
   * null (unknown) rather than as a material score.
   */
  recyclabilityScore: number | null;
  /**
   * True when the stored score is 0 for a commonly recyclable
   * material and no recomputed material score was supplied:
   * that 0 is indistinguishable from a legacy disposal-zeroed
   * score, so it cannot be served as the material score. A
   * genuine material 0 (film/foam/trash: limited/not
   * recyclable) is not stale, and neither is any score once a
   * recomputed material score is available.
   */
  scoreStale: boolean;
  /**
   * The stored user correction (weight + material shares),
   * re-validated, or null. A deduped re-scan must price its
   * research figures on this basis — before this the dedupe
   * select never read the correction columns, so re-scanning
   * the identical photo silently reverted the Impact figures
   * to the assumed weight/split (and a condition/size change
   * then persisted that uncorrected footprint over the
   * corrected one).
   */
  corrected: CorrectedBasis | null;
}

const norm = (v: string) => v.trim().toLowerCase();

export function decideScanDedupe(
  stored: StoredScanForDedupe,
  storedPackagingType: string,
  submitted: SubmittedScanDetails,
  recomputedScore?: number | null,
): DedupeDecision {
  const materials = Array.isArray(stored.materials)
    ? stored.materials.filter((m): m is string => typeof m === 'string')
    : [];
  const invalidate =
    (submitted.productName !== '' &&
      norm(submitted.productName) !== norm(String(stored.product_name ?? ''))) ||
    (submitted.packagingType !== '' &&
      norm(submitted.packagingType) !== norm(storedPackagingType)) ||
    (submitted.materials.length > 0 &&
      submitted.materials.map(norm).sort().join('|') !==
        materials.map(norm).sort().join('|'));

  const storedCondition = parseMaterialConditionValue(stored.material_condition);
  const conditionChanged =
    submitted.materialCondition !== null &&
    submitted.materialCondition !== storedCondition;
  const materialCondition = conditionChanged
    ? submitted.materialCondition
    : storedCondition;
  // Always recalculate from material + effective condition: a
  // stored disposal_recommendation written under an older rule
  // (or missing, pre-0016 rows) must not be served as current.
  const storedInput = parseCanonicalDisposalInput(stored.disposal_input);
  const disposalInput: CanonicalDisposalInput = storedInput
    ? { ...storedInput, contamination: materialCondition }
    : { physical_material: derivePrimaryMaterial(materials, storedPackagingType), contamination: materialCondition, item: typeof stored.product_name === 'string' ? stored.product_name : null, packaging_type: storedPackagingType };
  const disposal = assessCanonicalDisposal(disposalInput);

  const storedScore =
    typeof stored.recyclability_score === 'number' &&
    Number.isFinite(stored.recyclability_score)
      ? stored.recyclability_score
      : null;
  const recomputed =
    typeof recomputedScore === 'number' && Number.isFinite(recomputedScore)
      ? recomputedScore : null;
  const scoreStale =
    recomputed === null && storedScore === 0 &&
    disposal.material_recyclability === 'commonly_recyclable';
  const recyclabilityScore =
    recomputed !== null ? recomputed
    : scoreStale ? null
    : storedScore;

  const corrected = correctionFromScanRow({
    materials,
    corrected_weight_kg: stored.corrected_weight_kg as number | string | null | undefined,
    corrected_material_breakdown: stored.corrected_material_breakdown,
  });

  return {
    corrected,
    invalidate,
    materialCondition,
    conditionChanged,
    disposal,
    disposalInput,
    recyclabilityScore,
    scoreStale,
  };
}
