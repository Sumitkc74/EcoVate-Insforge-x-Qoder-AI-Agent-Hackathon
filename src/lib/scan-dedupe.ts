/**
 * Same-photo scan dedupe decisions (pure, unit-tested).
 *
 * Re-scanning the identical photo returns the stored scan with
 * no AI call and no attempt spent — but only when nothing the
 * user submitted changed. Product/packaging/materials changes
 * invalidate dedupe (fresh analysis). A material-condition
 * change does not need new AI: disposal is a deterministic
 * function of material + condition (lib/disposal.ts), so the
 * deduped answer recalculates it (and the recyclability score
 * it gates) and the route persists the new condition/disposal
 * on the stored row. Before this, dedupe dropped the disposal
 * fields entirely and ignored condition, so a clean cardboard
 * box re-scanned as contaminated came back with no disposal
 * route and the old score.
 */
import { assessDisposal, parseMaterialConditionValue, type DisposalAssessment } from './disposal';
import type { MaterialCondition } from './vision/material-prompt';

export interface StoredScanForDedupe {
  product_name?: unknown;
  materials?: unknown;
  material_condition?: unknown;
  disposal_recommendation?: unknown;
  recyclability_score?: unknown;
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
  /**
   * Recyclability score for the deduped answer: 0 when the
   * recalculated disposal says not recyclable (same rule the
   * coordinator applies), otherwise the stored score — except
   * a stored 0 that only came from the old condition, which
   * cannot be un-zeroed without the research inputs, so it
   * stays 0 and `scoreStale` says a fresh scan would recompute.
   */
  recyclabilityScore: number | null;
  scoreStale: boolean;
}

const norm = (v: string) => v.trim().toLowerCase();

export function decideScanDedupe(
  stored: StoredScanForDedupe,
  storedPackagingType: string,
  submitted: SubmittedScanDetails,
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
  const disposal = assessDisposal(materials[0] ?? null, materialCondition);

  const storedScore =
    typeof stored.recyclability_score === 'number' &&
    Number.isFinite(stored.recyclability_score)
      ? stored.recyclability_score
      : null;
  const recyclabilityScore =
    disposal.recyclable === false ? 0 : storedScore;
  const scoreStale =
    conditionChanged && disposal.recyclable !== false && storedScore === 0;

  return {
    invalidate,
    materialCondition,
    conditionChanged,
    disposal,
    recyclabilityScore,
    scoreStale,
  };
}
