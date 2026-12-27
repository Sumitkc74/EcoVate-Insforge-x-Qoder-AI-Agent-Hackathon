/**
 * Shared material-identification prompt guidance.
 *
 * Every vision path that names a material — the Gemini and Groq
 * material guesses, the benchmark route (which must measure the
 * shipped guess), and the full packaging read — builds its prompt
 * from here so the paths cannot drift apart. Before this module
 * the guess vocabulary had no "trash" option at all: a clearly
 * non-recyclable item could only be forced into a recyclable
 * material or "unknown", which is why the TrashNet benchmark
 * recorded zero trash predictions in 300 images.
 */
import { UNTRUSTED_TEXT_RULE } from '../prompt-guard';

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
  return `${UNTRUSTED_TEXT_RULE} Look at this product packaging photo. ${MATERIAL_GUIDANCE} ${DISPOSAL_GUIDANCE} Guess the single most likely material of the main packaging, choosing only from: ${materials.join(', ')}, or "unknown". Also guess the packaging type, choosing only from: ${packagingTypes.join(', ')}, or "unknown".${shapeNote} Reply with a JSON object only, for example {"material": "PET plastic", "packaging_type": "bottle", "condition": "clean", "recyclable": true, "reason": "clear thin-walled bottle"}. Set "condition" to one of "clean", "contaminated", "mixed_materials", "unknown", and "recyclable" to true only if it can go in recycling as-is, false for "trash" or contaminated paper/cardboard, and null when the material is "unknown".`;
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

${MATERIAL_GUIDANCE}
${DISPOSAL_GUIDANCE}
For detected_materials, a clearly non-recyclable item is ["trash"]; an item whose material cannot be told is [] (unknown), not ["trash"].

Respond ONLY with a JSON object in this exact format:
{
  "product_name": "string",
  "detected_materials": ["material1", "material2"],
  "label_text": "string with any text found",
  "packaging_type": "string",
  "condition": "clean",
  "confidence": number between 0-1
}

Set confidence to your confidence in the packaging type and detected materials only (an unreadable brand name alone does not lower it). If the image is blurry, indistinct, too small, or occluded so the packaging type or material cannot be identified reliably, do not guess from shape or colour alone: return product_name "Unknown", detected_materials [], label_text "", packaging_type "unknown", condition "unknown", and confidence 0.4 or lower.`;
}
