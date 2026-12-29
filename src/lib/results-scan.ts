/**
 * Results page data source.
 *
 * A saved scan (real scanId) is NEVER rendered from the URL `data`
 * param: that param is bearer data — anyone holding the link (or
 * crafting one) could render another user's scan without any
 * ownership check. Saved scans are fetched by scanId through the
 * ownership-checked API instead, and any `data` param is stripped.
 *
 * Only an unsaved `temp_` scan (save failed, no server row exists
 * to verify against) may render from `data`: the URL is the only
 * copy, and it contains nothing the holder does not already have.
 */
import { derivePrimaryMaterial, materialCompositionNote } from './primary-material';
import type { DIYIdea, ScanResult } from '@/lib/data/supabase';
import { assessCanonicalDisposal, parseCanonicalDisposalInput, parseMaterialConditionValue } from './disposal';

export function isSavedScanId(scanId: string | null | undefined): boolean {
  return !!scanId && !scanId.startsWith('temp_');
}

export function mayRenderDataParam(scanId: string | null | undefined): boolean {
  return !isSavedScanId(scanId);
}

interface StoredScanRow {
  product_name?: string | null;
  materials?: string[] | null;
  label_text?: string | null;
  carbon_footprint?: number | string | null;
  recyclability_score?: number | null;
  scan_source?: string | null;
  material_condition?: string | null;
  disposal_recommendation?: string | null;
  disposal_input?: unknown;
  packaging_size_band?: string | null;
}

interface StoredResearch {
  carbon_footprint_kg?: number | null;
  recyclability_score?: number | null;
  material_breakdown?: { material: string; percentage: number; carbon_intensity?: number }[] | null;
  material_breakdown_basis?: ScanResult['material_breakdown_basis'];
  material_breakdown_estimated?: boolean;
  material_breakdown_note?: string;
  estimated_weight_kg?: number | null;
  corrected_weight_kg?: number | null;
  corrected_material_breakdown?: { material: string; percentage: number }[] | null;
  weight_estimate?: ScanResult['weight_estimate'];
  packaging_size_band?: ScanResult['packaging_size_band'];
}

/** Map the ownership-checked /api/diy-ideas storedOnly response to ScanResult. */
export function scanResultFromStored(result: {
  scan?: StoredScanRow | null;
  packagingType?: string | null;
  diyIdeas?: DIYIdea[] | null;
  research?: StoredResearch | null;
}): ScanResult | null {
  const scan = result.scan;
  if (!scan || typeof scan.product_name !== 'string') return null;
  const research = result.research ?? null;
  const source = scan.scan_source;
  return {
    product_name: scan.product_name,
    detected_materials: Array.isArray(scan.materials) ? scan.materials : [],
    label_text: scan.label_text ?? '',
    packaging_type: result.packagingType || 'container',
    scan_source:
      source === 'manual' || source === 'ai_vision' || source === 'on_device' ? source : undefined,
    carbon_footprint_kg:
      scan.carbon_footprint === null || scan.carbon_footprint === undefined
        ? (research?.carbon_footprint_kg ?? null)
        : Number(scan.carbon_footprint),
    // Material score, independent of disposal: prefer the
    // recomputed research score (it reflects any corrected
    // material shares and repairs legacy rows whose stored
    // score was zeroed by a non-recycle disposal route); the
    // stored score is only a fallback when research has none.
    recyclability_score: research?.recyclability_score ?? scan.recyclability_score ?? null,
    estimated_weight_kg: research?.estimated_weight_kg ?? null,
    weight_estimate: research?.weight_estimate ?? null,
    packaging_size_band: research?.packaging_size_band, 
    corrected_weight_kg: research?.corrected_weight_kg ?? null,
    corrected_material_breakdown: research?.corrected_material_breakdown ?? null,
    material_breakdown: (research?.material_breakdown || []).map((m) => ({
      material: m.material,
      percentage: m.percentage,
      carbon_intensity: m.carbon_intensity,
    })),
    // Older responses carry no basis: a stored correction means
    // user_corrected, a bare breakdown is the estimated split —
    // never silently presented as measured.
    material_breakdown_basis:
      research?.material_breakdown_basis ??
      ((research?.material_breakdown || []).length === 0
        ? 'unknown'
        : research?.corrected_material_breakdown
          ? 'user_corrected'
          : 'estimated'),
    material_breakdown_estimated:
      research?.material_breakdown_estimated ??
      ((research?.material_breakdown || []).length > 0 &&
        !research?.corrected_material_breakdown),
    material_breakdown_note:
      research?.material_breakdown_note ??
      materialCompositionNote(
        (research?.material_breakdown || []).length === 0
          ? 'unknown'
          : research?.corrected_material_breakdown
            ? 'user_corrected'
            : 'estimated',
        (research?.material_breakdown || []).length,
      ),
    material_condition: parseMaterialConditionValue(scan.material_condition),
    disposal_input: parseCanonicalDisposalInput(scan.disposal_input) ?? {
      physical_material: derivePrimaryMaterial(Array.isArray(scan.materials) ? scan.materials : null, result.packagingType),
      contamination: parseMaterialConditionValue(scan.material_condition),
      item: scan.product_name, packaging_type: result.packagingType ?? null,
    },
    disposal: assessCanonicalDisposal(parseCanonicalDisposalInput(scan.disposal_input) ?? {
      physical_material: derivePrimaryMaterial(Array.isArray(scan.materials) ? scan.materials : null, result.packagingType),
      contamination: parseMaterialConditionValue(scan.material_condition),
      item: scan.product_name, packaging_type: result.packagingType ?? null,
    }),
    diy_ideas: Array.isArray(result.diyIdeas) ? result.diyIdeas : [],
  };
}
