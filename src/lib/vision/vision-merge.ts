/**
 * Vision merge: how the free vision answer and the on-device results
 * are combined.
 *
 * The free vision models sometimes answer with a generic word
 * ("Unknown", "plastic") even when the on-device check already found
 * something more specific (the label text, "PET plastic"). Vision stays
 * the authority when it is specific; the on-device results only fill in
 * where the vision answer is vague. A hint material replaces a vision
 * material only when it is a more specific version of it ("PET plastic"
 * for "plastic"), never to add materials vision did not see.
 *
 * Lives here (not in the coordinator) so both the coordinator and the
 * free-vision second opinion can use it without a circular import.
 */

export interface VisionRead {
  product_name: string;
  detected_materials: string[];
  label_text: string;
  packaging_type: string;
}

export interface VisionHints {
  product_name?: string;
  packaging_type?: string;
  detected_materials?: string[];
  label_text?: string;
}

// Below this confidence a vision read is worth a second opinion
// from the other free model.
export const SECOND_OPINION_CONFIDENCE = 0.5;

// A vision answer is vague when it says nothing useful: a placeholder
// name ("Unknown"), or a label note that just says nothing was found.
const VAGUE_NAMES = new Set([
  'unknown',
  'unlabeled',
  'unlabelled',
  'unidentified',
  'n/a',
  'na',
  'none',
  'product',
  'item',
  'packaging',
  'unknown product',
]);

export function isVagueName(name: string): boolean {
  return VAGUE_NAMES.has(name.trim().toLowerCase());
}

function isVagueLabel(text: string): boolean {
  const t = text.trim().toLowerCase();
  return (
    t === '' ||
    t === 'none' ||
    t === 'n/a' ||
    t === 'na' ||
    /no (visible )?(text|symbols?|labels?|writing) (detected|found)/.test(t)
  );
}

// True when a vision read is too vague (or too unsure) to trust
// on its own: a placeholder name/packaging, or low confidence.
export function isVagueVision(result: {
  product_name: string;
  packaging_type: string;
  confidence: number;
}): boolean {
  return (
    isVagueName(result.product_name) ||
    isVagueName(result.packaging_type) ||
    result.confidence < SECOND_OPINION_CONFIDENCE
  );
}

// A low-confidence specific read is still a guess: a blurry,
// indistinct package confidently called a cardboard box would
// otherwise flow through as certain material + recycling
// guidance. Below the second-opinion threshold, downgrade the
// vision read to unknown before hints merge, so only on-device
// or user-supplied hints can fill the fields back in.
export function downgradeLowConfidenceVision(
  vision: VisionRead,
  confidence: number,
): VisionRead {
  if (confidence >= SECOND_OPINION_CONFIDENCE) return vision;
  return {
    product_name: 'Unknown',
    detected_materials: [],
    label_text: '',
    packaging_type: 'unknown',
  };
}

// Which hints may fill a vision read. User-entered hints always
// may. Automatic hints (OCR/shape/material guess) may only fill
// vague fields of a confident read: when vision itself is unsure
// (blurry/indistinct), an automatic guess must not resurrect a
// confident material the vision read just declined to claim.
export function selectVisionHints(
  userHints: VisionHints,
  autoHints: VisionHints,
  confidence: number,
): VisionHints {
  if (confidence < SECOND_OPINION_CONFIDENCE) return userHints;
  return {
    product_name: userHints.product_name || autoHints.product_name,
    packaging_type: userHints.packaging_type || autoHints.packaging_type,
    detected_materials:
      userHints.detected_materials && userHints.detected_materials.length > 0
        ? userHints.detected_materials
        : autoHints.detected_materials,
    label_text: userHints.label_text || autoHints.label_text,
  };
}

// The vision read can name only the label material (paper on a
// steel soup can). When the packaging type is a can and a hint
// names the metal body, add it: the body is the packaging, the
// label is not the whole item.
export function withPackagingBodyMaterial(
  vision: VisionRead,
  hints: VisionHints,
): VisionRead {
  if (vision.packaging_type.trim().toLowerCase() !== 'can') return vision;
  const hasMetal = vision.detected_materials.some((m) =>
    /^(steel|aluminum)$/i.test(m.trim()),
  );
  if (hasMetal) return vision;
  const hintMetal = (hints.detected_materials || []).find((m) =>
    /^(steel|aluminum)$/i.test(m.trim()),
  );
  if (!hintMetal) return vision;
  return {
    ...vision,
    detected_materials: [...vision.detected_materials, hintMetal],
  };
}

export function mergeVisionWithHints(
  vision: VisionRead,
  hints: VisionHints,
): VisionRead {
  const hintProduct = hints.product_name?.trim();
  const hintPackaging = hints.packaging_type?.trim();
  const hintMaterials = (hints.detected_materials || [])
    .map((m) => m.trim())
    .filter(Boolean);
  const hintLabel = hints.label_text?.trim();

  const product_name =
    isVagueName(vision.product_name) && hintProduct
      ? hintProduct
      : vision.product_name;
  const packaging_type =
    isVagueName(vision.packaging_type) && hintPackaging
      ? hintPackaging
      : vision.packaging_type;

  const detected_materials = [...vision.detected_materials];
  for (const hint of hintMaterials) {
    const lower = hint.toLowerCase();
    const idx = detected_materials.findIndex(
      (v) => lower.includes(v.toLowerCase()) && lower !== v.toLowerCase(),
    );
    if (idx >= 0) detected_materials[idx] = hint;
  }
  if (detected_materials.length === 0 && hintMaterials.length > 0) {
    detected_materials.push(...hintMaterials);
  }

  const label_text =
    isVagueLabel(vision.label_text) && hintLabel
      ? hintLabel
      : vision.label_text;

  return { product_name, detected_materials, label_text, packaging_type };
}
