/**
 * Physical material vs disposal eligibility, kept separate:
 * contaminated cardboard is still cardboard physically, even
 * when it must not go in recycling. `material` answers what it
 * is; `recyclable`/`disposal_recommendation` answer what to do.
 *
 * Item-level, jurisdiction-aware routing. Material + condition
 * alone cannot express official routes (a clean plastic bag,
 * drinking glass and battery are all "clean" but none is
 * curbside recycling), so the route is decided from the item
 * form, its condition, and — when the user has given a place
 * the municipal registry covers — that jurisdiction's sourced
 * rules (seattle-recycling.ts / municipal-recycling.ts, checked
 * against eval/disposal/labels.jsonl). No rule is stated for a
 * jurisdiction whose guide is silent on the item.
 *
 * Fail-safe: `recycle` is emitted only for a clean item whose
 * form is positively identified and sourced as accepted (in
 * that jurisdiction, or — with no jurisdiction known — in every
 * sourced guide that covers the form). Uncertain condition,
 * unknown material, and unsupported item forms fail to
 * `check_local_rules` (or a sourced general/specialist route),
 * never to recycling.
 */
import type { MaterialCondition } from './vision/material-prompt';
import { isSeattlePlace, SEATTLE_RULES_SOURCE } from './seattle-recycling';
import {
  BELLEVUE_RULES, KING_COUNTY_RULES, PORTLAND_RULES, municipalRulesForPlace,
} from './municipal-recycling';

export type DisposalRecommendation =
  | 'recycle' | 'compost_or_general_waste' | 'specialist_collection'
  | 'general_waste' | 'check_local_rules' | 'unknown';

export type DisposalJurisdiction = 'seattle' | 'bellevue' | 'portland' | 'king-county';

export interface DisposalContext {
  /** Item description, e.g. product name or "plastic bag". */
  item?: string | null;
  /** Packaging form, e.g. bottle / jar / can / box / bag / carton. */
  packagingType?: string | null;
  /** Explicit jurisdiction id, when the caller already knows it. */
  jurisdiction?: DisposalJurisdiction | string | null;
  /**
   * Typed city/ZIP, resolved through the municipal registry.
   * The results page passes the browser-only saved place here;
   * it is never sent to EcoVate's servers.
   */
  place?: string | null;
}

export interface DisposalAssessment {
  physical_material: string | null;
  contamination: MaterialCondition | null;
  recyclable: boolean | null;
  disposal_recommendation: DisposalRecommendation;
  local_acceptance: 'varies_by_program' | 'not_applicable';
  disposal_note: string;
}

const VARIES = 'Local programs differ — check your city list before putting it in recycling.';

const JURISDICTION_SOURCE: Record<DisposalJurisdiction, { label: string; publisher: string }> = {
  seattle: { label: 'Seattle', publisher: SEATTLE_RULES_SOURCE.publisher },
  bellevue: { label: 'Bellevue', publisher: BELLEVUE_RULES.source.publisher },
  portland: { label: 'Portland', publisher: PORTLAND_RULES.source.publisher },
  'king-county': { label: 'King County', publisher: KING_COUNTY_RULES.source.publisher },
};

/** Resolve a place to a sourced jurisdiction, or null. Seattle
 *  and Bellevue are checked before King County: both run their
 *  own collection inside the county. */
export function disposalJurisdictionForPlace(place?: string | null): DisposalJurisdiction | null {
  if (!place || !place.trim()) return null;
  if (isSeattlePlace(place)) return 'seattle';
  return municipalRulesForPlace(place)?.id ?? null;
}

function resolveJurisdiction(context: DisposalContext): DisposalJurisdiction | null {
  const explicit = (context.jurisdiction || '').trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (explicit === 'seattle' || explicit === 'bellevue' || explicit === 'portland' || explicit === 'king-county') {
    return explicit;
  }
  return disposalJurisdictionForPlace(context.place);
}

export function assessDisposal(
  material: string | null,
  condition: MaterialCondition | null,
  context: DisposalContext = {},
): DisposalAssessment {
  const physical = material && material !== 'unknown' ? material : null;
  const mat = (physical || '').toLowerCase();
  const item = (context.item || '').trim().toLowerCase();
  const packaging = (context.packagingType || '').trim().toLowerCase();
  const text = `${item} ${packaging}`.trim();
  const jurisdiction = resolveJurisdiction(context);
  const source = jurisdiction ? JURISDICTION_SOURCE[jurisdiction] : null;
  const base = { physical_material: physical, contamination: condition };

  const make = (
    route: DisposalRecommendation,
    recyclable: boolean | null,
    note: string,
  ): DisposalAssessment => ({
    ...base,
    recyclable,
    disposal_recommendation: route,
    local_acceptance: route === 'general_waste' || route === 'unknown'
      ? 'not_applicable' : 'varies_by_program',
    disposal_note: note,
  });
  // Sourced local rule: name the jurisdiction whose guide states it.
  const local = (note: string) => source
    ? `${source.label} guide (${source.publisher}): ${note}`
    : note;
  const check = (recyclable: boolean | null, note: string) =>
    make('check_local_rules', recyclable, `${note} ${VARIES}`);

  const has = (re: RegExp) => re.test(text);
  const matHas = (re: RegExp) => re.test(mat);

  // Bagged recyclables are rejected as presented (King County:
  // "Do not bag recyclables"); unbagging is the fix, so this is
  // check-local, not a route for the contents.
  if (has(/recyclables?\b.*\b(inside|in)\b.*\bbag\b|\bbagged recyclables?\b/)) {
    return check(false, local('Do not bag recyclables — empty them loose into the recycling container.'));
  }

  // Hazardous / specialist items first, in every jurisdiction:
  // batteries, fluorescents, electronics, propane, sharps,
  // appliances and household chemicals/oils are special-item or
  // household-hazardous-waste routes in the sourced guides and
  // must never go in curbside recycling or general waste.
  const specialist =
    matHas(/batter|fluorescent|electronics|chemical|sharps|appliance|motor oil|cooking oil/)
    || has(/\bbatter(y|ies)\b|\bfluorescent\b|\belectronics?\b|\btelevision\b|\btv\b|\bcomputer\b|\bmonitor\b|\bpropane\b|\bsharps?\b|\bneedles?\b|\bsyringes?\b|\bappliances?\b|\blarge furniture\b|\bhousehold hazardous\b|\bhazardous (products?|waste)\b|\bhousehold cleaners?\b|\bcleaners?\/chemicals\b|\bmotor oil\b|\bcooking oil\b/);
  if (specialist) {
    return make('specialist_collection', false,
      'Specialist collection — do not put this in recycling or general waste. '
      + (source
        ? `${source.label} guide (${source.publisher}) routes this to a special-item / household hazardous waste collection; check its instructions for drop-off or beside-bin placement.`
        : 'Use your local household hazardous waste or special-item collection; check your city instructions for drop-off.'));
  }
  // Bellevue: rigid items over 2 ft need scheduled pickup/drop-off.
  if (jurisdiction === 'bellevue' && has(/\b(over|bigger than|more than|larger than) 2 ?(ft|feet)\b|\b5-gallon\b.*\bbucket\b/)) {
    return make('specialist_collection', false,
      local('items bigger than 2 ft need a scheduled pickup or drop-off centre, not the recycling container.'));
  }

  // Aerosol cans: route depends on jurisdiction and on being
  // totally empty; a pressurised can is never curbside recycling.
  if (has(/\baerosol\b/) || matHas(/aerosol/)) {
    const emptied = has(/\b(totally|completely) empty\b|\bemptied\b/);
    if (emptied && jurisdiction === 'portland') {
      return make('recycle', true, local('aerosol cans go in the recycling cart only if totally empty.'));
    }
    if (emptied) {
      return check(null,
        local('an emptied aerosol can may be scrap-metal recycling or garbage depending on the program — it is not confirmed curbside recycling here.'));
    }
    return make('specialist_collection', false,
      'Aerosol cans that are not totally empty are pressurised: use household hazardous waste / specialist collection, never recycling or general waste. Check your city instructions.');
  }

  // Compostable / biodegradable claims: only an approved
  // "Compostable"-labelled item has a sourced compost route
  // (Seattle); "biodegradable" is general waste in Portland.
  // Neither is recycling anywhere.
  if (has(/\bbiodegradable\b/) && !(has(/compostable-certified|certified compostable/) && !has(/\bnot compostable\b/))) {
    if (jurisdiction === 'portland') {
      return make('general_waste', false, local('items labelled "biodegradable" go in the garbage.'));
    }
    return check(false, 'A "biodegradable" label does not make an item recyclable or compostable.');
  }
  const compostableLabelled = has(/\bcompostable\b/) || matHas(/bioplastic|compostable/);
  if (compostableLabelled && !(jurisdiction === 'portland' && has(/\bto-go\b/))) {
    if (jurisdiction === 'seattle' && has(/\bcompostable\b/)) {
      return make('compost_or_general_waste', false,
        local('approved compostable packaging that says "Compostable" goes in compost, not recycling.'));
    }
    return check(false,
      'Compostable/bioplastic packaging is not curbside recycling; compost it only where your program accepts labelled compostable packaging, otherwise general waste.');
  }

  // Shredded paper: compost in Seattle, excluded from the cart
  // in Portland, no sourced route elsewhere.
  if (has(/\bshredded paper\b/)) {
    if (jurisdiction === 'seattle') {
      return make('compost_or_general_waste', false, local('shredded paper goes in compost, not recycling.'));
    }
    return check(false, local('shredded paper must not go in recycling.'));
  }

  // Food-soiled paper/cardboard: compost where the guide says
  // so, never recycling. Portland's empty greasy pizza box (no
  // food left) is the sourced exception. Bellevue's guide only
  // states clean/empty/dry, so no compost route is claimed there.
  const fibrous = matHas(/cardboard|paper/) || has(/\bpizza box\b|\bnapkins?\b|\bpaper towels?\b|\bcoffee filters?\b|\btea bags?\b|\bpaper plates?\b/);
  const soiled = condition === 'contaminated'
    || has(/\bfood-soiled\b|\bgreasy\b|\bdirty\b|\bused\b|\bfood residue\b/);
  if (jurisdiction === 'portland' && has(/\bpizza\b/) && has(/\bempty\b/)
    && !(has(/\bfood left\b/) && !has(/\bno food left\b/)) && !has(/\bfood-soiled\b/)) {
    return make('recycle', true, local('empty pizza delivery boxes go in the recycling cart, grease on the cardboard included.'));
  }
  const shinyOrCoated = matHas(/poly-coated|coated/)
    || (has(/\bshiny\b|\bcoated\b/) && !has(/\bno shiny\b/));
  if (fibrous && soiled && !shinyOrCoated) {
    if (jurisdiction === 'bellevue') {
      return check(false, local('all materials must be clean, empty and dry — food-soiled paper/cardboard must not go in recycling as presented.'));
    }
    return make('compost_or_general_waste', false,
      local('food-soiled paper/cardboard must not go in recycling; it goes in compost where accepted, otherwise general waste.')
      + (source ? '' : ` ${VARIES}`));
  }

  // Plastic film, bags and wrap: garbage in Seattle/Portland,
  // retail drop-off in King County, silent in Bellevue.
  const filmBagWrap = matHas(/plastic film|film/)
    || has(/\bplastic bags?\b|\bfrozen food bags?\b|\bstretchy plastic\b|\bplastic wrap\b/)
    || (packaging === 'bag' && matHas(/plastic|hdpe|ldpe|film|mixed/));
  if (filmBagWrap) {
    if (jurisdiction === 'king-county') {
      return make('specialist_collection', false,
        local('plastic bags and wrap are not curbside recycling — bring clean film to a retail drop-off such as a grocery store.'));
    }
    if (jurisdiction === 'seattle' || jurisdiction === 'portland') {
      return make('general_waste', false, local('plastic bags, wraps and film go in the garbage, not recycling.'));
    }
    return check(null, 'Plastic bags and film are not curbside recycling; some areas have retail drop-off for clean film, otherwise general waste.');
  }
  // Wrappers and padded/bubble mailers: garbage in the sourced
  // Seattle/Portland guides, no sourced route elsewhere.
  if (has(/\bcandy wrappers?\b|\bbubble (envelopes?|mailers?)\b|\bpadded mailers?\b/)
    || (packaging === 'wrapper' && matHas(/plastic|film|mixed|metallis/))) {
    if (jurisdiction === 'seattle' || jurisdiction === 'portland') {
      return make('general_waste', false, local('wrappers and padded/bubble mailers go in the garbage, not recycling.'));
    }
    return check(false, 'Wrappers and padded/bubble mailers are not curbside recycling.');
  }

  // Foam: garbage in Seattle/King County, silent elsewhere.
  if (matHas(/polystyrene|foam|styrofoam/) || has(/\bstyrofoam\b|\bfoam (trays?|containers?|blocks?)\b/)) {
    if (jurisdiction === 'seattle' || jurisdiction === 'king-county') {
      return make('general_waste', false, local('foam/polystyrene goes in the garbage, not recycling.'));
    }
    return check(null, 'Foam/polystyrene is not curbside recycling in the sourced guides.');
  }

  // Non-container glass and ceramics: only bottles/jars recycle.
  if (has(/\bbroken glass\b/)) {
    if (jurisdiction === 'portland') {
      return make('general_waste', false, local('bag broken glass and put it in the garbage; no broken glass in the glass-only bin.'));
    }
    return check(false, 'Broken glass must not go in recycling.');
  }
  if (has(/\bdrinking glass\b|\bdrink glasses\b|\bwindow glass\b|\bceramics?\b|\bbroken dish(es)?\b|\bceramic mugs?\b/)
    || matHas(/ceramic/)) {
    if (jurisdiction === 'seattle' && has(/\bbroken dish(es)?\b/)) {
      return make('general_waste', false, local('broken dishes go in the garbage.'));
    }
    return check(false, local('only glass bottles and jars are accepted — drinking/window glass and ceramics must not go in recycling.'));
  }

  // Loose caps/lids: size and jurisdiction decide. A cap screwed
  // or kept on its bottle is part of the bottle, handled below.
  if (has(/\b(caps?|lids?)\b/) && !has(/\b(cap|lid) (removed|kept|screwed)\b|\bcap on\b|\bto-go\b|\bno (lid|cap)s?\b/)) {
    const bigLid = has(/\b3 inches or (larger|wider|bigger)\b|\b3-inch or (larger|wider|bigger)\b/);
    const smallLid = has(/\bunder 3 inches\b|\bless than 3 inches\b/);
    if (bigLid && (jurisdiction === 'bellevue' || jurisdiction === 'king-county')) {
      return make('recycle', true, local('loose lids 3 inches or wider are accepted in recycling.'));
    }
    if (jurisdiction === 'seattle' && has(/\bcaps?\b/)) {
      return make('general_waste', false, local('loose bottle caps go in the garbage; items must be bigger than 3 inches.'));
    }
    if (smallLid || bigLid) {
      return check(false, local('loose caps/lids of this size are not confirmed curbside recycling here.'));
    }
    return check(null, 'Loose caps and small lids fall through sorting equipment; keep caps on bottles only where your program allows it.');
  }

  // Sourced general-waste item forms (Portland/King County
  // guides); elsewhere they are still never recycling.
  const generalForm = has(
    /\bto-go (containers?|cups?)\b|\bplastic cutlery\b|\bcutlery\b|\bgarden hoses?\b|\bhoses?\b|\bdiapers?\b|\bpet waste\b|\bproduce stickers?\b|\bfrozen food box(es)?\b/,
  );
  if (generalForm) {
    const sourced = (jurisdiction === 'portland'
      && has(/\bto-go\b|\bcutlery\b|\bhoses?\b|\bfrozen food box/))
      || (jurisdiction === 'king-county' && has(/\bdiapers?\b|\bpet waste\b|\bproduce stickers?\b/));
    if (sourced) {
      return make('general_waste', false, local('this item goes in the garbage, not recycling or compost.'));
    }
    return check(false, 'This item form is not curbside recycling in the sourced guides.');
  }

  if (!physical) {
    return make('unknown', null, 'Material unknown, so no disposal route can be given yet.');
  }
  if (mat === 'trash') {
    return make('general_waste', false, 'General waste — not recycling or compost.');
  }

  // Contaminated non-fibrous: Seattle routes dirty food
  // containers to garbage; Bellevue requires clean/empty/dry;
  // elsewhere rinsing may restore recycling, so check-local.
  if (condition === 'contaminated') {
    if (jurisdiction === 'seattle' && has(/\bdirty\b|\bfood\b/)) {
      return make('general_waste', false, local('dirty food containers go in the garbage.'));
    }
    if (jurisdiction === 'bellevue') {
      return check(false, local('all materials must be clean, empty and dry — not recyclable as presented; empty and rinse first.'));
    }
    return check(null, 'Empty and rinse it if you can; contaminated items must not go in recycling as presented.');
  }
  if (condition === 'mixed_materials' || matHas(/mixed plastic|mixed materials/)) {
    return check(false, 'Mixed materials are usually not curbside recyclable as one item; separate what comes apart easily and check each part.');
  }
  // Uncertain condition: never recycle.
  if (condition !== 'clean') {
    return check(null, 'Condition is uncertain, so this cannot be confirmed recyclable. Empty, clean and dry it first.');
  }

  // Clean, positively identified forms only. Each form lists
  // the jurisdictions whose guide accepts it; with no
  // jurisdiction known, only forms accepted in every sourced
  // guide covering them recycle, with the check-local caveat.
  const recycle = (note: string) => make('recycle', true,
    source ? `${local(note)}` : `${note} ${VARIES}`);
  const unsupported = (note: string) => check(null, note);

  // Poly-coated cartons and paper cups: Bellevue/Portland only;
  // Seattle's guide is silent on lined cartons.
  const carton = matHas(/tetra|poly-coated|lined carton/) || packaging === 'carton'
    || has(/\b(coffee cups?|milk cartons?|juice cartons?|soup cartons?|food\/beverage cartons?|beverage cartons?|paper cartons?)\b/);
  if (carton) {
    if (jurisdiction === 'bellevue') {
      return recycle('empty paper cups and poly-coated cartons/boxes are accepted in recycling.');
    }
    if (jurisdiction === 'portland' && has(/\bcartons?\b/) && !has(/\bcups?\b/)) {
      return recycle('food and beverage cartons go in the recycling cart, caps removed, empty and dry.');
    }
    if (jurisdiction === 'portland') {
      return check(false, local('to-go cups are garbage; only food/beverage cartons go in the recycling cart.'));
    }
    return unsupported('Carton/cup acceptance varies and is not confirmed for this place; recycle only if your program lists this exact item.');
  }

  const bottleOrJar = has(/\bbottles?\b|\bjars?\b/) || packaging === 'bottle' || packaging === 'jar';
  if (matHas(/glass/) && bottleOrJar) {
    if (jurisdiction === 'portland') {
      return recycle('glass bottles and jars go in the glass-only bin, empty and dry, with no lids or caps.');
    }
    if (jurisdiction === 'bellevue' || jurisdiction === 'king-county') {
      return recycle('glass bottles and jars are accepted in recycling, rinsed/empty with caps and lids removed.');
    }
    return recycle('Clean glass bottles and jars are commonly recyclable.');
  }

  const plastic = matHas(/plastic|pet|hdpe|ldpe|polypropylene/);
  if (plastic && (has(/\bbottles?\b|\bjugs?\b|\btubs?\b/) || packaging === 'bottle')) {
    const tubOrJugOnly = !has(/\bbottles?\b/) && packaging !== 'bottle';
    if (jurisdiction === 'king-county' && tubOrJugOnly) {
      return unsupported('The King County guide here confirms plastic bottles; tubs/jugs are not confirmed — check your hauler.');
    }
    return recycle(source
      ? 'plastic bottles, jugs and tubs are accepted in recycling, empty, clean and dry.'
      : 'Clean plastic bottles, jugs and tubs are commonly recyclable.');
  }
  if (plastic && has(/\bcups?\b|\bclamshells?\b|\bplant pots?\b|\brigid plastic\b|\bbuckets?\b/)) {
    if (jurisdiction === 'bellevue'
      && has(/\bcups?\b|\bclamshells?\b|\bplant pots?\b|\brigid plastic\b/)) {
      return recycle('plastic cups, tubs, clamshells, plant pots and rigid plastic under 2 ft are accepted, empty and rinsed.');
    }
    if (jurisdiction === 'portland' && has(/\bplant pots?\b|\bbuckets?\b|\btubs?\b/)) {
      return recycle('plastic tubs, buckets and rigid plant pots 2x2 inches or larger go in the recycling cart, empty and dry.');
    }
    return unsupported('This rigid-plastic form is not confirmed curbside recycling for this place.');
  }
  if (plastic && (has(/\bcontainers?\b/) || packaging === 'container')) {
    if (jurisdiction === 'seattle' || jurisdiction === 'bellevue') {
      return recycle('plastic containers are accepted in recycling, empty, clean and dry.');
    }
    return unsupported('A generic plastic container is not confirmed curbside recycling here; tubs, bottles and jugs are the accepted forms in the sourced guides.');
  }

  if (has(/\bscrap metal\b/) || matHas(/scrap metal/)) {
    if (jurisdiction === 'bellevue' || jurisdiction === 'portland') {
      return recycle('clean scrap metal within the size limit is accepted in recycling.');
    }
    return unsupported('Scrap metal usually needs a scrap-metal facility or local program confirmation.');
  }
  if (has(/\bpaint cans?\b/)) {
    if (jurisdiction === 'portland') {
      return recycle('metal paint cans go in the recycling cart, empty and dry.');
    }
    return check(null, 'Paint cans are not confirmed curbside recycling here; check household hazardous waste guidance if any paint remains.');
  }
  const metalCan = (matHas(/alumin|steel|tin|metal/) && (has(/\bcans?\b/) || packaging === 'can'))
    || has(/\b(aluminum|aluminium|steel|tin|metal) (food |beverage )?cans?\b/);
  if (metalCan) {
    if (jurisdiction === 'king-county') {
      return unsupported('Metal cans are not confirmed in the King County guide excerpt used here — check your hauler.');
    }
    return recycle(source
      ? 'metal food and beverage cans are accepted in recycling, empty, clean and dry.'
      : 'Clean metal cans are commonly recyclable.');
  }
  if (matHas(/alumin/) && has(/\bfoil\b|\btrays?\b|\bpie tins?\b|\bfood containers?\b/)) {
    if (jurisdiction === 'seattle' || jurisdiction === 'bellevue') {
      return recycle('clean aluminum foil, trays and food containers are accepted in recycling.');
    }
    return unsupported('Aluminum foil/trays are not confirmed curbside recycling for this place.');
  }

  const cardboardForm = has(/\bcardboard\b|\bcorrugated\b|\bpaperboard\b/)
    || (matHas(/cardboard/) && (packaging === 'box' || has(/\bbox(es)?\b/)));
  if (cardboardForm && matHas(/cardboard|paper/)) {
    return recycle(source
      ? 'flattened clean cardboard is accepted in recycling.'
      : 'Clean flattened cardboard is commonly recyclable.');
  }
  const paperForm = has(/\bnewspapers?\b|\bmagazines?\b|\boffice paper\b|\bcolored paper\b|\bcatalogues?\b|\bcatalogs?\b|\bmail\b|\bphone books?\b|\bnewsprint\b|\bpaperboard\b/);
  if (paperForm && matHas(/paper|cardboard/)) {
    if (jurisdiction === 'king-county') {
      return unsupported('Paper forms are not confirmed in the King County guide excerpt used here — check your hauler.');
    }
    return recycle(source
      ? 'clean dry paper of this form is accepted in recycling.'
      : 'Clean dry newspaper, magazines, mail and office paper are commonly recyclable.');
  }

  // Clean but unsupported/uncertain item form: fail safe.
  return unsupported(
    `Clean ${physical} alone does not confirm curbside acceptance — the item form matters.`);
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
