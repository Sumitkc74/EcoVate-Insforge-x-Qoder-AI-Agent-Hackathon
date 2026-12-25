/**
 * Emission factors for the Impact tab's CO2e figures.
 *
 * What this table is: approximate net greenhouse-gas factors for
 * recycling a material instead of landfilling it, in kg CO2e per
 * kg of material. Negative recycling values mean avoided
 * emissions (recycling displaces virgin production); the
 * "avoided vs landfill" figure is landfill minus recycling.
 *
 * Sources (see docs/environmental-methodology.md for the full
 * note):
 * - US EPA Waste Reduction Model (WARM), version 16, December
 *   2023, Exhibit 1-1 / recycling chapter Exhibit 2-2: net
 *   MTCO2E per short ton by material and management route.
 *   Converted here with 1 MTCO2E/short ton = 1.102 kg CO2e/kg
 *   and rounded to two significant figures — these are
 *   order-of-magnitude planning factors, not measurements of
 *   any one item.
 * - UK DEFRA/DESNZ greenhouse-gas conversion factors were used
 *   as a cross-check only. Their waste-disposal factors use a
 *   different allocation (reprocessing burdens sit with the user
 *   of the recycled material, so recycling is transport-only),
 *   which is why they cannot be averaged with WARM; the
 *   methodology doc explains the difference.
 *
 * Uncertainty: low/high are an illustrative range, roughly
 * +/-30% around the WARM central value, widened where published
 * variants disagree more (paper and cardboard, whose WARM
 * figures include a large forest-carbon storage credit that
 * other accounting excludes; aluminium cans vs ingot). The
 * range is not a statistical confidence interval.
 *
 * Materials with no published WARM factor (bioplastic, lined
 * cartons / Tetra Pak composites) deliberately have no entry:
 * the estimate excludes them and says so, rather than inventing
 * a factor.
 *
 * Production factors (productionKgCo2ePerKg) are a separate
 * quantity: approximate cradle-to-gate emissions of making
 * 1 kg of the material, used for the Impact tab's production
 * footprint. Central values are the UK DESNZ/DEFRA greenhouse
 * gas conversion factors' "material use" primary-material
 * factors (kg CO2e per tonne, divided by 1000, rounded to two
 * significant figures; plastic factors include forming,
 * aluminium cans/foil excludes it). Low/high span the same
 * table's recycled-feedstock factor and the Inventory of
 * Carbon & Energy (ICE, University of Bath / Circular Ecology)
 * general/virgin values where those disagree — recycled
 * content is unknown for a scanned item, so the range is wide
 * where that matters (aluminium especially: primary smelting
 * dominates, recycled feedstock is an order of magnitude
 * lower). Like the WARM ranges, this is an illustrative span
 * of published variants, not a confidence interval, and no
 * value here supports more than two significant figures.
 */

/** Publisher pages for the factor sets above (see methodology doc). */
export const EMISSION_FACTOR_REFERENCES = [
  {
    label: 'US EPA Waste Reduction Model (WARM) v16 documentation (Dec 2023)',
    url: 'https://www.epa.gov/system/files/documents/2023-12/warm-background_v16_dec.pdf',
    covers: 'Recycling vs landfill factors',
  },
  {
    label: 'US EPA Waste Reduction Model versions',
    url: 'https://www.epa.gov/waste-reduction-model/versions-waste-reduction-model',
    covers: 'WARM version history',
  },
  {
    label: 'UK DESNZ/DEFRA greenhouse gas reporting conversion factors',
    url: 'https://www.gov.uk/government/publications/greenhouse-gas-reporting-conversion-factors-2026',
    covers: 'Production (material use) factors — publisher page for the current edition',
  },
  {
    label: 'Circular Ecology Inventory of Carbon & Energy (ICE) database',
    url: 'https://circularecology.com/embodied-carbon-footprint-database.html',
    covers: 'Production range cross-checks (educational-use terms apply)',
  },
] as const;

export interface EmissionFactor {
  /** Canonical material name, matching the research agent / recycling guidance keys. */
  material: string;
  /** Net kg CO2e per kg recycled (negative = avoided emissions). Approximate. */
  recyclingKgCo2ePerKg: number;
  /** Net kg CO2e per kg landfilled. Approximate. */
  landfillKgCo2ePerKg: number;
  /** Avoided kg CO2e per kg when recycled instead of landfilled: low / central / high. */
  avoidedVsLandfill: { low: number; central: number; high: number };
  /**
   * Cradle-to-gate production kg CO2e per kg of material:
   * low / central / high (see header for sources). Central is
   * the primary-material factor; the range covers recycled
   * feedstock through virgin-production variants.
   */
  productionKgCo2ePerKg: { low: number; central: number; high: number };
  /** One-line basis, shown in docs; not rendered per item. */
  basis: string;
}

// WARM v16 net factors (MTCO2E/short ton, recycling / landfill),
// converted x1.102 and rounded: aluminium cans -9.13/+0.02,
// steel cans -1.83/+0.02, glass -0.28/+0.02, PET -1.04/+0.02
// (v15: -1.15), HDPE -0.76/+0.02 (v15: -0.89), mixed plastics
// -0.93/+0.02, mixed paper -3.55/+0.07, corrugated containers
// -3.14/+0.18.
//
// Production factors (kg CO2e/kg, low/central/high): DESNZ/
// DEFRA material-use primary factors as central (PET 3.86,
// HDPE 3.09, average plastics 3.17, steel cans 2.86, glass
// 1.40, paper 1.34, board 1.20, aluminium cans/foil excl.
// forming 9.11), low from the same table's recycled-feedstock
// factor (PET 2.21, HDPE 1.77, average plastics 1.57, glass
// 0.82, paper 1.05, board 1.10) or ICE general values where
// lower (steel general 1.46, aluminium general/world-average
// 6.67), high from ICE virgin values where above central
// (aluminium virgin primary 13.1, paper 1.49, average rigid
// plastics 3.35, mixed paper/board 1.29). Rounded to two
// significant figures. Aluminium's low end deliberately does
// not use the recycled-feedstock factor (~1.0): a can's
// recycled content is unknown but rarely near 100%, and the
// ICE general value already averages typical recycled
// content; the methodology doc says so.
export const EMISSION_FACTORS: Record<string, EmissionFactor> = {
  'pet plastic': {
    material: 'PET plastic',
    recyclingKgCo2ePerKg: -1.1,
    landfillKgCo2ePerKg: 0.02,
    avoidedVsLandfill: { low: 0.8, central: 1.2, high: 1.5 },
    productionKgCo2ePerKg: { low: 2.2, central: 3.9, high: 3.9 },
    basis: 'EPA WARM v16 PET; range spans v15/v16 and +/-30%.',
  },
  'hdpe plastic': {
    material: 'HDPE plastic',
    recyclingKgCo2ePerKg: -0.84,
    landfillKgCo2ePerKg: 0.02,
    avoidedVsLandfill: { low: 0.6, central: 0.86, high: 1.1 },
    productionKgCo2ePerKg: { low: 1.8, central: 3.1, high: 3.1 },
    basis: 'EPA WARM v16 HDPE; range spans v15/v16 and +/-30%.',
  },
  glass: {
    material: 'glass',
    recyclingKgCo2ePerKg: -0.31,
    landfillKgCo2ePerKg: 0.02,
    avoidedVsLandfill: { low: 0.23, central: 0.33, high: 0.43 },
    productionKgCo2ePerKg: { low: 0.82, central: 1.4, high: 1.4 },
    basis: 'EPA WARM v16 glass, +/-30%. Small per kg: glass is heavy and melts at high temperature either way.',
  },
  aluminum: {
    material: 'aluminum',
    recyclingKgCo2ePerKg: -10,
    landfillKgCo2ePerKg: 0.02,
    avoidedVsLandfill: { low: 7.9, central: 10, high: 13 },
    productionKgCo2ePerKg: { low: 6.7, central: 9.1, high: 13 },
    basis: 'EPA WARM v16 aluminium cans; low end is the aluminium-ingot factor, high end +30%. Largest saving per kg of any packaging material.',
  },
  steel: {
    material: 'steel',
    recyclingKgCo2ePerKg: -2.0,
    landfillKgCo2ePerKg: 0.02,
    avoidedVsLandfill: { low: 1.4, central: 2.0, high: 2.6 },
    productionKgCo2ePerKg: { low: 1.5, central: 2.9, high: 2.9 },
    basis: 'EPA WARM v16 steel cans, +/-30%.',
  },
  paper: {
    material: 'paper',
    recyclingKgCo2ePerKg: -3.9,
    landfillKgCo2ePerKg: 0.08,
    avoidedVsLandfill: { low: 0.6, central: 4.0, high: 5.2 },
    productionKgCo2ePerKg: { low: 1.0, central: 1.3, high: 1.5 },
    basis: 'EPA WARM v16 mixed paper. The central value includes a forest-carbon storage credit; the low end excludes most of it, as other accounting does.',
  },
  cardboard: {
    material: 'cardboard',
    recyclingKgCo2ePerKg: -3.5,
    landfillKgCo2ePerKg: 0.2,
    avoidedVsLandfill: { low: 0.3, central: 3.7, high: 4.8 },
    productionKgCo2ePerKg: { low: 1.1, central: 1.2, high: 1.3 },
    basis: 'EPA WARM v16 corrugated containers. As with paper, the central value includes a forest-carbon storage credit the low end excludes.',
  },
  'mixed plastic': {
    material: 'mixed plastic',
    recyclingKgCo2ePerKg: -1.0,
    landfillKgCo2ePerKg: 0.02,
    avoidedVsLandfill: { low: 0.7, central: 1.0, high: 1.3 },
    productionKgCo2ePerKg: { low: 1.6, central: 3.2, high: 3.4 },
    basis: 'EPA WARM v16 mixed plastics, +/-30%. Only applies if the material is actually accepted for recycling.',
  },
};

const ALIASES: Record<string, string> = {
  pet: 'pet plastic',
  hdpe: 'hdpe plastic',
  aluminium: 'aluminum',
  'aluminium can': 'aluminum',
  'aluminum can': 'aluminum',
  'corrugated cardboard': 'cardboard',
  'mixed paper': 'paper',
};

/** Factor for a detected material name, or null when no published factor is used for it. */
export function emissionFactorFor(material: string): EmissionFactor | null {
  const key = material.trim().toLowerCase();
  if (!key) return null;
  const canonical = ALIASES[key] ?? key;
  if (EMISSION_FACTORS[canonical]) return EMISSION_FACTORS[canonical];
  // "PET plastic bottle" still matches the "pet plastic" entry,
  // same substring rule as the recycling guidance table.
  const substringKey = Object.keys(EMISSION_FACTORS).find((known) => key.includes(known));
  return substringKey === undefined ? null : EMISSION_FACTORS[substringKey];
}

export interface Co2eRange {
  low: number;
  central: number;
  high: number;
}

/** Illustrative +/-30% range around a single estimate (not a confidence interval). */
export function uncertaintyRange(central: number, fraction = 0.3): Co2eRange {
  const value = Math.max(0, central);
  return { low: value * (1 - fraction), central: value, high: value * (1 + fraction) };
}

export interface AvoidedEstimate extends Co2eRange {
  /** Share (0-100) of the item's weight the estimate covers; the rest has no factor. */
  knownSharePercent: number;
  /** Materials excluded for lack of a published factor. */
  unknownMaterials: string[];
}

/**
 * Potential saving from recycling this item instead of
 * landfilling it: sum over materials of
 * weight x share x avoided factor. Shares are the scan's
 * estimated material split (equal weight per material today).
 * Returns null when there is no weight or no material with a
 * factor — no figure is shown rather than a fabricated one.
 */
export function estimateAvoidedCo2e(
  breakdown: { material: string; percentage: number }[],
  weightKg: number | null | undefined,
): AvoidedEstimate | null {
  return estimateWithFactor(breakdown, weightKg, (factor) => factor.avoidedVsLandfill);
}

/** Recycling route, named explicitly: avoided vs landfill (WARM). */
export function estimateRecyclingCo2e(
  breakdown: { material: string; percentage: number }[],
  weightKg: number | null | undefined,
): AvoidedEstimate | null {
  return estimateAvoidedCo2e(breakdown, weightKg);
}

/**
 * Upcycle (DIY reuse) route — a different quantity from
 * recycling, and not a published factor. Reuse does not earn
 * WARM's recycling credit (that credit is virgin production
 * displaced by reprocessing), and this estimate counts
 * AVOIDED PRODUCTION ONLY: keeping the item out of landfill
 * today is diversion/delay (it may still be landfilled when
 * the project ends), so no landfill term is added — the
 * previous version added one, which also double-counted if
 * the item was later landfilled anyway.
 *
 * Avoided production per kg = production factor x
 * displacement x lifespan/quality, where:
 * - displacement (0 to <1, never 1) is the share of an
 *   equivalent new purchase the project actually replaces.
 *   Even the high scenario caps at 0.8: a handmade substitute
 *   rarely replaces a bought item one-for-one (different
 *   function/quality, the purchase may happen anyway, added
 *   project materials are uncounted).
 * - lifespan/quality (0 to 1) is the service the project
 *   gives relative to a new item: a planter that cracks in a
 *   season displaces only part of a bought planter's life.
 *   Capped at 1 — outliving a new item earns no extra credit.
 * Both are stated scenario assumptions, not measurements;
 * no published factor exists for "this DIY project".
 *
 * Scenarios (displacement x lifespan/quality x production):
 *   low     = 0 x 0.25 x production low = 0
 *             (nothing displaced: no avoided production);
 *   central = 0.625 x 0.8 x production central
 *             (effective 0.5 — deliberately the same effective
 *             factor as the previous half-displacement central,
 *             now decomposed, so points pricing barely moves:
 *             only the dropped landfill term changes it, e.g.
 *             a cardboard box goes 12 -> 11 points, a PET
 *             bottle stays 12; past awards are unchanged);
 *   high    = 0.8 x 1.0 x production high
 *             (long-lived project, most of a purchase avoided
 *             — still not full displacement).
 * upcycleSensitivity() exposes the intermediate short-lived
 * scenario too. A scan counts toward ONE route only:
 * recycling potential and upcycle potential for the same
 * item must never be added together (see
 * countVerifiedImpactOnce in lib/analytics.ts).
 */
export const UPCYCLE_DISPLACEMENT = { low: 0, central: 0.625, high: 0.8 } as const;
export const UPCYCLE_LIFESPAN_QUALITY = { low: 0.25, central: 0.8, high: 1 } as const;
/** Displacement share assumed in the central scenario (< 1). */
export const UPCYCLE_DISPLACEMENT_CENTRAL = UPCYCLE_DISPLACEMENT.central;
/** Central displacement x lifespan/quality: the effective factor. */
export const UPCYCLE_EFFECTIVE_CENTRAL =
  UPCYCLE_DISPLACEMENT.central * UPCYCLE_LIFESPAN_QUALITY.central;

/** Plain-English labels for wherever the upcycle figure is shown. */
export const UPCYCLE_ESTIMATE_LABEL =
  'Estimated avoided production only: this assumes the finished project replaces part of an equivalent new item, for part of its life. It does not count keeping the item out of landfill, and it is separate from the recycling figure — one item, one route.';
export const UPCYCLE_SCENARIO_LABELS = {
  low: 'No purchase replaced — no avoided production.',
  shortLived: 'A purchase is partly replaced, but the project lasts only about a quarter as long as a new item.',
  central: 'The project replaces about five-eighths of a purchase and lasts about four-fifths as long as a new item.',
  high: 'Long-lived project replacing most (never all) of an equivalent new purchase.',
} as const;

export interface UpcycleScenario {
  id: 'low' | 'shortLived' | 'central' | 'high';
  label: string;
  displacement: number;
  lifespanQuality: number;
  /** displacement x lifespanQuality, applied to the production factor. */
  effectiveFactor: number;
  estimate: AvoidedEstimate | null;
}

function upcycleRangeFor(
  displacement: number,
  lifespanQuality: number,
  production: 'low' | 'central' | 'high',
): (factor: EmissionFactor) => Co2eRange {
  const effective = displacement * lifespanQuality;
  return (factor) => {
    const value = effective * factor.productionKgCo2ePerKg[production];
    return { low: value, central: value, high: value };
  };
}

export function estimateUpcycleCo2e(
  breakdown: { material: string; percentage: number }[],
  weightKg: number | null | undefined,
): AvoidedEstimate | null {
  const low = estimateWithFactor(
    breakdown, weightKg,
    upcycleRangeFor(UPCYCLE_DISPLACEMENT.low, UPCYCLE_LIFESPAN_QUALITY.low, 'low'),
  );
  const central = estimateWithFactor(
    breakdown, weightKg,
    upcycleRangeFor(UPCYCLE_DISPLACEMENT.central, UPCYCLE_LIFESPAN_QUALITY.central, 'central'),
  );
  const high = estimateWithFactor(
    breakdown, weightKg,
    upcycleRangeFor(UPCYCLE_DISPLACEMENT.high, UPCYCLE_LIFESPAN_QUALITY.high, 'high'),
  );
  if (!low || !central || !high) return null;
  return { ...central, low: low.low, high: high.high };
}

/**
 * Sensitivity of the upcycle estimate to displacement and
 * lifespan/quality, as labelled scenarios (production factor
 * held at central except low/high, which use its low/high).
 * The central scenario is the points basis; the others exist
 * so the range is explainable, not a black box.
 */
export function upcycleSensitivity(
  breakdown: { material: string; percentage: number }[],
  weightKg: number | null | undefined,
): UpcycleScenario[] {
  const scenarios: Omit<UpcycleScenario, 'estimate' | 'effectiveFactor'>[] = [
    { id: 'low', label: UPCYCLE_SCENARIO_LABELS.low, displacement: UPCYCLE_DISPLACEMENT.low, lifespanQuality: UPCYCLE_LIFESPAN_QUALITY.low },
    { id: 'shortLived', label: UPCYCLE_SCENARIO_LABELS.shortLived, displacement: UPCYCLE_DISPLACEMENT.central, lifespanQuality: UPCYCLE_LIFESPAN_QUALITY.low },
    { id: 'central', label: UPCYCLE_SCENARIO_LABELS.central, displacement: UPCYCLE_DISPLACEMENT.central, lifespanQuality: UPCYCLE_LIFESPAN_QUALITY.central },
    { id: 'high', label: UPCYCLE_SCENARIO_LABELS.high, displacement: UPCYCLE_DISPLACEMENT.high, lifespanQuality: UPCYCLE_LIFESPAN_QUALITY.high },
  ];
  return scenarios.map((scenario) => ({
    ...scenario,
    effectiveFactor: scenario.displacement * scenario.lifespanQuality,
    estimate: estimateWithFactor(
      breakdown, weightKg,
      upcycleRangeFor(
        scenario.displacement,
        scenario.lifespanQuality,
        scenario.id === 'low' ? 'low' : scenario.id === 'high' ? 'high' : 'central',
      ),
    ),
  }));
}

/**
 * Production footprint of this item: sum over materials of
 * weight x share x production factor, same basis and same
 * exclusion rule as estimateAvoidedCo2e — a material with no
 * published factor (bioplastic, lined carton, anything
 * unrecognised) contributes nothing and is reported in
 * unknownMaterials with knownSharePercent below 100, never a
 * stand-in factor. Null when no share has a factor.
 */
export function estimateProductionCo2e(
  breakdown: { material: string; percentage: number }[],
  weightKg: number | null | undefined,
): AvoidedEstimate | null {
  return estimateWithFactor(breakdown, weightKg, (factor) => factor.productionKgCo2ePerKg);
}

function estimateWithFactor(
  breakdown: { material: string; percentage: number }[],
  weightKg: number | null | undefined,
  pick: (factor: EmissionFactor) => Co2eRange,
): AvoidedEstimate | null {
  if (weightKg == null || !Number.isFinite(weightKg) || weightKg <= 0) return null;
  if (!breakdown || breakdown.length === 0) return null;
  let low = 0;
  let central = 0;
  let high = 0;
  let knownSharePercent = 0;
  const unknownMaterials: string[] = [];
  for (const item of breakdown) {
    const share = Math.min(100, Math.max(0, item.percentage)) / 100;
    const factor = emissionFactorFor(item.material);
    if (!factor) {
      unknownMaterials.push(item.material);
      continue;
    }
    knownSharePercent += share * 100;
    const range = pick(factor);
    low += weightKg * share * range.low;
    central += weightKg * share * range.central;
    high += weightKg * share * range.high;
  }
  if (knownSharePercent <= 0) return null;
  return { low, central, high, knownSharePercent: Math.round(knownSharePercent), unknownMaterials };
}

// Two significant figures: these estimates do not support more.
function twoSigFigs(value: number): string {
  if (value <= 0) return '0';
  const rounded = Number(value.toPrecision(2));
  return String(rounded);
}

/**
 * "approx. 40–80 g CO₂e" under a kilogram, "approx. 0.8–1.5 kg
 * CO₂e" above it. A range, never a bare point value.
 */
export function formatCo2eRange(range: Co2eRange): string {
  if (range.high < 1) {
    return `approx. ${twoSigFigs(range.low * 1000)}–${twoSigFigs(range.high * 1000)} g CO₂e`;
  }
  return `approx. ${twoSigFigs(range.low)}–${twoSigFigs(range.high)} kg CO₂e`;
}

/**
 * DIY points, factor-based.
 *
 * Points used to be `10 + AI-estimated CO2 x 20`, so the model
 * that invented the idea also set its reward (and a client
 * could inflate the stored number). Now the saving term comes
 * from this table: the scan's detected materials, the assumed
 * (or user-corrected) weight, and the UPCYCLE central scenario
 * (avoided production only, effective factor 0.5 — see
 * estimateUpcycleCo2e), deliberately separate from the Impact
 * tab's recycling potential. The AI idea's own estimate is display
 * only and never an input here.
 *
 * The weight table below is the ONE source for assumed
 * packaging weights: the research agent imports it, so the
 * displayed potential and the points basis cannot drift.
 * A user-corrected weight/proportions stored on the scan
 * (see lib/scan-corrections.ts) overrides the assumed basis
 * where callers pass it in.
 */
/** Assumed packaging weight (kg) by type — the single source. */
export const ASSUMED_WEIGHT_KG_BY_PACKAGING: Record<string, number> = {
  bottle: 0.05,
  box: 0.1,
  bag: 0.02,
  jar: 0.08,
  can: 0.03,
  wrapper: 0.01,
  container: 0.06,
  carton: 0.08,
};

/**
 * Assumed packaging weight (kg) by type, or null when there is
 * no packaging type to assume from. An unlisted type gets the
 * 50 g default; a missing type gets no weight, and therefore
 * no factor saving and base points only.
 */
export function assumedWeightKg(packagingType: string | null | undefined): number | null {
  const key = (packagingType ?? '').trim().toLowerCase();
  if (!key) return null;
  return ASSUMED_WEIGHT_KG_BY_PACKAGING[key] ?? 0.05;
}

/**
 * Equal-weight material split, as the research agent builds it
 * (floor shares, remainder to the first material). A scan
 * whose only material is the generic 'mixed plastic' default
 * means the material was never determined — the research agent
 * drops that breakdown rather than present the default as the
 * item, and so does this: no breakdown, no factor saving.
 */
export function equalShareBreakdown(
  materials: string[] | null | undefined,
): { material: string; percentage: number }[] {
  const cleaned = (materials ?? []).filter(
    (m): m is string => typeof m === 'string' && m.trim() !== '',
  );
  if (cleaned.length === 0) return [];
  if (cleaned.length === 1 && cleaned[0].trim().toLowerCase() === 'mixed plastic') return [];
  const shareBase = Math.floor(100 / cleaned.length);
  const shareRemainder = 100 - shareBase * cleaned.length;
  return cleaned.map((material, index) => ({
    material,
    percentage: shareBase + (index === 0 ? shareRemainder : 0),
  }));
}

/**
 * Factor-based potential saving for a scan, from its stored
 * materials and packaging type. Null when there is no weight
 * to assume or no material with a published factor — callers
 * award base points and show no saving figure, rather than
 * falling back to the AI idea's number.
 */
export interface CorrectedBasis {
  weightKg: number;
  breakdown: { material: string; percentage: number }[];
}

/**
 * Upcycle-basis saving for a scan (the DIY route — see
 * estimateUpcycleCo2e; this is NOT the recycling figure).
 * With a validated user correction, that weight/split is the
 * basis; otherwise the assumed weight + equal split. The
 * name is kept for existing callers (/api/verify, /api/actions).
 */
export function factorSavingForScan(
  materials: string[] | null | undefined,
  packagingType: string | null | undefined,
  corrected?: CorrectedBasis | null,
): AvoidedEstimate | null {
  if (corrected) return estimateUpcycleCo2e(corrected.breakdown, corrected.weightKg);
  return estimateUpcycleCo2e(equalShareBreakdown(materials), assumedWeightKg(packagingType));
}

/** Recycling-basis potential for a scan (display only; never points). */
export function recyclingPotentialForScan(
  materials: string[] | null | undefined,
  packagingType: string | null | undefined,
  corrected?: CorrectedBasis | null,
): AvoidedEstimate | null {
  if (corrected) return estimateRecyclingCo2e(corrected.breakdown, corrected.weightKg);
  return estimateRecyclingCo2e(equalShareBreakdown(materials), assumedWeightKg(packagingType));
}

/** Points every verified DIY project earns, factor saving or not. */
export const DIY_POINTS_BASE = 10;
/** Extra points per kg of factor-based central saving. */
export const DIY_POINTS_PER_KG = 20;
/**
 * Saving counted toward points is capped at 1 kg (30 points
 * total). Realistic factor savings for one package are tens
 * to a few hundred grams; the cap only binds on an unusual
 * material/weight pairing (e.g. aluminium at box weight) and
 * bounds what a wrong packaging type could ever mint.
 */
export const DIY_POINTS_MAX_SAVING_KG = 1;

/**
 * Points for a verified project from its factor-based central
 * saving: `round(10 + min(saving, 1 kg) x 20)`. No factor
 * saving (null, non-finite, or not positive) earns the base
 * 10 only — never a substitute estimate.
 */
export function diyPointsForFactorSaving(savingKg: number | null | undefined): number {
  if (savingKg == null || !Number.isFinite(savingKg) || savingKg <= 0) return DIY_POINTS_BASE;
  const counted = Math.min(savingKg, DIY_POINTS_MAX_SAVING_KG);
  return Math.round(DIY_POINTS_BASE + counted * DIY_POINTS_PER_KG);
}

/** Factor saving and the points it earns, for one scan. */
export function diyPointsForScan(
  materials: string[] | null | undefined,
  packagingType: string | null | undefined,
  corrected?: CorrectedBasis | null,
): { saving: AvoidedEstimate | null; points: number } {
  const saving = factorSavingForScan(materials, packagingType, corrected);
  return { saving, points: diyPointsForFactorSaving(saving?.central) };
}
