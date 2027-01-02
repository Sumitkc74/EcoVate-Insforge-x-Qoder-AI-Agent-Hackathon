/** Disposal route taxonomy and shared types (extracted from disposal.ts, Jan 1 2027 review). */
/** Route taxonomy. Compost, general waste and retail drop-off
 *  are separate routes (the retired combined compost/general
 *  value must not reappear; eval/disposal-eval.mjs rejects it). */
export const DISPOSAL_ROUTES = [
  'recycle', 'compost', 'general_waste', 'retail_drop_off',
  'specialist_collection', 'check_local_rules', 'unknown',
] as const;
export type DisposalRecommendation = (typeof DISPOSAL_ROUTES)[number];

export const DISPOSAL_ROUTE_TAXONOMY: Record<DisposalRecommendation, {
  label: string; curbsideRecycling: boolean; description: string;
}> = {
  recycle: { label: 'Recycling (check local list)', curbsideRecycling: true, description: 'Accepted in curbside recycling (Portland glass-only bin counts), as presented or after the listed preparation.' },
  compost: { label: 'Compost', curbsideRecycling: false, description: 'A sourced local guide routes this item to compost/organics collection.' },
  general_waste: { label: 'General waste', curbsideRecycling: false, description: 'Garbage: not recycling, compost, retail drop-off or specialist collection.' },
  retail_drop_off: { label: 'Retail drop-off', curbsideRecycling: false, description: 'Take clean material to a retail/store drop-off (e.g. grocery film collection); not curbside.' },
  specialist_collection: { label: 'Specialist collection', curbsideRecycling: false, description: 'Household hazardous waste, special-item, transfer-station or scheduled collection.' },
  check_local_rules: { label: 'Check local rules', curbsideRecycling: false, description: 'No sourced route decides this item here; the local program list wins. Never a recycling claim.' },
  unknown: { label: 'Unknown', curbsideRecycling: false, description: 'Material unknown, so no route can be given yet.' },
};

export type DisposalJurisdiction = 'seattle' | 'bellevue' | 'portland' | 'king-county';

/** Inherent, location-independent material recyclability. */
export type MaterialRecyclability =
  | 'commonly_recyclable' | 'limited_recyclability' | 'compostable'
  | 'specialist_only' | 'not_recyclable' | 'unknown';

/** Curbside eligibility of this item, as presented, here. */
export type LocalEligibility =
  | 'accepted_curbside' | 'not_accepted_curbside' | 'unconfirmed' | 'unknown';

export type DisposalUncertainty =
  | 'material_unknown' | 'condition_unknown' | 'condition_contradictory'
  | 'description_contradictory' | 'material_item_mismatch'
  | 'ambiguous_item_name' | 'size_unknown' | 'preparation_unknown'
  | 'jurisdiction_unknown' | 'specialist_unconfirmed' | 'form_unknown';

