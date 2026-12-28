import { assessDisposal } from './disposal';
import { checkedDisposal } from './disposal-output';
import {
  MATERIAL_PROMPT_VERSION,
  type MaterialCondition,
  type PhysicalObservation,
} from './vision/material-prompt';

/**
 * One response schema for every provider (Gemini and Groq).
 *
 * The model contributes the physical observation only
 * (primary/secondary materials, item, construction, condition,
 * separability); disposal fields come from the disposal
 * engine, fed the item description and construction so an
 * inseparable composite or a film wrapper routes by what it
 * physically is. `material` stays as the primary physical
 * material for existing consumers (the scan form) — it is
 * never "trash": a laminated pouch answers paper + plastic
 * film, inseparable, and the engine routes it.
 */
export function materialGuessResponse(input: {
  material: string | null; packaging: string | null;
  condition: MaterialCondition | null; uncertain: boolean;
  raw: string; source: 'gemini' | 'groq'; note: string;
  observation?: PhysicalObservation | null;
}) {
  const obs = input.observation ?? null;
  const primary = obs?.primary_material ?? input.material;
  const packaging = obs?.packaging_type ?? input.packaging;
  const condition = obs?.condition ?? input.condition;
  const itemContext = obs
    ? [obs.item, obs.construction === 'inseparable_composite'
        ? 'inseparable composite' : null,
       obs.secondary_materials.length
        ? `with ${obs.secondary_materials.join(', ')}` : null]
        .filter(Boolean).join(', ') || null
    : null;
  return {
    material: primary,
    packaging,
    condition,
    primary_material: primary,
    secondary_materials: obs?.secondary_materials ?? [],
    item: obs?.item ?? null,
    construction: obs?.construction ?? 'unknown',
    separability: obs?.separability ?? 'unknown',
    prompt_version: MATERIAL_PROMPT_VERSION,
    ...checkedDisposal(assessDisposal(primary, condition, {
      item: itemContext,
      packagingType: packaging,
    })),
    uncertain: input.uncertain,
    raw: input.raw,
    source: input.source,
    note: input.uncertain
      ? 'The material could not be identified from this photo. Enter it yourself, or retake the photo closer.'
      : input.note,
  };
}
export const MATERIAL_GUESS_KEYS = [
  'material','packaging','condition','primary_material','secondary_materials',
  'item','construction','separability','prompt_version',
  'physical_material','contamination','material_recyclability',
  'local_eligibility','jurisdiction',
  'recyclable','disposal_recommendation','local_acceptance','disposal_note',
  'preparation_required','uncertainties','rule_id',
  'uncertain','raw','source','note',
] as const;
