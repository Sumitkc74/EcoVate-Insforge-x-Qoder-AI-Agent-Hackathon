import { assessDisposal } from './disposal';
import type { MaterialCondition } from './vision/material-prompt';

/** One response schema for every provider (Gemini and Groq). */
export function materialGuessResponse(input: {
  material: string | null; packaging: string | null;
  condition: MaterialCondition | null; uncertain: boolean;
  raw: string; source: 'gemini' | 'groq'; note: string;
}) {
  return {
    material: input.material,
    packaging: input.packaging,
    condition: input.condition,
    ...assessDisposal(input.material, input.condition, { packagingType: input.packaging }),
    uncertain: input.uncertain,
    raw: input.raw,
    source: input.source,
    note: input.uncertain
      ? 'The material could not be identified from this photo. Enter it yourself, or retake the photo closer.'
      : input.note,
  };
}
export const MATERIAL_GUESS_KEYS = [
  'material','packaging','condition','physical_material','contamination',
  'recyclable','disposal_recommendation','local_acceptance','disposal_note',
  'uncertain','raw','source','note',
] as const;
