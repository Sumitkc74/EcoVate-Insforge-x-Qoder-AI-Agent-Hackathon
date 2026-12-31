// Seattle recycling rules pilot, hand-curated from the City of
// Seattle's official "How to Sort at Home" page. Every rule
// below is stated on that page; anything the page does not
// cover (e.g. lined cartons) gets no Seattle rule here and
// falls back to the generic guidance + Earth911 link.
//
// Seattle only: these rules are for Seattle Public Utilities
// collection. Nearby cities and private haulers differ, so
// the UI labels the panel and tells the user to check theirs.

export const SEATTLE_RULES_SOURCE = {
  source_url:
    'https://seattle.gov/utilities/your-services/collection-and-disposal/how-to-sort-at-home',
  checked_date: '2026-12-23',
  publisher: 'Seattle Public Utilities (seattle.gov)',
};

// Seattle ZIP codes (city of Seattle). A bare "981" prefix is
// not enough — 98168/98188 etc. are Tukwila/SeaTac, whose
// rules are not Seattle's.
const SEATTLE_ZIPS = new Set([
  '98101', '98102', '98103', '98104', '98105', '98106', '98107',
  '98108', '98109', '98112', '98115', '98116', '98117', '98118',
  '98119', '98121', '98122', '98125', '98126', '98133', '98134',
  '98136', '98144', '98145', '98154', '98155', '98164', '98165',
  '98166', '98174', '98175', '98177', '98179', '98184', '98185',
  '98191', '98195', '98198', '98199',
]);

export function isSeattlePlace(place?: string): boolean {
  const value = (place || '').trim().toLowerCase();
  if (!value) return false;
  if (/\bseattle\b/.test(value)) return true;
  const zip = value.match(/\b(\d{5})(?:-\d{4})?\b/)?.[1];
  return zip !== undefined && SEATTLE_ZIPS.has(zip);
}

// General rules from the page, shown for every Seattle result.
export const SEATTLE_GENERAL_RULES: string[] = [
  'Recycling must be empty, clean and dry — rinse food residue out and let it dry.',
  'Items must be bigger than 3 inches; smaller items fall through sorting equipment and go in the garbage.',
  'Loose bottle caps go in the garbage.',
  'Clean, dry plastic bags and wrap go to retail drop-off, not curbside recycling; dirty film and wrappers go in the garbage.',
  'Food scraps and food-soiled paper go in compost, not garbage.',
  'Foam blocks/forms go to scheduled special-item pickup; foam trays/containers go in the garbage.',
  'Food-soiled paper (pizza boxes, napkins, greasy wrappers) goes in compost.',
];

// Per-material Seattle rule, keyed like recycling-guidance.ts.
// Only what the source page states; no entry = no Seattle rule.
const SEATTLE_RULES: Record<string, string> = {
  'pet plastic':
    'Seattle recycling: plastic bottles are accepted. Empty, clean and dry; loose caps go in the garbage.',
  'hdpe plastic':
    'Seattle recycling: plastic jugs and tubs (like milk jugs) are accepted. Empty, clean and dry.',
  'mixed plastic':
    'Seattle recycling takes plastic containers, bottles, jugs and tubs only. Clean, dry plastic bags/wrap go to retail drop-off; dirty film and wrappers go in the garbage.',
  glass:
    'Seattle recycling: glass bottles and jars are accepted. No drink glasses or window glass.',
  aluminum:
    'Seattle recycling: aluminum cans and clean foil trays are accepted.',
  steel: 'Seattle recycling: steel cans are accepted.',
  paper:
    'Seattle recycling: newspaper, magazines, paperboard cereal boxes and office paper. Food-soiled or shredded paper goes in compost instead.',
  cardboard:
    'Seattle recycling: flatten cardboard; labels and tape are okay. Food-soiled cardboard like pizza boxes goes in compost.',
  bioplastic:
    'Seattle compost takes approved compostable packaging only if it says "Compostable" on it. Other bioplastic is not listed for recycling.',
  // No 'tetra pak' entry: the source page does not mention
  // lined cartons, so EcoVate states no Seattle carton rule.
};

const ALIASES: Record<string, string> = {
  aluminium: 'aluminum',
  pet: 'pet plastic',
  hdpe: 'hdpe plastic',
};

export interface SeattleRule {
  material: string;
  rule: string;
}

// Seattle rules for the detected materials, in first-seen
// order. Materials the source page does not cover are omitted
// (the generic guidance still shows for them). A lined carton
// is judged as the assembled item, and the page is silent on
// cartons, so it gets no Seattle entry.
export function getSeattleRules(materials: string[], packagingType?: string): SeattleRule[] {
  const packagingLower = (packagingType || '').trim().toLowerCase();
  if (packagingLower === 'carton' || packagingLower === 'tetra pak') return [];
  const seen = new Set<string>();
  const entries: SeattleRule[] = [];
  for (const material of materials) {
    const key = material.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const canonical = ALIASES[key] ?? key;
    let rule: string | undefined = SEATTLE_RULES[canonical];
    if (rule === undefined) {
      const substringKey = Object.keys(SEATTLE_RULES).find((known) => key.includes(known));
      rule = substringKey === undefined ? undefined : SEATTLE_RULES[substringKey];
    }
    if (rule !== undefined) entries.push({ material, rule });
  }
  return entries;
}
