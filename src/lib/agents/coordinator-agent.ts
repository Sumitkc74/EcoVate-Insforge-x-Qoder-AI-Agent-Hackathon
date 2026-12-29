/**
 * Coordinator Agent
 *
 * Orchestrates the identification stages in sequence:
 * Vision Agent → Research Agent. DIY ideas are NOT part of
 * the scan: they load separately on the results page, so a
 * failed idea generation can never fail the scan or hide the
 * Details and Recycle tabs. Returns aggregated results with
 * error handling.
 */

import { derivePrimaryMaterial } from '../primary-material';
import { runVisionAgent } from './vision-agent';
import { runResearchAgent } from './research-agent';
import { downgradeLowConfidenceVision, mergeVisionWithHints, selectVisionHints, withPackagingBodyMaterial, type VisionHints } from '../vision/vision-merge';
import type { ScanResult } from '../data/supabase';
import { assessDisposal } from '../disposal';
import type { MaterialCondition } from '../vision/material-prompt';
import type { PackagingSizeBand } from '../emission-factors';

export interface CoordinatorResult {
  success: boolean;
  data?: ScanResult;
  partialData?: Partial<ScanResult>;
  errors: string[];
  executionTimeMs: number;
}

export interface ManualScanInput {
  product_name?: string;
  packaging_type?: string;
  detected_materials?: string[];
  // Text read from the image by the free on-device OCR step.
  label_text?: string;
  // Automatic readings (OCR/shape/material guess). Hints only:
  // they never skip vision and never override an unsure read.
  hints?: VisionHints;
  material_condition?: MaterialCondition | null;
  // User-given size band for the weight estimate; absent =
  // unknown (standard central, wider range).
  packaging_size_band?: PackagingSizeBand;
}

// The coordinator's real stages, reported to the caller as they
// start — the scan page shows them while the analysis runs, so a
// long scan says what it is doing instead of one generic line.
// Only stages that actually run are reported: research is a local
// calculation that finishes instantly, so it has no step of its
// own, and vision is skipped entirely when manual details are
// supplied. DIY ideas have no step here at all: they load
// separately on the results page.
export type ScanStep = 'identifying';

/**
 * Free-plan fallback: when the caller supplies a product name and a
 * packaging type, Vision AI is skipped entirely. This keeps scans working
 * on backends where the Insforge AI gateway is unavailable (for example,
 * gated behind a paid plan), using only the deterministic research agent.
 * DIY ideas load separately on the results page, so the scan never
 * depends on the idea-generation models at all.
 */

export async function runCoordinatorAgent(
  imageBase64: string,
  manual?: ManualScanInput,
  // Epoch ms by which the whole scan should be done (the scan route
  // sets it ~50s out, inside the 60s function limit). Without it the
  // steps' timeouts added up to ~145s and Vercel killed the scan
  // mid-flight. Vision and DIY clamp their attempts to it.
  deadlineMs?: number,
  // Called as each real stage starts, so the caller can report
  // progress it actually knows. Optional: the retry route does not
  // stream, so it passes nothing.
  onStep?: (step: ScanStep) => void,
): Promise<CoordinatorResult> {
  const startTime = Date.now();
  const errors: string[] = [];
  const partialData: Partial<ScanResult> = {};
  // True when the material was never determined and the 'mixed
  // plastic' default was substituted (or nothing was found): the
  // results page says so instead of presenting the fallback as a
  // confident reading.
  let materialUnknown = false;
  let disposalItemContext: string | null = null;

  try {
    const manualProduct = manual?.product_name?.trim();
    const manualPackaging = manual?.packaging_type?.trim();
    const manualMaterials = (manual?.detected_materials || [])
      .map((m) => m.trim())
      .filter(Boolean);

    if (manualProduct && manualPackaging) {
      console.log('Coordinator: Skipping Vision Agent, using manual details...');
      partialData.scan_source = 'manual';
      partialData.product_name = manualProduct;
      partialData.packaging_type = manualPackaging;
      if (manualMaterials.length > 0) {
        partialData.detected_materials = manualMaterials;
      } else {
        partialData.detected_materials = ['mixed plastic'];
        materialUnknown = true;
      }
      // Prefer the text actually read from the image; otherwise
      // keep the manual-entry note.
      partialData.label_text = manual?.label_text?.trim()
        ? manual.label_text.trim()
        : 'Entered manually (AI vision unavailable)';
    } else {
      // Step 1: Vision Agent
      console.log('Coordinator: Running Vision Agent...');
      onStep?.('identifying');
      const { result: visionResult, error: visionError } = await runVisionAgent(imageBase64, deadlineMs);

      if (visionError || !visionResult) {
        // Vision is down, but the scan does not have to fail: the
        // on-device results (label text, detected shape, material
        // guess) the caller sent as hints can still build a usable
        // scan. Only fail outright when there are no hints at all.
        const autoHints = manual?.hints;
        const hasHints =
          manualProduct ||
          manualPackaging ||
          manualMaterials.length > 0 ||
          manual?.label_text?.trim() ||
          autoHints?.product_name ||
          autoHints?.packaging_type ||
          (autoHints?.detected_materials?.length ?? 0) > 0 ||
          autoHints?.label_text?.trim();
        if (!hasHints) {
          errors.push(`Vision Agent failed: ${visionError?.message || 'Unknown error'}`);
          return {
            success: false,
            errors,
            executionTimeMs: Date.now() - startTime,
          };
        }
        errors.push(
          `Vision Agent failed (${visionError?.message || 'Unknown error'}), using on-device results instead.`,
        );
        partialData.scan_source = 'on_device';
        partialData.product_name =
          manualProduct || autoHints?.product_name || 'Unknown';
        partialData.packaging_type =
          manualPackaging || autoHints?.packaging_type || 'unknown';
        if (manualMaterials.length > 0) {
          partialData.detected_materials = manualMaterials;
        } else if ((autoHints?.detected_materials?.length ?? 0) > 0) {
          partialData.detected_materials = autoHints!.detected_materials;
          // An automatic guess with vision down is not a
          // determination: keep the material flagged unknown so
          // no confident score is derived from the guess alone.
          materialUnknown = true;
        } else {
          partialData.detected_materials = ['mixed plastic'];
          materialUnknown = true;
        }
        partialData.label_text =
          manual?.label_text?.trim() || autoHints?.label_text?.trim()
            ? (manual?.label_text?.trim() || autoHints?.label_text?.trim())!
            : 'Read on-device (AI vision unavailable)';
      } else {
        // Vision stays the authority when it is specific; the
        // on-device results only fill in where its answer is vague
        // ("Unknown", just "plastic").
        const selectedHints = selectVisionHints(
          {
            product_name: manualProduct,
            packaging_type: manualPackaging,
            detected_materials: manualMaterials,
            label_text: manual?.label_text,
          },
          manual?.hints ?? {},
          visionResult.confidence,
        );
        const merged = withPackagingBodyMaterial(
          mergeVisionWithHints(
            downgradeLowConfidenceVision(visionResult, visionResult.confidence),
            selectedHints,
          ),
          selectedHints,
        );
        partialData.scan_source = 'ai_vision';
        partialData.material_condition = visionResult.condition ?? manual?.material_condition ?? null;
        // Physical observation for the disposal engine: item +
        // construction/separability, so an inseparable composite
        // routes as one item instead of by its primary material
        // alone. The model never reports disposal itself.
        disposalItemContext = [
          visionResult.item,
          visionResult.construction === 'inseparable_composite'
            ? 'inseparable composite' : null,
          visionResult.secondary_materials?.length
            ? `with ${visionResult.secondary_materials.join(', ')}` : null,
        ].filter(Boolean).join(', ') || null;
        partialData.product_name = merged.product_name;
        partialData.detected_materials = merged.detected_materials;
        partialData.label_text = merged.label_text;
        partialData.packaging_type = merged.packaging_type;
        materialUnknown = merged.detected_materials.length === 0;
      }
    }

    // A material that is only the generic 'mixed plastic' default
    // is not a determination either: the warning under-reported
    // before, because material_unknown was only set when the list
    // was empty. The research agent gets the same flag, so the
    // score it would compute from that default is dropped and
    // the results page says the score is unknown — except a
    // carton, whose 60 comes from the packaging type.
    partialData.material_condition = partialData.material_condition ?? manual?.material_condition ?? null;
    partialData.material_unknown =
      materialUnknown ||
      (partialData.detected_materials?.length === 1 &&
        partialData.detected_materials[0].toLowerCase() === 'mixed plastic');

    // Step 2: Research only. It is a local calculation that
    // finishes instantly, so there is no step of its own — and no
    // DIY call here at all: ideas load separately on the results
    // page, so a failed idea generation can never fail this scan.
    console.log('Coordinator: Running Research Agent...');
    const researchResult = await runResearchAgent(
      partialData.detected_materials!,
      partialData.packaging_type!,
      {
        materialUnknown: partialData.material_unknown === true,
        sizeBand: manual?.packaging_size_band ?? 'unknown',
      },
    );

    // Process Research Agent result
    if (researchResult.error || !researchResult.result) {
      errors.push(`Research Agent failed: ${researchResult.error?.message || 'Unknown error'}`);
    } else {
      partialData.carbon_footprint_kg = researchResult.result.carbon_footprint_kg;
      partialData.recyclability_score = researchResult.result.recyclability_score;
      // The assumed weight and per-material factors travel with
      // the result so the Impact tab can show what the footprint
      // and the split are based on — the breakdown used to be
      // stripped to bare percentages.
      partialData.estimated_weight_kg = researchResult.result.estimated_weight_kg;
      partialData.weight_estimate = researchResult.result.weight_estimate;
      partialData.packaging_size_band = researchResult.result.packaging_size_band;
      partialData.material_breakdown = researchResult.result.material_breakdown.map(m => ({
        material: m.material,
        percentage: m.percentage,
        carbon_intensity: m.carbon_intensity,
      }));
      partialData.material_breakdown_basis = researchResult.result.material_breakdown_basis;
      partialData.material_breakdown_estimated = researchResult.result.material_breakdown_estimated;
      partialData.material_breakdown_note = researchResult.result.material_breakdown_note;
    }

    // Disposal is deterministic, but a throw here used to fail
    // the whole scan as a generic error with no signal naming
    // disposal. Record it as its own monitored error and answer
    // 'unknown / check local rules' instead of inventing a route.
    try {
      partialData.disposal_input = {
        physical_material: derivePrimaryMaterial(partialData.detected_materials, partialData.packaging_type),
        contamination: partialData.material_condition ?? null,
        item: [partialData.product_name, disposalItemContext].filter(Boolean).join(', ') || null,
        packaging_type: partialData.packaging_type ?? null,
      };
      partialData.disposal = assessDisposal(partialData.disposal_input.physical_material, partialData.disposal_input.contamination, { item: partialData.disposal_input.item, packagingType: partialData.disposal_input.packaging_type });
    } catch (disposalError) {
      console.error('Disposal assessment failed:', disposalError);
      errors.push('Disposal assessment failed; disposal is unknown for this scan.');
      void import('../alerts')
        .then((alerts) => alerts.recordDisposalErrorAlert('coordinator'))
        .catch(() => { /* monitoring must never fail the scan */ });
      partialData.disposal = {
        physical_material: derivePrimaryMaterial(partialData.detected_materials, partialData.packaging_type),
        contamination: partialData.material_condition ?? null,
        material_recyclability: 'unknown',
        local_eligibility: 'unknown',
        jurisdiction: null,
        recyclable: null,
        disposal_recommendation: 'unknown',
        local_acceptance: 'not_applicable',
        disposal_note: 'Disposal could not be worked out for this scan. Check your local rules.',
        preparation_required: [],
        uncertainties: ['material_unknown'],
        rule_id: 'assessment-failed',
      };
    }
    // The recyclability score is a material estimate and stays
    // independent of disposal: a contaminated cardboard box is
    // still cardboard (score from research above), even when
    // the route here is compost/general waste/check-local. The
    // disposal assessment — not a zeroed score — carries the
    // local eligibility and route.
    // No DIY ideas here by design: they load separately on the
    // results page via /api/diy-ideas, so this scan succeeds with
    // identification + research even when idea generation is down.
    // The field is required on ScanResult, so it is an empty list
    // until the results page fills it.
    partialData.diy_ideas = [];

    const executionTimeMs = Date.now() - startTime;

    // Check if we have enough data to return success
    const hasMinimumData = partialData.product_name && partialData.packaging_type;
    
    if (hasMinimumData) {
      return {
        success: errors.length === 0,
        data: partialData as ScanResult,
        partialData: errors.length > 0 ? partialData : undefined,
        errors,
        executionTimeMs,
      };
    } else {
      return {
        success: false,
        partialData,
        errors: [...errors, 'Insufficient data collected'],
        executionTimeMs,
      };
    }
  } catch (error) {
    const executionTimeMs = Date.now() - startTime;
    errors.push(`Coordinator error: ${(error as Error).message}`);
    
    return {
      success: false,
      partialData: Object.keys(partialData).length > 0 ? partialData : undefined,
      errors,
      executionTimeMs,
    };
  }
}
