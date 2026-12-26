// King County and Portland recycling rules, hand-curated ONLY
// from the official guides fetched 2026-12-24 (URLs below).
// Every rule is stated in its guide; anything a guide does not
// clearly state gets no rule here. Seattle has its own module
// (seattle-recycling.ts) — Seattle is inside King County but
// runs its own collection, so the results page checks Seattle
// first and shows at most one municipal panel.

export interface MunicipalRules {
  id: 'king-county' | 'portland';
  label: string;
  scopeNote: string;
  generalRules: string[];
  source: { publisher: string; title: string; source_url: string; checked_date: string };
}

export const KING_COUNTY_RULES: MunicipalRules = {
  id: 'king-county',
  label: 'King County rules',
  scopeNote:
    'King County guide only — Seattle runs its own collection, and haulers elsewhere in the county can differ. Check your hauler.',
  generalRules: [
    'Only empty, clean and dry items go in recycling.',
    'Do not bag recyclables.',
    'Flatten cardboard boxes.',
    'Keep plastic caps on bottles; loose lids must be 3 inches or wider.',
    'Remove caps and lids from glass bottles and containers.',
    'Plastic bags and plastic wrap are not curbside recycling — bring them to a retail drop-off such as a grocery store.',
  ],
  source: {
    publisher: 'King County Solid Waste Division (kingcounty.gov)',
    title: 'Recycling & Compost Guide',
    source_url:
      'https://your.kingcounty.gov/dnrp/library/solid-waste/garbage-recycling/Recycling/recycling-compost-guide.pdf',
    checked_date: '2026-12-24',
  },
};

export const PORTLAND_RULES: MunicipalRules = {
  id: 'portland',
  label: 'Portland rules',
  scopeNote:
    'City of Portland residential guide only — apartment, business, and nearby-city rules can differ. Check your hauler.',
  generalRules: [
    'Recycling cart: plastic bottles (caps OK if screwed on), tubs, buckets, and rigid plant pots, 2x2 inches or larger, empty and dry.',
    'Recycling cart: flattened cardboard, paper, mail, magazines, food and beverage cartons (remove caps, empty and dry), and empty pizza delivery boxes.',
    'Recycling cart: metal food and paint cans, empty and dry; aerosol cans only if totally empty.',
    'No plastic bags, electronics, shredded paper, or glass in the recycling cart.',
    'Glass bottles and jars only go in the glass-only bin, empty and dry, with no lids, caps, ceramics, lightbulbs, or broken glass.',
  ],
  source: {
    publisher: 'City of Portland (portland.gov)',
    title: '2026-27 Quick Reference Guide',
    source_url:
      'https://beta.portland.gov/bps/garbage-recycling/documents/portland-residential-recycling-guide-poster-11x17/download',
    checked_date: '2026-12-24',
  },
};

/**
 * Match a typed place to a municipal panel by name only. ZIP
 * codes are deliberately not matched: King County and Portland
 * ZIP ranges overlap other haulers' areas, and guessing would
 * state the wrong city's rules.
 */
export function municipalRulesForPlace(place?: string): MunicipalRules | null {
  const value = (place || '').trim().toLowerCase();
  if (!value) return null;
  // Portland, Oregon only: "Portland, Maine" / "Portland, ME"
  // must not get Oregon's rules. A bare "Portland" still
  // matches, and the panel's scope note says whose guide it is.
  if (/\bportland\b/.test(value) && !/\b(maine|me)\b/.test(value)) return PORTLAND_RULES;
  if (/\bking county\b/.test(value)) return KING_COUNTY_RULES;
  return null;
}
