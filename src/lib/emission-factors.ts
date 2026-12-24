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

/**
 * DIY points, factor-based.
 *
 * Points used to be `10 + AI-estimated CO2 x 20`, so the model
 * that invented the idea also set its reward (and a client
 * could inflate the stored number). Now the saving term comes
 * from this table: the scan's detected materials, the assumed
 * weight for its packaging type, and the avoided-vs-landfill
 * central factor — the same basis as the Impact tab's
 * recycling potential. The AI idea's own estimate is display
 * only and never an input here.
 *
 * The scan row stores materials but no weight or breakdown
 * (those are recomputed deterministically at read time, as
 * /api/diy-ideas already does), so the weight table below
 * mirrors `estimateWeight` in src/lib/agents/research-agent.ts
 * and the breakdown is its equal-weight split. Keep the two
 * weight tables in sync: if they drift, the points basis and
 * the displayed potential drift apart.
 */
const ASSUMED_WEIGHT_KG_BY_PACKAGING: Record<string, number> = {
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
 * research agent's 50 g default, matching the displayed
 * potential; a missing type gets no weight, and therefore no
 * factor saving and base points only.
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
export function factorSavingForScan(
  materials: string[] | null | undefined,
  packagingType: string | null | undefined,
): AvoidedEstimate | null {
  return estimateAvoidedCo2e(equalShareBreakdown(materials), assumedWeightKg(packagingType));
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
): { saving: AvoidedEstimate | null; points: number } {
  const saving = factorSavingForScan(materials, packagingType);
  return { saving, points: diyPointsForFactorSaving(saving?.central) };
}
