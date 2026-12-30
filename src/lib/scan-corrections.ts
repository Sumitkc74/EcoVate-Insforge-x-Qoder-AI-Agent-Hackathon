/**
 * User-corrected weight / material proportions for a scan.
 *
 * The scan assumes a weight from the packaging type and an
 * estimated material split (lib/primary-material.ts). The user may know better (a weighed
 * item, one dominant material); a validated correction is
 * stored on the scan row (corrected_weight_kg +
 * corrected_material_breakdown, docs/analytics.sql) and then
 * becomes the basis for the Impact figures and the DIY points
 * preview/selection/award (one calculation:
 * environmentalImpactMetrics in lib/emission-factors.ts). Until that SQL is run the API reports
 * persisted:false and the page labels the correction
 * preview-only — never silently "saved".
 *
 * Validation is server-side and strict, because the correction
 * feeds points: weight 1 g–5 kg, shares only for the scan's own
 * detected materials (no invented materials), each 0–100,
 * at least one above 0, normalised to sum to 100. Points stay
 * bounded by the existing saving cap in emission-factors.
 */

import {
  environmentalImpactMetrics,
  type AvoidedEstimate,
  type CorrectedBasis,
  type PackagingSizeBand,
} from './emission-factors';
import { normalizeMaterialShares } from './primary-material';

export const CORRECTION_MIN_WEIGHT_G = 1;
export const CORRECTION_MAX_WEIGHT_G = 5000;

export interface ScanCorrectionInput {
  weightGrams: unknown;
  shares: unknown; // [{ material, percentage }]
}

export type CorrectionValidation =
  | { ok: true; basis: CorrectedBasis }
  | { ok: false; error: string };

export function validateScanCorrection(
  input: ScanCorrectionInput,
  scanMaterials: readonly string[] | null | undefined,
): CorrectionValidation {
  const weightG = Number(input.weightGrams);
  if (
    !Number.isFinite(weightG) ||
    weightG < CORRECTION_MIN_WEIGHT_G ||
    weightG > CORRECTION_MAX_WEIGHT_G
  ) {
    return {
      ok: false,
      error: `Weight must be between ${CORRECTION_MIN_WEIGHT_G} and ${CORRECTION_MAX_WEIGHT_G} grams.`,
    };
  }
  const materials = (scanMaterials ?? []).filter(
    (m): m is string => typeof m === 'string' && m.trim() !== '',
  );
  if (materials.length === 0) {
    return { ok: false, error: 'This scan has no detected materials to correct.' };
  }
  // The undetermined-material default is not a material the
  // user can apportion: correcting it would price a guess.
  if (materials.length === 1 && materials[0].trim().toLowerCase() === 'mixed plastic') {
    return { ok: false, error: 'The material was not determined for this scan, so its split cannot be corrected.' };
  }
  if (!Array.isArray(input.shares)) {
    return { ok: false, error: 'Material shares are required.' };
  }
  const byMaterial = new Map<string, number>();
  for (const entry of input.shares) {
    if (!entry || typeof entry !== 'object') {
      return { ok: false, error: 'Each share needs a material and a percentage.' };
    }
    const { material, percentage } = entry as { material?: unknown; percentage?: unknown };
    if (typeof material !== 'string' || !material.trim()) {
      return { ok: false, error: 'Each share needs a material and a percentage.' };
    }
    const pct = Number(percentage);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      return { ok: false, error: 'Each material share must be between 0 and 100.' };
    }
    const key = material.trim().toLowerCase();
    if (byMaterial.has(key)) {
      return { ok: false, error: `Duplicate share for ${material.trim()}.` };
    }
    byMaterial.set(key, pct);
  }
  // Exactly the scan's materials: no invented material, none dropped.
  for (const material of materials) {
    if (!byMaterial.has(material.trim().toLowerCase())) {
      return { ok: false, error: `Missing a share for ${material}.` };
    }
  }
  if (byMaterial.size !== materials.length) {
    return { ok: false, error: 'Shares must cover only the materials detected in this scan.' };
  }
  const sum = [...byMaterial.values()].reduce((a, b) => a + b, 0);
  if (sum <= 0) {
    return { ok: false, error: 'At least one material share must be above 0.' };
  }
  return {
    ok: true,
    basis: {
      weightKg: Math.round(weightG) / 1000,
      // Shared normalizer: the results-page preview scales the
      // same way, so preview and saved basis cannot drift.
      breakdown: normalizeMaterialShares(materials.map((material) => ({
        material,
        percentage: byMaterial.get(material.trim().toLowerCase()) ?? 0,
      }))),
    },
  };
}

/** Read a stored correction off a scan row, re-validated. Null = none/invalid. */
export function correctionFromScanRow(scan: {
  materials?: string[] | null;
  corrected_weight_kg?: number | string | null;
  corrected_material_breakdown?: unknown;
}): CorrectedBasis | null {
  const weightKg = Number(scan.corrected_weight_kg);
  if (!Number.isFinite(weightKg) || weightKg <= 0) return null;
  const result = validateScanCorrection(
    { weightGrams: weightKg * 1000, shares: scan.corrected_material_breakdown },
    scan.materials,
  );
  return result.ok ? result.basis : null;
}

export interface CorrectionImpact {
  /** Production footprint on the corrected basis (central, kg). */
  carbonFootprintKg: number | null;
  /** Full production estimate (range + known share). */
  production: AvoidedEstimate | null;
  recycling: AvoidedEstimate | null;
  upcycle: AvoidedEstimate | null;
  /** Reward points, capped exactly as the award prices them. */
  pointsIfVerified: number;
}

/** Scan context the reward cap prices against (assumed range). */
export interface CorrectionContext {
  materials?: string[] | null;
  packagingType?: string | null;
  sizeBand?: PackagingSizeBand;
}

/**
 * Recalculated figures on a validated corrected basis.
 * Delegates to environmentalImpactMetrics — the same function
 * the results-page preview, the saved correction, and the DIY
 * reward use — so a share change moves the footprint (not
 * just a weight-ratio scaling) and points carry the reward
 * cap on weight above the assumed range in every surface.
 */
export function correctionImpact(
  basis: CorrectedBasis,
  context: CorrectionContext = {},
): CorrectionImpact {
  const metrics = environmentalImpactMetrics({ ...context, corrected: basis });
  return {
    carbonFootprintKg: metrics.carbonFootprintKg,
    production: metrics.production,
    recycling: metrics.recycling,
    upcycle: metrics.upcycle,
    pointsIfVerified: metrics.pointsIfVerified,
  };
}

/** True when an update failed only because the correction columns do not exist yet. */
export function isMissingCorrectionColumnError(
  error: { code?: string; message?: string } | null | undefined,
): boolean {
  if (!error) return false;
  const text = `${error.code ?? ''} ${error.message ?? ''}`;
  return /corrected_weight_kg|corrected_material_breakdown|42703|PGRST204/.test(text);
}
