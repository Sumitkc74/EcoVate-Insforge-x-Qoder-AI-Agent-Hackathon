/**
 * Shared material-identification prompt guidance.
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
 * Version of the physical-observation prompt. Recorded in
 * benchmark responses and required to match in release-cert
 * threshold checks (eval/check-thresholds.mjs), so a metrics
 * artifact cannot certify a prompt that is no longer shipped.
 * Bump on any wording/schema change to the prompts below.
 */
export const MATERIAL_PROMPT_VERSION = 'physical-observation-v1';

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
 * legacy "trash" entry — it is filtered out of the physical
 * choices; a model that answers "trash" anyway is read as
 * primary unknown with the construction it reported, never as
 * a physical material). Legacy replies ({material,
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
    if (!key || key === 'unknown' || key === 'uncertain' || key === 'trash') {
      return null;
    }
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
  const item = typeof p['item'] === 'string' && p['item'].trim()
    ? p['item'].trim().slice(0, 120)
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
        || rawPrimaryKey === 'trash' || rawPrimaryKey === ''),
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
 * Physical-identification guidance shared by every vision
 * path. No disposal vocabulary: "trash", "recyclable" and
 * routes are deliberately absent as answer options — the
 * engine decides disposal from this observation.
 */
export const MATERIAL_GUIDANCE = `Report only the physical facts visible in the photo. Do not decide disposal: never answer "trash", "recyclable", or a bin/route — a separate system decides what to do with the item from the physical facts you report, and local acceptance rules are not visible in a photo anyway.
- primary_material: the main body material of the item. Name what it is made of even when it is dirty, small, black/dark, or a type some programs reject — a grease-soaked pizza box is still cardboard, a lined juice carton is still mainly paperboard. If the material cannot be identified reliably (blurry, occluded, too small, or two materials look equally likely with nothing visible separating them), answer "unknown" — never guess from shape or colour alone.
- secondary_materials: other materials physically present (a paper label on a steel can, a plastic cap on a glass bottle, a plastic lining in a carton). Caps, lids, labels and sleeves are separate parts, not the body material.
- item: a short plain description of the object, e.g. "laminated snack pouch", "glass jam jar", "plastic shopping bag".
- construction: "single_material" when the item is one material; "separable_parts" when parts of different materials can be pulled apart by hand (cap off a bottle, label off a can); "inseparable_composite" when layers are bonded and cannot be separated (lined carton, laminated pouch, metallised wrapper, plastic-coated paper); "unknown" when you cannot tell.
- separability: "separable", "inseparable", or "unknown", matching the construction.
- condition: "contaminated" when food, liquid or grease visibly soaks or coats the item (residue in a rigid container counts; say contaminated and keep the body material); "mixed_materials" for an inseparable composite; "clean" when visibly clean and dry; "unknown" when contamination cannot be judged.
Look-alikes: corrugated or thick rigid board is cardboard, thin flexible sheets are paper; a rigid bottle with a moulded seam and thick base may be glass while a thin-walled squeezable one is PET — if nothing visible separates glass from clear plastic, answer "unknown"; shiny does not mean metal — foil is dull, holds a crumpled shape and tears, while metallised film is glossy, printed, springs back, and is a wrapper, so name it "metallised film", not aluminum; a flexible bag or wrap is "plastic film", not rigid plastic.`;

/**
 * Kept name for callers/tests that referenced the disposal
 * guidance: disposal is no longer judged by the model at all,
 * so this is now the one-line boundary rule.
 */
export const DISPOSAL_GUIDANCE = `Disposal is decided separately from your answer: report the physical material, construction, separability and condition, and do not rename a material to match a disposal guess.`;

/**
 * Single-item physical-observation prompt (Gemini material
 * guess, benchmark route, Groq guess). `materials` may still
 * contain the legacy "trash" entry; it is removed from the
 * choices the model sees.
 */
export function buildMaterialGuessPrompt(
  materials: readonly string[],
  packagingTypes: readonly string[],
  shapeNote = '',
): string {
  const physical = [...new Set([
    ...materials.filter((m) => m.trim().toLowerCase() !== 'trash'),
    ...EXTRA_PHYSICAL_MATERIALS,
  ])];
  return `${UNTRUSTED_TEXT_RULE} Look at this product packaging photo. ${MATERIAL_GUIDANCE} ${DISPOSAL_GUIDANCE} Choose primary_material only from: ${physical.join(', ')}, or "unknown". Choose packaging_type only from: ${packagingTypes.join(', ')}, or "unknown".${shapeNote} Reply with a JSON object only, for example {"primary_material": "PET plastic", "secondary_materials": ["paper"], "item": "clear drinks bottle with paper label", "packaging_type": "bottle", "construction": "separable_parts", "condition": "clean", "separability": "separable", "reason": "clear thin-walled bottle"}. A laminated pouch example: {"primary_material": "paper", "secondary_materials": ["plastic film"], "item": "laminated snack pouch", "packaging_type": "wrapper", "construction": "inseparable_composite", "condition": "mixed_materials", "separability": "inseparable", "reason": "bonded paper and film layers"}.`;
}

/**
 * Full packaging read prompt (Gemini free-vision, Groq
 * analyze). Same physical-observation fields, plus product
 * name and label text. detected_materials is kept as
 * [primary, ...secondary] for existing consumers; an
 * unidentifiable item is primary "unknown" with
 * detected_materials [] — never ["trash"].
 */
export function buildPackagingVisionPrompt(): string {
  return `${UNTRUSTED_TEXT_RULE}

Analyze this product packaging image and extract the following information:

1. Product name: the exact brand and product name as printed on the packaging. If it cannot be read, return "Unknown" rather than guessing.
2. Physical materials: primary_material (the packaging body material, specific — PET plastic, HDPE plastic, glass, cardboard, paper, steel, aluminum, plastic film, metallised film, foam, textile, ceramic, etc., not just "plastic") and secondary_materials (label, cap, lining and other parts). A steel can with a paper label is primary "steel", secondary ["paper"].
3. Item: a short plain description of the object.
4. Construction and separability, as defined below.
5. Label text (any recycling symbols, material codes, or environmental claims)
6. Packaging type (bottle, box, bag, jar, can, wrapper, etc.)
7. Condition: "clean", "contaminated", "mixed_materials", or "unknown".

${MATERIAL_GUIDANCE}
${DISPOSAL_GUIDANCE}

Respond ONLY with a JSON object in this exact format:
{
  "product_name": "string",
  "primary_material": "string or unknown",
  "secondary_materials": ["material1"],
  "detected_materials": ["primary material", "secondary material"],
  "item": "string",
  "construction": "single_material | separable_parts | inseparable_composite | unknown",
  "separability": "separable | inseparable | unknown",
  "label_text": "string with any text found",
  "packaging_type": "string",
  "condition": "clean",
  "confidence": number between 0-1
}

Set confidence to your confidence in the packaging type and materials only (an unreadable brand name alone does not lower it). If the image is blurry, indistinct, too small, or occluded so the packaging type or material cannot be identified reliably, do not guess from shape or colour alone: return product_name "Unknown", primary_material "unknown", secondary_materials [], detected_materials [], item "", construction "unknown", separability "unknown", label_text "", packaging_type "unknown", condition "unknown", and confidence 0.4 or lower.`;
}
