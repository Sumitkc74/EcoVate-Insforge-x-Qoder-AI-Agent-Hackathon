/**
 * Physical material vs disposal eligibility, kept separate:
 * contaminated cardboard is still cardboard physically, even
 * when it must not go in recycling. `material` answers what it
 * is; `recyclable`/`disposal_recommendation` answer what to do.
 * Clean does not mean locally accepted: acceptance varies, so
 * every assessment carries that caveat explicitly.
 */
import type { MaterialCondition } from './vision/material-prompt';

export type DisposalRecommendation =
  | 'recycle' | 'compost_or_general_waste' | 'specialist_collection'
  | 'general_waste' | 'check_local_rules' | 'unknown';

export interface DisposalAssessment {
  physical_material: string | null;
  contamination: MaterialCondition | null;
  recyclable: boolean | null;
  disposal_recommendation: DisposalRecommendation;
  local_acceptance: 'varies_by_program' | 'not_applicable';
  disposal_note: string;
}

const VARIES = 'Local programs differ — check your city list before putting it in recycling.';

export function assessDisposal(
  material: string | null,
  condition: MaterialCondition | null,
): DisposalAssessment {
  const physical = material && material !== 'unknown' ? material : null;
  const base = { physical_material: physical, contamination: condition };
  if (!physical) return { ...base, recyclable: null, disposal_recommendation: 'unknown', local_acceptance: 'not_applicable', disposal_note: 'Material unknown, so no disposal route can be given yet.' };
  if (physical === 'trash') return { ...base, recyclable: false, disposal_recommendation: 'general_waste', local_acceptance: 'not_applicable', disposal_note: 'General waste — not recycling or compost.' };
  const fibrous = /cardboard|paper/i.test(physical);
  if (condition === 'contaminated' && fibrous) return { ...base, recyclable: false, disposal_recommendation: 'compost_or_general_waste', local_acceptance: 'varies_by_program', disposal_note: `Food-soiled paper/cardboard must not go in recycling. Some cities compost it; otherwise general waste. ${VARIES}` };
  if (condition === 'mixed_materials') return { ...base, recyclable: false, disposal_recommendation: 'check_local_rules', local_acceptance: 'varies_by_program', disposal_note: `Mixed materials are usually not curbside recyclable; some areas have specialist collection. ${VARIES}` };
  if (/mixed plastic/i.test(physical)) return { ...base, recyclable: null, disposal_recommendation: 'check_local_rules', local_acceptance: 'varies_by_program', disposal_note: `Mixed plastic acceptance varies widely. ${VARIES}` };
  if (condition === 'contaminated' || condition === 'unknown' || condition === null) return { ...base, recyclable: null, disposal_recommendation: 'check_local_rules', local_acceptance: 'varies_by_program', disposal_note: `Rinse/empty if you can, then ${VARIES.charAt(0).toLowerCase()}${VARIES.slice(1)}` };
  return { ...base, recyclable: true, disposal_recommendation: 'recycle', local_acceptance: 'varies_by_program', disposal_note: `Clean ${physical} is commonly recyclable, but not everywhere. ${VARIES}` };
}

/** Recycling CO2 potential only counts when recycling is plausible. */
export function recyclingPotentialEligible(a: DisposalAssessment | null | undefined): boolean {
  return !a || a.recyclable !== false;
}
export function disposalLabel(r: DisposalRecommendation): string {
  return { recycle: 'Recycling (check local list)', compost_or_general_waste: 'Compost where accepted, otherwise general waste', specialist_collection: 'Specialist collection', general_waste: 'General waste', check_local_rules: 'Check local rules', unknown: 'Unknown' }[r];
}
export function parseMaterialConditionValue(v: unknown): MaterialCondition | null {
  return v === 'clean' || v === 'contaminated' || v === 'mixed_materials' || v === 'unknown' ? v : null;
}

export function diyConditionNote(c: MaterialCondition | null | undefined): string {
  if (c==='contaminated') return ' Condition: contaminated — first step must wash/rinse and fully dry it, or choose a use where residue does not matter; never food-contact use.';
  if (c==='mixed_materials') return ' Condition: mixed materials — do not assume layers separate; avoid cutting/sewing through unknown layers.';
  return '';
}
