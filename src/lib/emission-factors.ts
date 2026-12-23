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
 * a factor. The production footprint on the Impact tab still
 * comes from the research agent's table; only its displayed
 * uncertainty range (+/-30%) comes from here.
 */

export interface EmissionFactor {
  /** Canonical material name, matching the research agent / recycling guidance keys. */
  material: string;
  /** Net kg CO2e per kg recycled (negative = avoided emissions). Approximate. */
  recyclingKgCo2ePerKg: number;
  /** Net kg CO2e per kg landfilled. Approximate. */
  landfillKgCo2ePerKg: number;
  /** Avoided kg CO2e per kg when recycled instead of landfilled: low / central / high. */
  avoidedVsLandfill: { low: number; central: number; high: number };
  /** One-line basis, shown in docs; not rendered per item. */
  basis: string;
}

// WARM v16 net factors (MTCO2E/short ton, recycling / landfill),
// converted x1.102 and rounded: aluminium cans -9.13/+0.02,
// steel cans -1.83/+0.02, glass -0.28/+0.02, PET -1.04/+0.02
// (v15: -1.15), HDPE -0.76/+0.02 (v15: -0.89), mixed plastics
// -0.93/+0.02, mixed paper -3.55/+0.07, corrugated containers
// -3.14/+0.18.
export const EMISSION_FACTORS: Record<string, EmissionFactor> = {
  'pet plastic': {
    material: 'PET plastic',
    recyclingKgCo2ePerKg: -1.1,
    landfillKgCo2ePerKg: 0.02,
    avoidedVsLandfill: { low: 0.8, central: 1.2, high: 1.5 },
    basis: 'EPA WARM v16 PET; range spans v15/v16 and +/-30%.',
  },
  'hdpe plastic': {
    material: 'HDPE plastic',
    recyclingKgCo2ePerKg: -0.84,
    landfillKgCo2ePerKg: 0.02,
    avoidedVsLandfill: { low: 0.6, central: 0.86, high: 1.1 },
    basis: 'EPA WARM v16 HDPE; range spans v15/v16 and +/-30%.',
  },
  glass: {
    material: 'glass',
    recyclingKgCo2ePerKg: -0.31,
    landfillKgCo2ePerKg: 0.02,
    avoidedVsLandfill: { low: 0.23, central: 0.33, high: 0.43 },
    basis: 'EPA WARM v16 glass, +/-30%. Small per kg: glass is heavy and melts at high temperature either way.',
  },
  aluminum: {
    material: 'aluminum',
    recyclingKgCo2ePerKg: -10,
    landfillKgCo2ePerKg: 0.02,
    avoidedVsLandfill: { low: 7.9, central: 10, high: 13 },
    basis: 'EPA WARM v16 aluminium cans; low end is the aluminium-ingot factor, high end +30%. Largest saving per kg of any packaging material.',
  },
  steel: {
    material: 'steel',
    recyclingKgCo2ePerKg: -2.0,
    landfillKgCo2ePerKg: 0.02,
    avoidedVsLandfill: { low: 1.4, central: 2.0, high: 2.6 },
    basis: 'EPA WARM v16 steel cans, +/-30%.',
  },
  paper: {
    material: 'paper',
    recyclingKgCo2ePerKg: -3.9,
    landfillKgCo2ePerKg: 0.08,
    avoidedVsLandfill: { low: 0.6, central: 4.0, high: 5.2 },
    basis: 'EPA WARM v16 mixed paper. The central value includes a forest-carbon storage credit; the low end excludes most of it, as other accounting does.',
  },
  cardboard: {
    material: 'cardboard',
    recyclingKgCo2ePerKg: -3.5,
    landfillKgCo2ePerKg: 0.2,
    avoidedVsLandfill: { low: 0.3, central: 3.7, high: 4.8 },
    basis: 'EPA WARM v16 corrugated containers. As with paper, the central value includes a forest-carbon storage credit the low end excludes.',
  },
  'mixed plastic': {
    material: 'mixed plastic',
    recyclingKgCo2ePerKg: -1.0,
    landfillKgCo2ePerKg: 0.02,
    avoidedVsLandfill: { low: 0.7, central: 1.0, high: 1.3 },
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
    low += weightKg * share * factor.avoidedVsLandfill.low;
    central += weightKg * share * factor.avoidedVsLandfill.central;
    high += weightKg * share * factor.avoidedVsLandfill.high;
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
