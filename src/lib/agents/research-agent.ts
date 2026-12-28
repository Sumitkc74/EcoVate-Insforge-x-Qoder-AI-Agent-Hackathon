/**
 * Research Agent
 *
 * Turns detected materials + packaging type into the Impact
 * tab's figures. Production footprint comes from the documented
 * factor table in src/lib/emission-factors.ts (DESNZ/DEFRA
 * material-use primary factors with published ranges, ICE
 * cross-checks); there is no in-house carbon table any more.
 * A material with no published factor (bioplastic, lined
 * carton, anything unrecognised) contributes nothing — no
 * stand-in factor — and the result reports what share of the
 * item the figure covers. Recyclability is a separate
 * heuristic (below), not an emission factor.
 */

import { emissionFactorFor, estimatePackagingWeight, estimateProductionCo2e, type CorrectedBasis, type PackagingSizeBand, type WeightEstimate } from '../emission-factors';
import { materialComposition, materialCompositionNote, type MaterialCompositionBasis } from '../primary-material';

export interface ResearchResult {
  // Null when the item could not be scored at all (no materials
  // detected, none with a published production factor, or the
  // material was never determined and the list holds only the
  // 'mixed plastic' default): null means "no evidence", and the
  // results page says the score is unknown — a 0 here used to
  // render as a fabricated "0%" next to the uncertainty note,
  // and a material the table had never heard of used to score a
  // flat 50 / borrow the mixed-plastic carbon factor.
  carbon_footprint_kg: number | null;
  recyclability_score: number | null;
  // carbon_intensity is absent for a material with no published
  // production factor: the results page hides the per-material
  // intensity line instead of showing a guessed factor as that
  // material's own.
  material_breakdown: { material: string; percentage: number; carbon_intensity?: number }[];
  // Where the shares came from, stated explicitly so no caller
  // presents an assumed split as measured: 'estimated' (the
  // shared dominant-share assumption), 'user_corrected', or
  // 'unknown' (no breakdown). The note is the plain-English
  // uncertainty wording for display.
  material_breakdown_basis: MaterialCompositionBasis;
  material_breakdown_estimated: boolean;
  material_breakdown_note: string;
  // Share (0-100) of the item's assumed weight the footprint
  // covers, and the materials excluded for lack of a factor.
  // Null/empty when there is no footprint at all. Callers that
  // display the footprint should surface a share below 100
  // rather than present a partial figure as the whole item's.
  carbon_footprint_known_share_percent: number | null;
  carbon_footprint_unknown_materials: string[];
  // No sourced per-material water/energy factors are used, and
  // no caller reads these fields (checked: coordinator, scan,
  // diy-ideas and the results page ignore them). They stay in
  // the shape as null — "not estimated" — instead of the old
  // invented per-kg table's numbers, which nothing displayed
  // but which read as data. Remove the fields entirely once
  // any external consumer of the shape is ruled out.
  water_usage_liters: number | null;
  energy_consumption_mj: number | null;
  // Assumed weight (kg) the footprint math used — the Impact tab
  // shows it so the figure's basis is visible, not just its value.
  estimated_weight_kg: number;
  // Material-aware weight range + basis (null on a user
  // correction, where the corrected weight is the basis).
  weight_estimate: WeightEstimate | null;
  packaging_size_band: PackagingSizeBand;
}

// Recyclability heuristic, kept separate from the emission
// factors on purpose: these are rough 0-100 ratings of how
// widely each material is accepted and successfully reprocessed
// in typical curbside programs (glass/aluminium/paper/cardboard
// high, mixed plastic and bioplastic low, a lined carton judged
// as the assembled item). They are not measurements, not
// city-specific, and not derived from the CO2e factors — the UI
// says local rules decide. Bioplastic and tetra pak appear
// here (a rating can be stated as a heuristic) even though
// they have no production factor (a footprint cannot).
const RECYCLABILITY_HEURISTIC: Record<string, number> = {
  'pet plastic': 85,
  'hdpe plastic': 90,
  glass: 95,
  aluminum: 95,
  steel: 90,
  paper: 95,
  cardboard: 95,
  'mixed plastic': 40,
  bioplastic: 30,
  'tetra pak': 60,
  // Clearly non-recyclable residual waste: a determined 0,
  // unlike an unknown material, which scores null. Physical
  // residual materials (prompt physical-observation-v1) score
  // the same curbside 0 the old "trash" label carried.
  trash: 0,
  'plastic film': 0,
  'metallised film': 0,
  foam: 0,
};

function recyclabilityFor(material: string): number | null {
  const key = material.trim().toLowerCase();
  if (!key) return null;
  if (key === 'aluminium' || key.includes('aluminium')) return RECYCLABILITY_HEURISTIC.aluminum;
  if (RECYCLABILITY_HEURISTIC[key] !== undefined) return RECYCLABILITY_HEURISTIC[key];
  // Longest contained key wins, so "PET plastic bottle" matches
  // 'pet plastic', not a shorter incidental substring.
  const substringKey = Object.keys(RECYCLABILITY_HEURISTIC)
    .filter((known) => key.includes(known))
    .sort((a, b) => b.length - a.length)[0];
  return substringKey === undefined ? null : RECYCLABILITY_HEURISTIC[substringKey];
}

// Assumed packaging weight comes from the material-aware
// estimator in lib/emission-factors.ts (type x primary
// material x size band, published-example ranges) — the same
// basis DIY points use, so display and points cannot drift.
// An unknown/blank type keeps the historical 50 g display
// default here (the scan always has a type by this point);
// the points path treats a missing type as no basis instead.

export async function runResearchAgent(
  detectedMaterials: string[],
  packagingType: string,
  // True when the material was never determined and the list
  // holds only the generic 'mixed plastic' default: the figures
  // the table produces for that default are not this item's
  // figures, so they are dropped (below) and the results page
  // says the score is unknown.
  options?: { materialUnknown?: boolean; corrected?: CorrectedBasis | null; sizeBand?: PackagingSizeBand },
): Promise<{ result: ResearchResult | null; error: Error | null }> {
  try {
    const sizeBand = options?.sizeBand ?? 'unknown';
    const weightEstimate = options?.corrected
      ? null
      : estimatePackagingWeight(packagingType, detectedMaterials, sizeBand);
    const estimatedWeight =
      options?.corrected?.weightKg ?? weightEstimate?.centralKg ?? 0.05;

    // Material composition from the one shared helper
    // (primary-material.ts): the same dominant-share estimate
    // the points/recycling bases price, or the user's validated
    // correction. This agent used to split equally while points
    // used dominant shares, so one item carried two splits.
    const composition = materialComposition(
      detectedMaterials, packagingType, options?.corrected?.breakdown,
    );
    const materialBreakdown = composition.breakdown.map(({ material, percentage }) => ({
      material,
      percentage,
      recyclability: recyclabilityFor(material),
      // Central production factor, absent when the material
      // has no published factor — never a stand-in.
      carbon_intensity: emissionFactorFor(material)?.productionKgCo2ePerKg.central,
    }));

    // Production footprint from the documented factors over
    // the known share only; null when no material has a factor.
    const production = estimateProductionCo2e(
      materialBreakdown, estimatedWeight,
      weightEstimate
        ? { low: weightEstimate.lowKg, central: weightEstimate.centralKg, high: weightEstimate.highKg }
        : null,
    );

    // The score averages only the materials the heuristic
    // knows, renormalised over their share. An unknown material
    // contributes no evidence: if nothing matched, there is no
    // score at all (null — the results page says "Recyclability
    // unknown"), not the old flat 50 for any material the table
    // had never heard of.
    const matchedItems = materialBreakdown.filter((m) => m.recyclability !== null);
    const matchedShare = matchedItems.reduce((sum, m) => sum + m.percentage, 0);
    let recyclabilityScore: number | null = null;
    if (matchedItems.length > 0 && matchedShare > 0) {
      recyclabilityScore = Math.round(
        matchedItems.reduce((sum, m) => sum + ((m.recyclability ?? 0) * m.percentage) / matchedShare, 0),
      );
    }

    // A lined carton is judged as the assembled item, not its
    // layers: paper, plastic and aluminium are each recyclable
    // on their own, but the carton as a whole usually is not
    // taken curbside. Its score is the tetra pak heuristic (60),
    // not the average of the layers. The footprint gets no such
    // exception: a lined carton has no published production
    // factor, so an unknown-material carton has no footprint
    // figure (it used to borrow the tetra pak mock row).
    const packagingLower = packagingType.toLowerCase();
    const cartonScore = packagingLower === 'carton' || packagingLower === 'tetra pak';
    if (cartonScore) {
      recyclabilityScore = RECYCLABILITY_HEURISTIC['tetra pak'];
    }

    // When the material was never determined, the figures the
    // table produced for the 'mixed plastic' default are not
    // this item's figures: there is no score and no footprint
    // to show, and the breakdown — which would list the default
    // as if it were the item — is dropped too. The one exception
    // is a carton: its 60 comes from the packaging type, which
    // is known, not from the unknown layers, so a carton keeps
    // its score (the breakdown still goes, since the layers are
    // unknown, and there is no footprint: see above).
    const materialUnknown = options?.materialUnknown === true;
    const scored = !materialUnknown || cartonScore;

    const result: ResearchResult = {
      // No materials detected, or none with a published factor,
      // means no evidence for a footprint: null, not 0 and not
      // a stand-in factor. The weight stays (it comes from the
      // packaging type, which is still known).
      carbon_footprint_kg:
        detectedMaterials.length > 0 && !materialUnknown && production !== null
          ? Math.round(production.central * 1000) / 1000
          : null,
      recyclability_score:
        detectedMaterials.length > 0 && scored && recyclabilityScore !== null
          ? Math.min(100, Math.max(0, recyclabilityScore))
          : null,
      material_breakdown: materialUnknown
        ? []
        : materialBreakdown.map(m => ({
            material: m.material,
            percentage: m.percentage,
            carbon_intensity: m.carbon_intensity,
          })),
      material_breakdown_basis: materialUnknown ? 'unknown' : composition.basis,
      material_breakdown_estimated: !materialUnknown && composition.estimated,
      material_breakdown_note: materialUnknown
        ? materialCompositionNote('unknown')
        : composition.note,
      carbon_footprint_known_share_percent:
        detectedMaterials.length > 0 && !materialUnknown && production !== null
          ? production.knownSharePercent
          : null,
      carbon_footprint_unknown_materials:
        detectedMaterials.length > 0 && !materialUnknown && production !== null
          ? production.unknownMaterials
          : [],
      water_usage_liters: null,
      energy_consumption_mj: null,
      estimated_weight_kg: estimatedWeight,
      weight_estimate: weightEstimate,
      packaging_size_band: sizeBand,
    };

    return { result, error: null };
  } catch (error) {
    console.error('Research Agent error:', error);
    return { result: null, error: error as Error };
  }
}
