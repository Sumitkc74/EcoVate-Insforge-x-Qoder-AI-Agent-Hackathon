// Recycling guidance for the results page's Recycle tab: what to do
// with the packaging instead of building a DIY project.
//
// A static table, deliberately — same pattern as the research agent's
// material table. No AI call and no cap burned: the guidance is fixed
// per material, and the only thing that varies is which materials the
// scan detected — except a lined carton, which is judged as the
// assembled item (see getRecyclingGuidance), not its layers.
// Keys match the research agent's material names; lookup is
// case-insensitive and also accepts a bare "PET" / "HDPE".
// Anything unknown gets the generic line, never a made-up rule.
//
// The wording stays general on purpose: curbside lists differ by
// city, so each entry says what most programs do and the panel
// leads with the local-rules note above the steps.

// Plain explanation of the recyclability score, shown wherever
// the score is. The score itself is computed by the research
// agent: a share-weighted average of per-material ratings for
// the materials it knows (unknown materials contribute no
// evidence, and no score is shown when none matched). A lined
// carton is the exception — scored as the assembled item.
export function recyclabilityExplanation(packagingType?: string): string {
  const packagingLower = (packagingType || '').trim().toLowerCase();
  if (packagingLower === 'carton' || packagingLower === 'tetra pak') {
    return 'Cartons are scored as a whole item, not by their separate layers, because many programs do not take them curbside. It is a guide only — your local program decides what it accepts.';
  }
  return 'This score averages how recyclable each detected material usually is, weighted by its share of the packaging. It is a guide only — your local program decides what it accepts.';
}

export const RECYCLING_LOCAL_RULES_NOTE =
  'If your local program accepts this packaging, follow the guidance below. Recycling rules are local — what your curbside program takes depends on your city.';

// Where to check: Earth911's search takes a material and a ZIP code
// and lists nearby drop-off sites and curbside programs. Verified
// live 30 November 2026 — the page loads as "Recycling Center
// Search" with a material + ZIP search. NOTE: the search subdomain
// was unreachable the same evening (502 for the user, connection
// timeout from this VM while earth911.com itself answered 200), so
// the panel also carries the city-search fallback below.
export const RECYCLING_SEARCH_URL = 'https://search.earth911.com';

// Fallback for when Earth911 is down: a web search for the user's
// own city or ZIP code plus "recycling guide", which is how a city's
// or hauler's official guide is found. Blank input returns '' — the
// panel disables the Search button until something is typed.
export function cityRecyclingSearchUrl(city: string): string {
  const place = city.trim();
  if (!place) return '';
  return `https://www.google.com/search?q=${encodeURIComponent(`${place} recycling guide`)}`;
}

const RECYCLING_GUIDANCE: Record<string, string> = {
  'pet plastic':
    'Rinse it out and put it in your recycling bin. Most curbside programs take PET bottles — check whether yours wants the cap on or off.',
  'hdpe plastic':
    'Rinse it out and recycle it curbside. Most programs take HDPE jugs and bottles.',
  glass:
    'Rinse it out and recycle it. Some programs take glass curbside and others only at drop-off — check yours.',
  aluminum:
    'Rinse it out and recycle it. Aluminum cans are taken by nearly every curbside program.',
  steel:
    'Rinse it out and recycle it. Most curbside programs take steel cans.',
  paper:
    'Keep it clean and dry and recycle it. Wet or greasy paper goes in the trash, not the bin.',
  cardboard:
    'Flatten it and recycle it. Keep it dry — wet cardboard can\u2019t be recycled.',
  'mixed plastic':
    'Most curbside programs don\u2019t take mixed plastics. Check your local program or a drop-off point.',
  bioplastic:
    'Bioplastics usually can\u2019t go in curbside recycling — most programs treat them as trash. Compostable ones need an industrial composter, not a home bin.',
  'tetra pak':
    'Many programs don\u2019t take cartons curbside. Check whether yours does, or find a carton drop-off.',
};

const GENERIC_GUIDANCE =
  'We don\u2019t have specific guidance for this material. Check your local program\u2019s list before putting it in the bin.';

const ALIASES: Record<string, string> = {
  pet: 'pet plastic',
  hdpe: 'hdpe plastic',
};

export interface RecyclingGuidance {
  material: string;
  guidance: string;
  known: boolean;
}

function normalizeMaterial(value: string): string {
  return value.trim().toLowerCase();
}

// One entry per distinct detected material, in first-seen order.
// Unknown materials get the generic line with known: false.
// A lined carton is the exception: its layers (paper, plastic,
// aluminium) are each recyclable on their own, but whether the
// local program takes the assembled carton is a different
// question — so a carton shows the single carton entry instead
// of one line per layer.
export function getRecyclingGuidance(materials: string[], packagingType?: string): RecyclingGuidance[] {
  const packagingLower = (packagingType || '').trim().toLowerCase();
  if (packagingLower === 'carton' || packagingLower === 'tetra pak') {
    return [{ material: 'Carton', guidance: RECYCLING_GUIDANCE['tetra pak'], known: true }];
  }
  const seen = new Set<string>();
  const entries: RecyclingGuidance[] = [];
  for (const material of materials) {
    const key = normalizeMaterial(material);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const canonical = ALIASES[key] ?? key;
    let guidance = RECYCLING_GUIDANCE[canonical];
    if (guidance === undefined) {
      // "PET plastic bottle" still matches the "pet plastic" entry.
      const substringKey = Object.keys(RECYCLING_GUIDANCE).find((known) => key.includes(known));
      guidance = substringKey === undefined ? GENERIC_GUIDANCE : RECYCLING_GUIDANCE[substringKey];
    }
    entries.push({ material, guidance, known: guidance !== GENERIC_GUIDANCE });
  }
  return entries;
}

// Contamination and mixed-material guidance for the Recycle tab.
// General wording only (no city rule is stated): what makes an
// otherwise recyclable item a problem, and what to do when parts
// cannot be separated. Local programs still decide.
export const CONTAMINATION_GUIDANCE: string[] = [
  'Empty it first: leftover food and liquid can spoil a whole load of paper and cardboard. A quick rinse and letting it dry is enough for most containers — it does not need to be spotless.',
  'Greasy or food-soiled paper and cardboard usually cannot be recycled. If your program takes food scraps, soiled paper often belongs there instead; otherwise it is garbage.',
  'Never bag recyclables unless your program says to: bags jam sorting equipment and bagged loads are often thrown away unopened.',
  'Small loose parts (caps, lids, straws, cutlery) fall through sorting screens. Leave caps on bottles if your program allows it, and keep other small pieces out.',
  'If packaging held chemicals, fuel, or medicine, do not recycle or reuse it — follow your local household hazardous waste guidance.',
];

export const MIXED_MATERIAL_GUIDANCE: string[] = [
  'Separate what comes apart easily — for example a plastic cap, a paper sleeve, or a metal lid — and recycle each part by its own material where your program accepts it.',
  'If layers are bonded together (lined cartons, foil-lined wrappers, plastic-coated paper), the item is judged as a whole: recycle it only if your program lists that exact item.',
  'Labels usually do not need to come off bottles, jars, and cans unless your program says otherwise.',
  'When you cannot tell what it is made of, check your local program list instead of guessing — a wrong item in the bin does more harm than the same item in the garbage.',
];

/** Both lists, with the mixed-material list only when relevant. */
export function contaminationGuidance(materialCount: number): string[] {
  return materialCount > 1
    ? [...CONTAMINATION_GUIDANCE, ...MIXED_MATERIAL_GUIDANCE]
    : CONTAMINATION_GUIDANCE;
}
