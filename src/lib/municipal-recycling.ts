// King County, Portland and Bellevue recycling rules,
// hand-curated ONLY from the official guides fetched on the
// checked_dates below (URLs below). Every rule is stated in
// its guide; anything a guide does not clearly state gets no
// rule here. Seattle has its own module (seattle-recycling.ts)
// — Seattle is inside King County but runs its own collection,
// so the results page checks Seattle first and shows at most
// one municipal panel. Bellevue is likewise inside King County
// but contracts its own collection (Republic Services), so it
// is matched before the King County panel below.

export interface MunicipalRules {
  id: 'king-county' | 'portland' | 'bellevue';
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
    'Plastic bags and plastic wrap are not curbside recycling — bring clean, dry film to a retail drop-off such as a grocery store.',
    'Food scraps, peels and food-soiled paper go in compost, not garbage.',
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
    'Food scraps and food-soiled paper towels/napkins go in compost; compostable-labelled packaging goes in garbage.',
  ],
  source: {
    publisher: 'City of Portland (portland.gov)',
    title: '2026-27 Quick Reference Guide',
    source_url:
      'https://beta.portland.gov/bps/garbage-recycling/documents/portland-residential-recycling-guide-poster-11x17/download',
    checked_date: '2026-12-24',
  },
};

// Bellevue rules, curated 2026-12-26 from the City of
// Bellevue's own "Solid Waste For Residents" page (official
// domain bellevuewa.gov). Only categories that page lists for
// curbside recycling containers are stated; anything it is
// silent on (e.g. plastic bags/film) gets no Bellevue rule
// here, even if another city page discusses it.
export const BELLEVUE_RULES: MunicipalRules = {
  id: 'bellevue',
  label: 'Bellevue rules',
  scopeNote:
    'City of Bellevue residential guide only — Bellevue contracts Republic Services for collection, and nearby-city or business rules can differ. Check your hauler.',
  generalRules: [
    'All materials must be clean, empty and dry.',
    'Aluminum: cans, clean foil, trays, pie tins and aluminum food containers.',
    'Cardboard: all corrugated cardboard, 3x3 pieces or smaller. Flatten all boxes.',
    'Glass: all colored or clear glass jars and bottles that are rinsed and have lids removed.',
    'Paper: colored paper, newsprint, magazines, phone books, catalogues and advertising supplements in newspapers.',
    'Paper containers and poly-coated cartons/boxes: empty paper cups used for soda or coffee, and empty paper food cartons used for milk, juice, soy or soup; plastic-coated cartons, beverage cups and boxes.',
    'Plastic containers: cups, tubs, bottles and jugs, and plastic lids 3 inches or larger. Empty and rinse containers.',
    'Tin cans: food and beverage tin cans and tin lids 3 inches or bigger.',
  ],
  source: {
    publisher: 'City of Bellevue (bellevuewa.gov)',
    title: 'Solid Waste For Residents — Recycling, Composting, and Garbage Guide',
    source_url:
      'https://bellevuewa.gov/city-government/departments/utilities/manage-your-utility-services/solid-waste/for-residents',
    checked_date: '2026-12-26',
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
  // Bellevue, Washington only: "Bellevue, Nebraska" / "Bellevue,
  // NE" must not get Washington's rules. A bare "Bellevue" still
  // matches, and the panel's scope note says whose guide it is.
  // Checked before King County: Bellevue is inside the county
  // but contracts its own collection, so "Bellevue, King County"
  // gets Bellevue's rules, not the county guide.
  if (/\bbellevue\b/.test(value) && !/\b(nebraska|ne)\b/.test(value)) return BELLEVUE_RULES;
  if (/\bking county\b/.test(value)) return KING_COUNTY_RULES;
  return null;
}
