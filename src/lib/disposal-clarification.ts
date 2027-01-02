/**
 * Interactive disposal clarification, extracted from
 * disposal.ts (no behaviour change; disposal.ts re-exports
 * everything here so existing callers are unchanged).
 * Type-only imports from disposal.ts are erased at runtime,
 * so there is no runtime cycle.
 */
import type {
  CanonicalDisposalInput, DisposalAssessment, DisposalDimensions,
} from './disposal';

/**
 * Interactive clarification: one targeted question with plain
 * answer options, instead of asking for a rescan. An answer is
 * applied to the canonical input locally
 * (applyDisposalClarificationAnswer) and the recommendation is
 * recomputed by the same deterministic rules — no rescan and no
 * AI call. Only asked while the route is still undecided
 * (unknown / check_local_rules): a settled route (including
 * specialist collection for a possible hazard) is never
 * second-guessed by a tap. "Not sure" changes nothing, so the
 * fail-safe recommendation stands; the caller tracks answered
 * kinds so a question is never re-asked for the same scan, and
 * the next undecided question (if any) follows.
 */
export type DisposalClarificationKind =
  | 'material' | 'condition' | 'size' | 'preparation' | 'separability' | 'form';

export interface DisposalClarificationOption {
  id: string;
  label: string;
}

export interface DisposalClarification {
  kind: DisposalClarificationKind;
  question: string;
  options: DisposalClarificationOption[];
}

const NOT_SURE: DisposalClarificationOption = { id: 'not_sure', label: 'Not sure' };

export function disposalClarification(
  a: DisposalAssessment | null | undefined,
  answeredKinds: readonly DisposalClarificationKind[] = [],
): DisposalClarification | null {
  if (!a) return null;
  if (a.disposal_recommendation !== 'unknown'
    && a.disposal_recommendation !== 'check_local_rules') return null;
  const asked = (kind: DisposalClarificationKind) => answeredKinds.includes(kind);
  if (!asked('material')
    && (a.uncertainties.includes('material_unknown') || a.disposal_recommendation === 'unknown')) {
    return {
      kind: 'material',
      question: 'What is this mainly made of?',
      options: [
        { id: 'plastic', label: 'Plastic' },
        { id: 'glass', label: 'Glass' },
        { id: 'cardboard', label: 'Cardboard or paper' },
        { id: 'metal', label: 'Metal' },
        { id: 'mixed', label: 'Mixed materials' },
        NOT_SURE,
      ],
    };
  }
  if (!asked('condition') && a.uncertainties.includes('condition_unknown')) {
    return {
      kind: 'condition',
      question: 'Is it clean and dry, or dirty/wet?',
      options: [
        { id: 'clean', label: 'Clean and dry' },
        { id: 'contaminated', label: 'Dirty or wet' },
        { id: 'mixed_materials', label: 'Mixed materials stuck together' },
        NOT_SURE,
      ],
    };
  }
  if (!asked('size') && a.uncertainties.includes('size_unknown')) {
    // Rule-specific thresholds (review 2026-12-30): the generic
    // 3-inch question cannot answer a 2x2 minimum, a 2 ft
    // maximum, or scrap limits that pair size with weight.
    // The rule that abstained names its own threshold; option
    // ids encode that threshold so server replay can validate
    // the answer without being told the user's place.
    if (a.rule_id === 'rigid-plastic-forms' && a.jurisdiction === 'portland') {
      return {
        kind: 'size',
        question: 'Is it at least 2 by 2 inches?',
        options: [
          { id: 'at_least_2x2', label: 'Yes, 2 by 2 inches or larger' },
          { id: 'smaller_than_2x2', label: 'No, smaller than that' },
          NOT_SURE,
        ],
      };
    }
    if (a.rule_id === 'rigid-plastic-forms' && a.jurisdiction === 'bellevue') {
      return {
        kind: 'size',
        question: 'Is its longest side under 2 feet?',
        options: [
          { id: 'under_2ft', label: 'Yes, under 2 feet' },
          { id: 'at_least_2ft', label: 'No, 2 feet or longer' },
          NOT_SURE,
        ],
      };
    }
    if (a.rule_id === 'scrap-metal' && a.jurisdiction === 'portland') {
      return {
        kind: 'size',
        question: 'Is it under 18 inches and under 10 pounds?',
        options: [
          { id: 'under_18in_10lb', label: 'Yes, under both limits' },
          { id: 'over_18in_or_10lb', label: 'No, over a limit' },
          NOT_SURE,
        ],
      };
    }
    if (a.rule_id === 'scrap-metal' && a.jurisdiction === 'bellevue') {
      return {
        kind: 'size',
        question: 'Is it under 2 feet and under 60 pounds?',
        options: [
          { id: 'under_2ft_60lb', label: 'Yes, under both limits' },
          { id: 'over_2ft_or_60lb', label: 'No, over a limit' },
          NOT_SURE,
        ],
      };
    }
    return {
      kind: 'size',
      question: 'How wide is it?',
      options: [
        { id: 'wide', label: '3 inches or wider' },
        { id: 'narrow', label: 'Under 3 inches' },
        NOT_SURE,
      ],
    };
  }
  if (!asked('preparation') && a.uncertainties.includes('preparation_unknown')) {
    return {
      kind: 'preparation',
      question: 'Is it empty, clean and dry?',
      options: [
        { id: 'empty_dry', label: 'Yes, empty and dry' },
        { id: 'not_empty', label: 'No, something is still inside' },
        NOT_SURE,
      ],
    };
  }
  // Paper form: clean paper with no recognised form abstains
  // (unsupported-clean-form) because tissue/receipt/coated
  // paper must not recycle on material alone — in the fresh
  // reserve that was 22/25 paper rows, all clean, item form
  // missing. The user can supply the form directly; only the
  // sourced loose-paper forms resolve to recycling.
  if (!asked('form') && a.uncertainties.includes('form_unknown')
    && /paper|cardboard/.test((a.physical_material || '').toLowerCase())) {
    return {
      kind: 'form',
      question: 'What form is the paper?',
      options: [
        { id: 'loose_paper', label: 'Newspaper, magazine, mail or office paper' },
        { id: 'tissue_paper', label: 'Tissue, towel, napkin or receipt' },
        { id: 'coated_paper', label: 'Shiny or coated paper' },
        NOT_SURE,
      ],
    };
  }
  // Separability is only asked when mixed evidence is what
  // blocks the route; for other check-local items (unsupported
  // form, dirty container, small lid) the answer could not
  // change the recommendation, so no question is asked.
  if (!asked('separability') && a.disposal_recommendation === 'check_local_rules'
    && (a.contamination === 'mixed_materials'
      || /mixed/.test((a.physical_material || '').toLowerCase()))) {
    return {
      kind: 'separability',
      question: 'Can the parts be separated, or is it one mixed piece?',
      options: [
        { id: 'separable', label: 'Parts come apart' },
        { id: 'mixed_piece', label: 'One mixed piece' },
        NOT_SURE,
      ],
    };
  }
  return null;
}

/** Question text only (kept for existing callers/tests). */
export function disposalClarificationQuestion(a: DisposalAssessment | null | undefined): string | null {
  return disposalClarification(a)?.question ?? null;
}

function appendItemPhrase(item: string | null, phrase: string): string {
  const base = (item || '').trim();
  if (base.toLowerCase().includes(phrase.toLowerCase())) return base;
  return base ? `${base}, ${phrase}` : phrase;
}

function stripItemPhrases(item: string | null, pattern: RegExp): string | null {
  if (!item) return item;
  const cleaned = item.replace(pattern, ' ').replace(/\s*,\s*,/g, ', ')
    .replace(/\s+/g, ' ').replace(/^[\s,]+|[\s,]+$/g, '').trim();
  return cleaned || null;
}

/**
 * Apply one clarification answer to the canonical input. The
 * user's answer is current, first-hand evidence, so it
 * supersedes the scan's descriptive words where they conflict
 * (a "dirty" item the user has since cleaned, a material
 * adjective in the product name): those phrases are replaced,
 * and material/condition answers carry an explicit
 * "user confirmed …" marker the feature extraction honours
 * over the older description. Unknown option ids and
 * "not sure" return the input unchanged (fail-safe stands).
 * Pure and local: recomputing the assessment from the result
 * needs no rescan and no AI.
 */
export function applyDisposalClarificationAnswer(
  input: CanonicalDisposalInput,
  kind: DisposalClarificationKind,
  optionId: string,
): CanonicalDisposalInput {
  const next: CanonicalDisposalInput = { ...input };
  if (optionId === 'not_sure') return next;
  switch (kind) {
    case 'material': {
      const materials: Record<string, string> = {
        plastic: 'plastic', glass: 'glass', cardboard: 'cardboard', metal: 'metal',
      };
      if (optionId === 'mixed') {
        next.physical_material = 'mixed materials';
        next.contamination = 'mixed_materials';
        next.item = appendItemPhrase(next.item, 'user confirmed mixed materials');
      } else if (materials[optionId]) {
        next.physical_material = materials[optionId];
        next.item = appendItemPhrase(
          stripItemPhrases(next.item, /\buser confirmed (?:material: )?\w+\b/gi),
          `user confirmed material: ${materials[optionId]}`,
        );
      }
      return next;
    }
    case 'condition': {
      if (optionId === 'clean' || optionId === 'contaminated' || optionId === 'mixed_materials') {
        next.contamination = optionId;
        next.item = appendItemPhrase(
          stripItemPhrases(
            stripItemPhrases(next.item, /\buser confirmed (?:clean and dry|dirty or wet|mixed materials stuck together)\b/gi),
            // The answer is the current state: older condition
            // words in the scan description no longer describe it.
            optionId === 'clean'
              ? /\bfood-soiled\b|\bgreasy\b|\bdirty\b|\bfood residue\b|\bfood left\b|\bsoaked\b|\bwet\b/gi
              : optionId === 'contaminated'
                ? /\bclean\b|\brinsed\b|\bno residue\b/gi
                : /$^/,
          ),
          optionId === 'clean'
            ? 'user confirmed clean and dry'
            : optionId === 'contaminated'
              ? 'user confirmed dirty or wet'
              : 'user confirmed mixed materials stuck together',
        );
      }
      return next;
    }
    case 'size': {
      // Each option records structured threshold evidence (the
      // numbers the rules validate) plus a plain phrase for
      // display/recompute. It replaces any earlier size
      // evidence, so one stated size stands.
      const sizes: Record<string, { dimensions: DisposalDimensions; phrase: string }> = {
        wide: { dimensions: { width_at_least_in: 3 }, phrase: '3 inches or wider' },
        narrow: { dimensions: { width_under_in: 3 }, phrase: 'under 3 inches' },
        at_least_2x2: {
          dimensions: { both_sides_at_least_in: 2 },
          phrase: '2x2 inches or larger',
        },
        smaller_than_2x2: {
          dimensions: { min_side_under_in: 2 },
          phrase: 'smaller than 2x2 inches',
        },
        under_2ft: { dimensions: { longest_under_in: 24 }, phrase: 'under 2 ft' },
        at_least_2ft: {
          dimensions: { longest_at_least_in: 24 },
          phrase: '2 ft or longer',
        },
        under_18in_10lb: {
          dimensions: { longest_under_in: 18, weight_under_lb: 10 },
          phrase: 'under 18 in and 10 lbs',
        },
        over_18in_or_10lb: {
          dimensions: { longest_at_least_in: 18 },
          phrase: 'over 18 in or 10 lbs',
        },
        under_2ft_60lb: {
          dimensions: { longest_under_in: 24, weight_under_lb: 60 },
          phrase: 'under 2 ft and 60 lbs',
        },
        over_2ft_or_60lb: {
          dimensions: { longest_at_least_in: 24 },
          phrase: 'over 2 ft or 60 lbs',
        },
      };
      const size = sizes[optionId];
      if (!size) return next;
      next.dimensions = size.dimensions;
      next.item = appendItemPhrase(
        stripItemPhrases(next.item,
          /\b(?:under|less than|smaller than|over|more than|larger than|bigger than)\s+(?:\d+(?:\.\d+)?\s*(?:inches|inch|in\.?|ft|feet)|2x2(?:\s*inches)?)\b|\b\d+(?:\.\d+)?\s*(?:inches|inch|in\.?|ft|feet)\s+or\s+(?:larger|wider|bigger|longer)\b|\b2x2\s*(?:inches\s+)?or\s+larger\b|\b\d+(?:\.\d+)?\s*x\s*\d+(?:\.\d+)?\s*(?:inches|inch|in\.?)?\b|\b\d+(?:\.\d+)?\s*(?:inches|inch|in\.|cm|ft|feet|lbs?)\b/gi),
        size.phrase,
      );
      return next;
    }
    case 'preparation': {
      if (optionId === 'empty_dry') {
        next.item = appendItemPhrase(
          stripItemPhrases(next.item,
            /\bnot (?:totally |completely )?(?:empty|emptied)\b|\bpaint (?:left|remaining|inside)\b|\bhalf[- ]full\b|\bstill full\b/gi),
          'empty and dry',
        );
        if (next.contamination !== 'mixed_materials') next.contamination = 'clean';
      } else if (optionId === 'not_empty') {
        next.item = appendItemPhrase(
          stripItemPhrases(next.item, /\b(?:totally |completely )?empty\b|\bemptied\b/gi),
          'not empty, residue left',
        );
        if (next.contamination !== 'mixed_materials') next.contamination = 'contaminated';
      }
      return next;
    }
    case 'form': {
      const forms: Record<string, string> = {
        loose_paper: 'office paper',
        tissue_paper: 'paper towel',
        coated_paper: 'coated paper',
      };
      if (forms[optionId]) {
        next.item = appendItemPhrase(
          stripItemPhrases(next.item,
            /\buser confirmed form: [^,]+/gi),
          `user confirmed form: ${forms[optionId]}`,
        );
      }
      return next;
    }
    case 'separability': {
      if (optionId === 'separable') {
        next.item = appendItemPhrase(
          stripItemPhrases(next.item, /\binseparable composite\b|\bone mixed piece\b/gi),
          'parts can be separated',
        );
        // Separated parts are judged on their own condition,
        // which is not known yet: the condition question follows
        // instead of assuming clean.
        if (next.contamination === 'mixed_materials') next.contamination = 'unknown';
        if ((next.physical_material || '').toLowerCase().includes('mixed')) {
          next.physical_material = null;
        }
      } else if (optionId === 'mixed_piece') {
        next.item = appendItemPhrase(
          stripItemPhrases(next.item, /\bparts can be separated\b/gi),
          'inseparable composite, one mixed piece',
        );
        next.contamination = 'mixed_materials';
      }
      return next;
    }
    default:
      return next;
  }
}
