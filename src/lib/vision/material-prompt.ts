/**
 * Shared material-identification prompt guidance.
 *
 * REVERTED 2026-12-28: the physical-observation-v1 prompt
 * regressed on paired-96 (exact 0.844 vs 0.927 prior,
 * McNemar p=0.039), so the prior disposal-guidance prompt
 * wording/schema below is restored verbatim. The review-18
 * observation types/parser/engine separation are kept: a
 * legacy "trash" answer parses as primary_material "trash"
 * (positive residual read, not an abstention) and the
 * disposal engine routes it.
 *
 * Physical material and disposal are separate judgements, made
 * by separate owners:
 *
 * - The vision model reports only what is physically in the
 *   photo: primary/secondary materials, the item, its
 *   construction (single material / separable parts /
 *   inseparable composite), its condition, and whether parts
 *   can be separated. It never outputs "trash", "recyclable",
 *   or a disposal route — those are not visible properties,
 *   and asking for them made the model rename materials to
 *   match a disposal guess (a laminated pouch became "trash"
 *   instead of paper+plastic film, inseparable; soiled paper
 *   became "trash" instead of paper, contaminated).
 * - The disposal engine (src/lib/disposal.ts) owns the route:
 *   it takes the physical observation plus item/jurisdiction
 *   and decides recycle / general waste / specialist / etc.
 * - Benchmarks whose gold labels are disposal-flavoured
 *   (TrashNet's "trash" class) map the physical observation to
 *   a benchmark material through benchmarkMaterialForObservation
 *   below — one explicit, tested mapping, instead of the model
 *   being instructed to call laminated items trash in the
 *   prompt while also being told material comes first.
 */
import { UNTRUSTED_TEXT_RULE } from '../prompt-guard';

/**
 * Version of the shipped material prompt (prior disposal-
 * guidance prompt restored 2026-12-28 after physical-
 * observation-v1 regressed paired-96 0.844 vs 0.927, p=0.039). Recorded in
 * benchmark responses and required to match in release-cert
 * threshold checks (eval/check-thresholds.mjs), so a metrics
 * artifact cannot certify a prompt that is no longer shipped.
 * Bump on any wording/schema change to the prompts below.
 */
export const MATERIAL_PROMPT_VERSION = 'disposal-guidance-v2-item-form';

export type MaterialCondition =
  | 'clean'
  | 'contaminated'
  | 'mixed_materials'
  | 'unknown';

export const MATERIAL_CONDITIONS: readonly MaterialCondition[] = [
  'clean',
  'contaminated',
  'mixed_materials',
  'unknown',
];

/** Validate a model-returned condition; anything else is null. */
export function parseMaterialCondition(value: unknown): MaterialCondition | null {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return (MATERIAL_CONDITIONS as readonly string[]).includes(key)
    ? (key as MaterialCondition)
    : null;
}

/** How the item is put together, physically. */
export type Construction =
  | 'single_material'
  | 'separable_parts'
  | 'inseparable_composite'
  | 'unknown';

export const CONSTRUCTIONS: readonly Construction[] = [
  'single_material',
  'separable_parts',
  'inseparable_composite',
  'unknown',
];

/** Whether the parts can be pulled apart by hand. */
export type Separability = 'separable' | 'inseparable' | 'unknown';

export const SEPARABILITIES: readonly Separability[] = [
  'separable',
  'inseparable',
  'unknown',
];

function parseEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
): T | null {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return (allowed as readonly string[]).includes(key) ? (key as T) : null;
}

export const parseConstruction = (value: unknown): Construction | null =>
  parseEnum(value, CONSTRUCTIONS);
export const parseSeparability = (value: unknown): Separability | null =>
  parseEnum(value, SEPARABILITIES);

/**
 * Physical materials beyond the recyclable-packaging vocabulary
 * a caller passes in. These are real materials the model must
 * be able to name instead of collapsing them into "trash":
 * a chip wrapper is metallised film, a foam tray is foam.
 * Whether they are recyclable is the engine's call, not the
 * prompt's.
 */
export const EXTRA_PHYSICAL_MATERIALS = [
  'plastic film',
  'metallised film',
  'foam',
  'textile',
  'ceramic',
  'rubber',
  'wood',
  'tetra pak',
] as const;

/** What the model reports: physical facts only, no disposal. */
export interface PhysicalObservation {
  /** Main body material, or null when it cannot be told. */
  primary_material: string | null;
  /** Other physical materials present (label, cap, lining…). */
  secondary_materials: string[];
  /** Short item description, e.g. "laminated snack pouch". */
  item: string | null;
  packaging_type: string | null;
  construction: Construction;
  condition: MaterialCondition | null;
  separability: Separability;
  /** True when the primary material could not be identified. */
  uncertain: boolean;
}

/**
 * Validate/normalize a model reply into a PhysicalObservation.
 * `materials` is the caller's vocabulary (may still list the
 * legacy "trash" entry — filtered from secondary matching;
 * a model that answers "trash" (the restored prior prompt
 * asks for it on positive residual evidence) is read as
 * primary_material "trash", a positive read the disposal
 * engine routes to general waste, never an abstention).
 * Legacy replies ({material,
 * packaging_type, condition}) are accepted so a provider still
 * answering the old schema degrades to a single-material
 * observation instead of failing the guess.
 */
export function parsePhysicalObservation(
  parsed: unknown,
  materials: readonly string[],
  packagingTypes: readonly string[],
): PhysicalObservation | null {
  if (!parsed || typeof parsed !== 'object') return null;
  const p = parsed as Record<string, unknown>;
  const vocab = [...materials, ...EXTRA_PHYSICAL_MATERIALS]
    .filter((m) => m.trim().toLowerCase() !== 'trash');
  const matchMaterial = (value: unknown): string | null => {
    if (typeof value !== 'string') return null;
    const key = value.trim().toLowerCase();
    if (!key || key === 'unknown' || key === 'uncertain') {
      return null;
    }
    // Restored prior prompt: "trash" is a positive residual
    // read on positive evidence, not an abstention.
    if (key === 'trash') return 'trash';
    return vocab.find((m) => m.toLowerCase() === key) ?? null;
  };
  const rawPrimary = p['primary_material'] ?? p['material'];
  const primary = matchMaterial(rawPrimary);
  const rawPrimaryKey = typeof rawPrimary === 'string'
    ? rawPrimary.trim().toLowerCase()
    : '';
  const secondaryRaw = Array.isArray(p['secondary_materials'])
    ? p['secondary_materials']
    : [];
  const secondary = [...new Set(
    secondaryRaw
      .map(matchMaterial)
      .filter((m): m is string => m !== null && m !== primary),
  )];
  const packagingRaw = p['packaging_type'] ?? p['packaging'];
  const packaging = typeof packagingRaw === 'string'
    ? packagingTypes.find(
        (t) => t.toLowerCase() === packagingRaw.trim().toLowerCase(),
      ) ?? null
    : null;
  let construction = parseConstruction(p['construction']) ?? 'unknown';
  let separability = parseSeparability(p['separability']) ?? 'unknown';
  // Keep the three fields mutually consistent: an inseparable
  // composite is by definition mixed materials that cannot be
  // separated, whatever the model put in the other fields.
  if (construction === 'inseparable_composite') separability = 'inseparable';
  if (separability === 'inseparable' && secondary.length > 0
      && construction === 'unknown') {
    construction = 'inseparable_composite';
  }
  if (construction === 'separable_parts' && separability === 'unknown') {
    separability = 'separable';
  }
  if (construction === 'single_material' && secondary.length === 0
      && separability === 'unknown') {
    separability = 'separable';
  }
  let condition = parseMaterialCondition(p['condition']);
  if (construction === 'inseparable_composite' && condition !== 'contaminated') {
    condition = 'mixed_materials';
  }
  const rawItem = typeof p['item'] === 'string' ? p['item'].trim() : '';
  const item = rawItem && rawItem.toLowerCase() !== 'unknown'
    ? rawItem.slice(0, 120)
    : null;
  return {
    primary_material: primary,
    secondary_materials: secondary,
    item,
    packaging_type: packaging,
    construction,
    condition,
    separability,
    uncertain: primary === null
      && (rawPrimaryKey === 'unknown' || rawPrimaryKey === 'uncertain'
        || rawPrimaryKey === ''),
  };
}

/**
 * Benchmark material mapping, explicit: TrashNet-style gold
 * labels include a disposal-flavoured "trash" class, so a
 * physical observation is mapped to the benchmark vocabulary
 * here — in code, once — rather than by instructing the model
 * to answer "trash" for laminated/soiled items (which fought
 * the material-first instruction and cost trash recall when
 * the model obeyed material-first instead).
 *
 * Mapping:
 * - primary unknown            -> null (abstention, never trash)
 * - inseparable composite      -> "trash" (lined carton,
 *   laminated pouch, metallised wrapper: no separable
 *   recyclable part, which is what the gold class means)
 * - plastic/metallised film, foam, textile, ceramic, rubber
 *                              -> "trash" (residual materials
 *   with no curbside material class in the benchmark)
 * - contaminated paper/cardboard -> "trash" (fibre soaked
 *   through is residual waste in the gold labelling; the
 *   physical material stays paper/cardboard in the app)
 * - anything else              -> the primary material
 */
const BENCHMARK_TRASH_PHYSICAL = new Set([
  'plastic film', 'metallised film', 'metallized film',
  'foam', 'polystyrene foam', 'textile', 'ceramic', 'rubber',
]);

export function benchmarkMaterialForObservation(
  obs: Pick<PhysicalObservation,
    'primary_material' | 'construction' | 'separability' | 'condition'>,
): string | null {
  const primary = obs.primary_material;
  if (!primary) return null;
  if (primary.trim().toLowerCase() === 'trash') return 'trash';
  if (obs.construction === 'inseparable_composite'
      || obs.separability === 'inseparable') {
    return 'trash';
  }
  if (BENCHMARK_TRASH_PHYSICAL.has(primary.trim().toLowerCase())) {
    return 'trash';
  }
  const key = primary.trim().toLowerCase();
  if (obs.condition === 'contaminated'
      && (key === 'paper' || key === 'cardboard')) {
    return 'trash';
  }
  return primary;
}

/**
 * Recyclable vs trash vs unknown, contaminated and mixed items.
 * The three-way distinction is the point: "trash" needs positive
 * evidence the item is non-recyclable, "unknown" is for when the
 * material cannot be told, and neither is a default for the other.
 */
export const MATERIAL_GUIDANCE = `First decide which of these the item is, before naming a material:
- A recyclable material (glass, PET/HDPE plastic, aluminum, steel, cardboard, paper, or a separable mix of them): name the main material. A printed label, cap, or light surface dirt does not change the body material.
- "trash": there is positive evidence the item is non-recyclable residual waste — for example food-soiled or grease-soaked paper/cardboard, tissues/napkins/paper towels, chip and snack wrappers or other metallised film, flexible plastic film, foam, ceramics, textiles, or an inseparable composite (plastic-coated paper, laminated pouch) with no separable recyclable part. Name "trash" only on that evidence, never as a default.
- "unknown": the material cannot be identified reliably — the image is blurry, occluded, too small, or two materials look equally likely and nothing visible separates them. Unknown is not trash: do not call an item trash just because you cannot tell what it is, and do not force a recyclable material just because the item is packaging-shaped. Prefer "unknown" over a guess from shape or colour alone.
Contamination and mixed materials: if food, liquid, or grease visibly soaks paper or cardboard, keep its physical material (paper/cardboard) with condition "contaminated" and recyclable false — material names what it is, recyclable names disposal; a recyclable container that is merely dirty but intact keeps its material with condition "contaminated". If layers are inseparably mixed (lined carton, metallised wrapper, plastic-coated paper), use condition "mixed_materials" and name "trash" unless one separable recyclable material clearly dominates. Otherwise condition is "clean", or "unknown" when contamination cannot be judged.
Look-alikes: corrugated or thick rigid board is cardboard, thin flexible sheets are paper; a rigid bottle with a moulded seam and thick base may be glass while a thin-walled squeezable one is PET — if nothing visible separates glass from clear plastic, answer "unknown"; crinkly thin metallised film is a wrapper ("trash"), not aluminum foil or metal.`;

/**
 * Disposal judgement, kept second to material identification.
 * The failure mode this guards against is naming the material
 * to match a disposal answer ("not accepted here, so trash",
 * "dirty, so trash", "shiny, so metal") — that trades material
 * accuracy for a disposal guess, and local acceptance is not
 * visible in a photo anyway. Material first, from visible
 * evidence; condition/recyclable second, from contamination
 * and separability only.
 */
export const DISPOSAL_GUIDANCE = `Judge disposal second, after the material, and never rename the material to match a disposal answer: local acceptance, deposit schemes, and curbside rules are not visible in the photo, so do not use them to choose a material, and do not call an identifiable material "trash" only because it is small, black/dark, a cap or lid, or a type some programs reject. Residue that could be rinsed or emptied from a rigid glass, metal, or plastic container does not make it trash — keep the body material and use condition "contaminated"; only paper/cardboard soaked through with food or grease loses recycling on contamination. Caps, lids, labels, and sleeves are separate parts: name the packaging body material, and use "mixed_materials" only when layers cannot be separated (lined carton, laminated pouch, metallised wrapper), not for a removable label or cap. Shiny does not mean metal: foil is dull, holds a crumpled shape, and tears; metallised film is glossy, printed, springs back, and is a wrapper ("trash"). If the material is identifiable but its condition is not, keep the material with condition "unknown" rather than guessing clean or contaminated.`;

/**
 * Item form, asked explicitly since 2026-12-30: the parser and
 * disposal engine always accepted an `item`, but no prompt asked
 * for it, so clean paper arrived formless and abstained
 * (22/25 reserve paper rows check_local_rules). Form is a
 * physical fact like material — name what is visible, never a
 * disposal route; "unknown" when the form cannot be told.
 */
export const ITEM_FORM_GUIDANCE = `Also name the item form in "item": a short physical description of what the object is, at most six words — for example "newspaper pages", "magazine", "mail envelope", "office paper sheet", "tissue", "paper towel", "coated paper cup", "cardboard box", "glass bottle". For paper especially, say which form it is (newspaper, magazine, mail, office paper, tissue, towel, napkin, receipt, coated/shiny paper) only when that form is visible. If the form cannot be told, use "unknown" — do not guess a form from the material alone, and never put a disposal route in "item".`;

/**
 * Single-material guess prompt (Gemini material-guess route,
 * benchmark route, Groq guess). `materials` must include "trash"
 * for the trash branch above to be answerable; "unknown" is
 * always allowed on top of the list.
 */
export function buildMaterialGuessPrompt(
  materials: readonly string[],
  packagingTypes: readonly string[],
  shapeNote = '',
): string {
  return `${UNTRUSTED_TEXT_RULE} Look at this product packaging photo. ${MATERIAL_GUIDANCE} ${DISPOSAL_GUIDANCE} ${ITEM_FORM_GUIDANCE} Guess the single most likely material of the main packaging, choosing only from: ${materials.join(', ')}, or "unknown". Also guess the packaging type, choosing only from: ${packagingTypes.join(', ')}, or "unknown".${shapeNote} Reply with a JSON object only, for example {"material": "PET plastic", "packaging_type": "bottle", "item": "plastic bottle", "condition": "clean", "recyclable": true, "reason": "clear thin-walled bottle"}. Set "condition" to one of "clean", "contaminated", "mixed_materials", "unknown", and "recyclable" to true only if it can go in recycling as-is, false for "trash" or contaminated paper/cardboard, and null when the material is "unknown".`;
}

/**
 * Full packaging read prompt (Gemini free-vision, Groq analyze).
 * detected_materials may contain "trash" for a clearly
 * non-recyclable item; an unidentifiable item is [] with
 * packaging_type "unknown" and low confidence — never ["trash"].
 */
export function buildPackagingVisionPrompt(): string {
  return `${UNTRUSTED_TEXT_RULE}

Analyze this product packaging image and extract the following information:

1. Product name: the exact brand and product name as printed on the packaging. If it cannot be read, return "Unknown" rather than guessing.
2. Detected materials: name the specific material when visible (PET plastic, HDPE plastic, glass, cardboard, paper, metal, etc.), not just "plastic". Include the packaging body material, not only the label: a steel or aluminum can with a paper label is ["steel", "paper"] or ["aluminum", "paper"].
3. Label text (any recycling symbols, material codes, or environmental claims)
4. Packaging type (bottle, box, bag, jar, can, wrapper, etc.)
5. Condition: "clean", "contaminated", "mixed_materials", or "unknown".
6. Item form: a short physical description of what the object is.

${MATERIAL_GUIDANCE}
${DISPOSAL_GUIDANCE}
${ITEM_FORM_GUIDANCE}
For detected_materials, a clearly non-recyclable item is ["trash"]; an item whose material cannot be told is [] (unknown), not ["trash"].

Respond ONLY with a JSON object in this exact format:
{
  "product_name": "string",
  "detected_materials": ["material1", "material2"],
  "label_text": "string with any text found",
  "packaging_type": "string",
  "item": "string",
  "condition": "clean",
  "confidence": number between 0-1
}

Set confidence to your confidence in the packaging type and detected materials only (an unreadable brand name alone does not lower it). If the image is blurry, indistinct, too small, or occluded so the packaging type or material cannot be identified reliably, do not guess from shape or colour alone: return product_name "Unknown", detected_materials [], label_text "", packaging_type "unknown", condition "unknown", and confidence 0.4 or lower.`;
}
