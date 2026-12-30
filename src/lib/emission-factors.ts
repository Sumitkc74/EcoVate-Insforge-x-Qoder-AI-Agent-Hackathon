import { derivePrimaryMaterial, materialComposition } from './primary-material';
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
 * estimated material split (shared dominant-share estimate,
 * lib/primary-material.ts; labelled estimated, not measured).
 * Returns null when there is no weight or no material with a
 * factor — no figure is shown rather than a fabricated one.
 */
export function estimateAvoidedCo2e(
  breakdown: { material: string; percentage: number }[],
  weightKg: number | null | undefined,
  weightRangeKg?: Co2eRange | null,
): AvoidedEstimate | null {
  return estimateWithFactor(breakdown, weightKg, (factor) => factor.avoidedVsLandfill, weightRangeKg);
}

/** Recycling route, named explicitly: avoided vs landfill (WARM). */
export function estimateRecyclingCo2e(
  breakdown: { material: string; percentage: number }[],
  weightKg: number | null | undefined,
  weightRangeKg?: Co2eRange | null,
): AvoidedEstimate | null {
  return estimateAvoidedCo2e(breakdown, weightKg, weightRangeKg);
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
 *             a cardboard box goes 12 -> 11 points;
 *             past awards are unchanged);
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
  weightRangeKg?: Co2eRange | null,
): AvoidedEstimate | null {
  const low = estimateWithFactor(
    breakdown, weightKg,
    upcycleRangeFor(UPCYCLE_DISPLACEMENT.low, UPCYCLE_LIFESPAN_QUALITY.low, 'low'), weightRangeKg,
  );
  const central = estimateWithFactor(
    breakdown, weightKg,
    upcycleRangeFor(UPCYCLE_DISPLACEMENT.central, UPCYCLE_LIFESPAN_QUALITY.central, 'central'), weightRangeKg,
  );
  const high = estimateWithFactor(
    breakdown, weightKg,
    upcycleRangeFor(UPCYCLE_DISPLACEMENT.high, UPCYCLE_LIFESPAN_QUALITY.high, 'high'), weightRangeKg,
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
  weightRangeKg?: Co2eRange | null,
): AvoidedEstimate | null {
  return estimateWithFactor(breakdown, weightKg, (factor) => factor.productionKgCo2ePerKg, weightRangeKg);
}

function estimateWithFactor(
  breakdown: { material: string; percentage: number }[],
  weightKg: number | null | undefined,
  pick: (factor: EmissionFactor) => Co2eRange,
  // Optional weight uncertainty (kg low/central/high): the low
  // CO2e end uses the low weight, the high end the high weight,
  // so a wide weight range (e.g. unknown-size box) honestly
  // widens the CO2e range instead of hiding behind +/-30%.
  // Central always uses weightKg (the points basis).
  weightRangeKg?: Co2eRange | null,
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
    const lowWeight = weightRangeKg && Number.isFinite(weightRangeKg.low) && weightRangeKg.low > 0
      ? Math.min(weightRangeKg.low, weightKg) : weightKg;
    const highWeight = weightRangeKg && Number.isFinite(weightRangeKg.high) && weightRangeKg.high > 0
      ? Math.max(weightRangeKg.high, weightKg) : weightKg;
    low += lowWeight * share * range.low;
    central += weightKg * share * range.central;
    high += highWeight * share * range.high;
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
/**
 * Material-aware assumed weight: packaging type x primary
 * material x size band, as a low/central/high range (kg).
 *
 * Basis: docs/weights-online-sourced-check.md (2026-12-27) —
 * published example weights found online, NOT measured here
 * and NOT validated (the n>=30 weighed-items gate in
 * docs/eval/weights-validation-protocol.md is still unmet, so
 * every figure stays "assumed" in UI strings). Material
 * dominates type: a PET bottle is ~14.5 g, a glass one
 * 250-320 g; the old single per-type table (50 g for every
 * bottle) was off by 2x+ for most materials, inflating
 * plastic CO2e/points and understating glass/steel/paper.
 *
 * Rules, kept honest:
 * - Where the doc gives a published range, low/high are that
 *   range and central is its middle (or the published point).
 * - Where it gives one published example, central is that
 *   example and low/high are an illustrative uncertainty
 *   around it (labelled as such in `basis`), not a published
 *   min/max.
 * - Size bands with a published example (small mailer vs
 *   12-inch shipping box; 4 oz vs 8 oz jar) use those figures.
 *   Other small/large bands scale the standard figure by a
 *   disclosed assumption (small x0.6, large x1.8) — an
 *   assumption, not a published weight, and `basis` says so.
 * - Unknown size keeps the standard central (points never
 *   mint from an unknown) but widens low/high to span the
 *   published size examples where they exist.
 * - A type x material with no published example falls back to
 *   the old per-type assumed central with a wide range
 *   (x0.4-x2.5), basis 'assumed_type' — never dressed up as
 *   published.
 * - A user-corrected weight (lib/scan-corrections.ts) still
 *   overrides all of this; past point awards are never
 *   recomputed when centrals move.
 */
export type PackagingSizeBand = 'small' | 'standard' | 'large' | 'unknown';
export const PACKAGING_SIZE_BANDS: readonly PackagingSizeBand[] = [
  'small', 'standard', 'large', 'unknown',
];
export function parsePackagingSizeBand(value: unknown): PackagingSizeBand {
  return value === 'small' || value === 'standard' || value === 'large'
    ? value : 'unknown';
}

export interface WeightEstimate {
  /** kg, low <= central <= high. Central is the points/CO2e basis. */
  lowKg: number;
  centralKg: number;
  highKg: number;
  packagingType: string;
  /** Primary material the estimate keyed on, or null. */
  material: string | null;
  sizeBand: PackagingSizeBand;
  /** 'published_range' = doc example; 'assumed_type' = fallback. */
  source: 'published_range' | 'assumed_type';
  /** Plain-English basis for the UI; says assumed/not measured. */
  basis: string;
}

/** Old per-type assumed centrals (kg): fallback + unknown material. */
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

type MaterialFamily =
  | 'pet' | 'hdpe' | 'ldpe' | 'plastic' | 'glass' | 'aluminum'
  | 'steel' | 'metal' | 'paper' | 'cardboard' | 'lined_carton' | 'other';

function materialFamily(material: string | null | undefined): MaterialFamily {
  const key = (material ?? '').trim().toLowerCase();
  if (!key || key === 'unknown' || key === 'trash') return 'other';
  if (/tetra|lined carton|aseptic/.test(key)) return 'lined_carton';
  if (/aluminium|aluminum/.test(key)) return 'aluminum';
  if (/steel|tinplate/.test(key)) return 'steel';
  if (/glass/.test(key)) return 'glass';
  if (/cardboard|corrugated|boxboard|cartonboard/.test(key)) return 'cardboard';
  if (/paper/.test(key)) return 'paper';
  if (/\bpet\b|pet plastic/.test(key)) return 'pet';
  if (/hdpe/.test(key)) return 'hdpe';
  if (/ldpe/.test(key)) return 'ldpe';
  if (/metal/.test(key)) return 'metal';
  if (/plastic|polypropylene|\bpp\b|bioplastic|film|wrapper/.test(key)) return 'plastic';
  return 'other';
}

interface PublishedWeight {
  lowG: number; centralG: number; highG: number; example: string;
  /** Published size examples, when the doc gives them. */
  small?: PublishedWeight; large?: PublishedWeight;
  /** Unknown-size span (published examples), central unchanged. */
  unknownLowG?: number; unknownHighG?: number;
}

// Grams, from docs/weights-online-sourced-check.md only.
// Key: `${type}:${family}`; family groups share an entry where
// the doc's example covers them (plastic bottle ~ PET example).
const PUBLISHED_WEIGHTS: Record<string, PublishedWeight> = {
  'bottle:pet': { lowG: 10, centralG: 14.5, highG: 22, example: 'a published 500 ml PET bottle with cap (about 14.5 g)' },
  'bottle:plastic': { lowG: 10, centralG: 14.5, highG: 30, example: 'a published 500 ml PET bottle with cap (about 14.5 g); other plastics vary more' },
  'bottle:glass': { lowG: 250, centralG: 285, highG: 320, example: 'a published 500 ml glass bottle (250–320 g)' },
  'box:cardboard': {
    lowG: 64, centralG: 100, highG: 490, example: 'published cardboard boxes, from a small mailer (64–109 g) to a 12-inch shipping box (400–490 g)',
    small: { lowG: 64, centralG: 86, highG: 109, example: 'a published small mailer box (64–109 g)' },
    large: { lowG: 400, centralG: 445, highG: 490, example: 'a published 12-inch shipping box (400–490 g)' },
  },
  'box:paper': {
    lowG: 64, centralG: 100, highG: 490, example: 'published cardboard boxes, from a small mailer (64–109 g) to a 12-inch shipping box (400–490 g)',
    small: { lowG: 64, centralG: 86, highG: 109, example: 'a published small mailer box (64–109 g)' },
    large: { lowG: 400, centralG: 445, highG: 490, example: 'a published 12-inch shipping box (400–490 g)' },
  },
  'bag:hdpe': { lowG: 6, centralG: 8.12, highG: 12, example: 'a published thin HDPE carrier bag (about 8 g)' },
  'bag:ldpe': { lowG: 25, centralG: 34.94, highG: 45, example: 'a published heavy LDPE bag for life (about 35 g)' },
  'bag:plastic': { lowG: 6, centralG: 8.12, highG: 35, example: 'published plastic carrier bags, from a thin HDPE bag (about 8 g) to a heavy bag for life (about 35 g)' },
  'bag:paper': { lowG: 40, centralG: 55.2, highG: 75, example: 'a published paper carrier bag (about 55 g)' },
  'jar:glass': {
    lowG: 180, centralG: 205, highG: 230, example: 'a published 8 oz glass mason jar (180–230 g)',
    small: { lowG: 100, centralG: 115, highG: 130, example: 'a published 4 oz glass mason jar (100–130 g)' },
    unknownLowG: 100, unknownHighG: 230,
  },
  'can:aluminum': { lowG: 11, centralG: 13, highG: 16, example: 'a published average aluminium drink can (about 13 g)' },
  'can:steel': { lowG: 48, centralG: 50, highG: 52, example: 'a published 400 g steel food can, empty (48–52 g)' },
  'can:metal': { lowG: 13, centralG: 30, highG: 50, example: 'published cans, from an aluminium drink can (about 13 g) to a steel food can (48–52 g)' },
  'wrapper:plastic': { lowG: 8, centralG: 12.5, highG: 18, example: 'a published metallised chip bag (about 12.5 g)' },
  'container:plastic': { lowG: 8, centralG: 10, highG: 14, example: 'published plastic food tubs (about 9–11 g)' },
  'carton:lined_carton': { lowG: 26, centralG: 35, highG: 40, example: 'a published 1 litre beverage carton (26–40 g)' },
  'carton:cardboard': { lowG: 26, centralG: 35, highG: 40, example: 'a published 1 litre beverage carton (26–40 g)' },
  'carton:paper': { lowG: 26, centralG: 35, highG: 40, example: 'a published 1 litre beverage carton (26–40 g)' },
};

// Disclosed size-scaling assumption where no published size
// example exists (see header). Not a measured factor.
const SIZE_SCALE: Record<'small' | 'large', number> = { small: 0.6, large: 1.8 };

const grams = (g: number) => Math.round(g * 100) / 100000; // g -> kg, 0.01 g

/**
 * Assumed weight range for a scan from its packaging type,
 * primary (first/dominant) material and size band. Null when
 * there is no packaging type to assume from. The primary
 * material keys the weight because it is the physical item;
 * the material split still drives the CO2e factors.
 */
export function estimatePackagingWeight(
  packagingType: string | null | undefined,
  materials?: readonly string[] | null,
  sizeBand: PackagingSizeBand = 'unknown',
): WeightEstimate | null {
  const type = (packagingType ?? '').trim().toLowerCase();
  if (!type) return null;
  // Order-independent: array order is not dominance evidence.
  const material = derivePrimaryMaterial(materials, type);
  const family = materialFamily(material);
  const published = PUBLISHED_WEIGHTS[`${type}:${family}`];
  const sizeNote = sizeBand === 'unknown'
    ? ' Size was not given, so the range may be wider.'
    : '';
  if (!published) {
    const centralKg = ASSUMED_WEIGHT_KG_BY_PACKAGING[type] ?? 0.05;
    const scale = sizeBand === 'small' || sizeBand === 'large' ? SIZE_SCALE[sizeBand] : 1;
    return {
      lowKg: grams(centralKg * 1000 * scale * 0.4),
      centralKg: grams(centralKg * 1000 * scale),
      highKg: grams(centralKg * 1000 * scale * 2.5),
      packagingType: type, material, sizeBand, source: 'assumed_type',
      basis: `Assumed weight for a ${type} — no published example for this material, so the range is wide. Not measured; correct the weight below if you know it.${sizeNote}`,
    };
  }
  let entry = published;
  let scaled = false;
  if (sizeBand === 'small' || sizeBand === 'large') {
    if (published[sizeBand]) entry = published[sizeBand]!;
    else scaled = true;
  }
  const scale = scaled ? SIZE_SCALE[sizeBand as 'small' | 'large'] : 1;
  const lowG = sizeBand === 'unknown' && published.unknownLowG != null
    ? published.unknownLowG : entry.lowG * scale;
  const highG = sizeBand === 'unknown' && published.unknownHighG != null
    ? published.unknownHighG : entry.highG * scale;
  return {
    lowKg: grams(lowG),
    centralKg: grams(entry.centralG * scale),
    highKg: grams(highG),
    packagingType: type, material, sizeBand, source: 'published_range',
    basis: `Assumed from ${entry.example}. Published example, not measured on your item — correct the weight below if you know it.${scaled ? ' The size adjustment is an assumption, not a published weight.' : ''}${sizeNote}`,
  };
}

/**
 * Central assumed weight (kg), or null with no packaging type.
 * With materials/size this is the material-aware central;
 * type-only keeps the old per-type table (unknown material).
 * An unlisted type gets the 50 g default.
 */
export function assumedWeightKg(
  packagingType: string | null | undefined,
  materials?: readonly string[] | null,
  sizeBand: PackagingSizeBand = 'unknown',
): number | null {
  if (!materials || materials.length === 0) {
    const key = (packagingType ?? '').trim().toLowerCase();
    if (!key) return null;
    const central = ASSUMED_WEIGHT_KG_BY_PACKAGING[key] ?? 0.05;
    const scale = sizeBand === 'small' || sizeBand === 'large' ? SIZE_SCALE[sizeBand] : 1;
    return grams(central * 1000 * scale);
  }
  return estimatePackagingWeight(packagingType, materials, sizeBand)?.centralKg ?? null;
}

/** "about 15 g (roughly 10–22 g)" / kg above a kilogram. */
export function formatWeightEstimate(w: WeightEstimate): string {
  const fmt = (kg: number) => (kg >= 1
    ? `${Math.round(kg * 100) / 100} kg`
    : `${Math.round(kg * 1000)} g`);
  const range = w.highKg < 1
    ? `${Math.round(w.lowKg * 1000)}–${Math.round(w.highKg * 1000)} g`
    : `${fmt(w.lowKg)}–${fmt(w.highKg)}`;
  return `about ${fmt(w.centralKg)} (roughly ${range})`;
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
 * basis; otherwise the assumed weight + the shared estimated
 * split (materialComposition, the Impact tab's basis too). The
 * name is kept for existing callers (/api/verify, /api/actions).
 */
export function factorSavingForScan(
  materials: string[] | null | undefined,
  packagingType: string | null | undefined,
  corrected?: CorrectedBasis | null,
  sizeBand: PackagingSizeBand = 'unknown',
): AvoidedEstimate | null {
  if (corrected) return estimateUpcycleCo2e(corrected.breakdown, corrected.weightKg);
  const weight = estimatePackagingWeight(packagingType, materials, sizeBand);
  if (!weight) return null;
  return estimateUpcycleCo2e(materialComposition(materials, packagingType).breakdown, weight.centralKg, {
    low: weight.lowKg, central: weight.centralKg, high: weight.highKg,
  });
}

/** Recycling-basis potential for a scan (display only; never points). */
export function recyclingPotentialForScan(
  materials: string[] | null | undefined,
  packagingType: string | null | undefined,
  corrected?: CorrectedBasis | null,
  sizeBand: PackagingSizeBand = 'unknown',
): AvoidedEstimate | null {
  if (corrected) return estimateRecyclingCo2e(corrected.breakdown, corrected.weightKg);
  const weight = estimatePackagingWeight(packagingType, materials, sizeBand);
  if (!weight) return null;
  return estimateRecyclingCo2e(materialComposition(materials, packagingType).breakdown, weight.centralKg, {
    low: weight.lowKg, central: weight.centralKg, high: weight.highKg,
  });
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
  sizeBand: PackagingSizeBand = 'unknown',
): { saving: AvoidedEstimate | null; points: number; weight: WeightEstimate | null } {
  const saving = factorSavingForScan(materials, packagingType, corrected, sizeBand);
  const weight = estimatePackagingWeight(packagingType, materials, sizeBand);
  // Reward integrity: a user-reported weight is unverified, so
  // points price at most the assumed range's high end; the
  // displayed saving still uses the corrected basis. Verified
  // completion earns the base points regardless.
  let pointsSaving = saving?.central;
  if (corrected && weight && corrected.weightKg > weight.highKg) {
    const capped = estimateUpcycleCo2e(corrected.breakdown, weight.highKg);
    pointsSaving = capped?.central;
  }
  return { saving, points: diyPointsForFactorSaving(pointsSaving), weight: corrected ? null : weight };
}

/**
 * The ONE environmental-metrics calculation for a scan.
 *
 * Correction preview (results page), the saved correction
 * (/api/scan-corrections), the Impact figures, and the DIY
 * reward (/api/actions preview, /api/verify award) must all
 * price the same basis the same way, so they all call this.
 * Before this, the preview scaled the old footprint by the
 * weight ratio (ignoring share changes) and preview/saved
 * points skipped the reward cap on an unverified corrected
 * weight (diyPointsForScan), so preview, saved, and awarded
 * figures could all differ for one correction.
 *
 * Basis resolution, in order:
 * - `corrected`: the validated user weight/shares. No assumed
 *   weight range (the corrected weight is the basis); points
 *   still go through diyPointsForScan, so the reward cap on
 *   weight above the assumed range applies identically in
 *   preview, saved, and award.
 * - explicit `breakdown` + `weightKg` (+ optional weight
 *   range): the display basis a page already holds (research
 *   result). Points still price through diyPointsForScan when
 *   materials/packaging are supplied, so they match the award.
 * - otherwise materials + packaging type (+ size): the assumed
 *   weight range and shared estimated split.
 */
export interface EnvironmentalMetricsInput {
  materials?: string[] | null;
  packagingType?: string | null;
  sizeBand?: PackagingSizeBand;
  corrected?: CorrectedBasis | null;
  breakdown?: { material: string; percentage: number }[] | null;
  weightKg?: number | null;
  weightRangeKg?: Co2eRange | null;
}

export interface EnvironmentalMetrics {
  breakdown: { material: string; percentage: number }[];
  weightKg: number | null;
  /** Assumed weight range; null on a corrected basis. */
  weightEstimate: WeightEstimate | null;
  production: AvoidedEstimate | null;
  /** Production central, rounded as stored on the scan row. */
  carbonFootprintKg: number | null;
  recycling: AvoidedEstimate | null;
  upcycle: AvoidedEstimate | null;
  /** Reward points if a DIY completion is verified (capped). */
  pointsIfVerified: number;
}

export function environmentalImpactMetrics(
  input: EnvironmentalMetricsInput,
): EnvironmentalMetrics {
  const sizeBand = input.sizeBand ?? 'unknown';
  const corrected = input.corrected ?? null;
  let breakdown: { material: string; percentage: number }[];
  let weightKg: number | null;
  let weightRangeKg: Co2eRange | null;
  let weightEstimate: WeightEstimate | null = null;
  if (corrected) {
    breakdown = corrected.breakdown;
    weightKg = corrected.weightKg;
    weightRangeKg = null;
  } else if (input.breakdown && input.breakdown.length > 0 && input.weightKg != null) {
    breakdown = input.breakdown;
    weightKg = input.weightKg;
    weightRangeKg = input.weightRangeKg ?? null;
  } else {
    weightEstimate = estimatePackagingWeight(input.packagingType, input.materials, sizeBand);
    breakdown = materialComposition(input.materials, input.packagingType).breakdown;
    weightKg = weightEstimate?.centralKg ?? null;
    weightRangeKg = weightEstimate
      ? { low: weightEstimate.lowKg, central: weightEstimate.centralKg, high: weightEstimate.highKg }
      : null;
  }
  const production = estimateProductionCo2e(breakdown, weightKg, weightRangeKg);
  const recycling = estimateRecyclingCo2e(breakdown, weightKg, weightRangeKg);
  const upcycle = estimateUpcycleCo2e(breakdown, weightKg, weightRangeKg);
  // Points are the reward calculation itself, not a preview
  // approximation of it: same materials/packaging/size and the
  // same corrected basis the award will re-read. Without scan
  // context (no packaging type) diyPointsForScan still prices
  // a corrected basis; an explicit display basis with no
  // context falls back to its own upcycle central.
  const pointsIfVerified = corrected || input.packagingType
    ? diyPointsForScan(input.materials, input.packagingType, corrected, sizeBand).points
    : diyPointsForFactorSaving(upcycle?.central);
  return {
    breakdown,
    weightKg,
    weightEstimate,
    production,
    carbonFootprintKg:
      production === null ? null : Math.round(production.central * 1000) / 1000,
    recycling,
    upcycle,
    pointsIfVerified,
  };
}
