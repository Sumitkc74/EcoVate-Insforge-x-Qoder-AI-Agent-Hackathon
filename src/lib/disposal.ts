/**
 * Disposal routing: four different questions, kept separate so
 * they cannot contradict each other when the user's place
 * changes:
 *
 *  1. `material_recyclability` — inherent, location-independent:
 *     is this material recyclable in principle? (Contaminated
 *     cardboard is still cardboard, a recyclable material.)
 *  2. `local_eligibility` — does the curbside program where the
 *     user is accept this item as presented? Only this (and the
 *     route) may change when the place changes.
 *  3. `disposal_recommendation` — the route to use here:
 *     recycle / compost / general_waste / retail_drop_off /
 *     specialist_collection / check_local_rules / unknown.
 *     Compost, general waste and retail drop-off are distinct
 *     routes; when no sourced jurisdiction decides between
 *     them the route is check_local_rules, never a combined
 *     guess.
 *  4. Recycling benefit (CO2e potential, lib/emission-factors)
 *     is a material-based hypothetical: it is only a saving if
 *     the item is actually recycled through an accepted route
 *     (`recyclingBenefitStatus`). The figure itself does not
 *     change with place; whether it counts does.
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
 * unknown material, contradictory descriptions, missing
 * size/preparation evidence and unsupported item forms fail to
 * `check_local_rules` (or a sourced general/specialist route),
 * never to recycling. Every assessment carries machine-readable
 * `uncertainties` and the `rule_id` that fired, so a wrong route
 * can be traced to one registry entry.
 *
 * Maintainability: routing is an ordered registry
 * (DISPOSAL_RULES). Each rule is {id, summary, apply}; apply
 * returns a decision or null to fall through. Order is the
 * safety order (hazardous first, clean-form recycling last) —
 * add a rule at the position its precedence needs, give it
 * tests, and the oracle in tests/disposal.test.mjs guards the
 * 117 sourced cases against regression.
 */
import type { MaterialCondition } from './vision/material-prompt';
import { isSeattlePlace, SEATTLE_RULES_SOURCE } from './seattle-recycling';
import {
  BELLEVUE_RULES, KING_COUNTY_RULES, PORTLAND_RULES, municipalRulesForPlace,
} from './municipal-recycling';

/** Route taxonomy. Compost, general waste and retail drop-off
 *  are separate routes (the retired combined compost/general
 *  value must not reappear; eval/disposal-eval.mjs rejects it). */
export const DISPOSAL_ROUTES = [
  'recycle', 'compost', 'general_waste', 'retail_drop_off',
  'specialist_collection', 'check_local_rules', 'unknown',
] as const;
export type DisposalRecommendation = (typeof DISPOSAL_ROUTES)[number];

export const DISPOSAL_ROUTE_TAXONOMY: Record<DisposalRecommendation, {
  label: string; curbsideRecycling: boolean; description: string;
}> = {
  recycle: { label: 'Recycling (check local list)', curbsideRecycling: true, description: 'Accepted in curbside recycling (Portland glass-only bin counts), as presented or after the listed preparation.' },
  compost: { label: 'Compost', curbsideRecycling: false, description: 'A sourced local guide routes this item to compost/organics collection.' },
  general_waste: { label: 'General waste', curbsideRecycling: false, description: 'Garbage: not recycling, compost, retail drop-off or specialist collection.' },
  retail_drop_off: { label: 'Retail drop-off', curbsideRecycling: false, description: 'Take clean material to a retail/store drop-off (e.g. grocery film collection); not curbside.' },
  specialist_collection: { label: 'Specialist collection', curbsideRecycling: false, description: 'Household hazardous waste, special-item, transfer-station or scheduled collection.' },
  check_local_rules: { label: 'Check local rules', curbsideRecycling: false, description: 'No sourced route decides this item here; the local program list wins. Never a recycling claim.' },
  unknown: { label: 'Unknown', curbsideRecycling: false, description: 'Material unknown, so no route can be given yet.' },
};

export type DisposalJurisdiction = 'seattle' | 'bellevue' | 'portland' | 'king-county';

/** Inherent, location-independent material recyclability. */
export type MaterialRecyclability =
  | 'commonly_recyclable' | 'limited_recyclability' | 'compostable'
  | 'specialist_only' | 'not_recyclable' | 'unknown';

/** Curbside eligibility of this item, as presented, here. */
export type LocalEligibility =
  | 'accepted_curbside' | 'not_accepted_curbside' | 'unconfirmed' | 'unknown';

export type DisposalUncertainty =
  | 'material_unknown' | 'condition_unknown' | 'condition_contradictory'
  | 'description_contradictory' | 'material_item_mismatch'
  | 'ambiguous_item_name' | 'size_unknown' | 'preparation_unknown'
  | 'jurisdiction_unknown' | 'specialist_unconfirmed' | 'form_unknown';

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
  /** Structured size evidence; see DisposalDimensions. */
  dimensions?: DisposalDimensions | null;
}

/**
 * Structured physical-size evidence (review 2026-12-30).
 * Exact fields are measured/stated dimensions; threshold
 * fields are what a clarification tap actually establishes
 * ("at least 2x2", "longest side under 2 ft") without
 * inventing an exact measurement. Rules validate against
 * these numbers, not against the presence of a dimension
 * word in free text. Weight rides along because the sourced
 * scrap-metal limits pair a size with a weight.
 */
export interface DisposalDimensions {
  width_in?: number | null;
  height_in?: number | null;
  longest_in?: number | null;
  width_at_least_in?: number | null;
  width_under_in?: number | null;
  both_sides_at_least_in?: number | null;
  min_side_under_in?: number | null;
  longest_under_in?: number | null;
  longest_at_least_in?: number | null;
  weight_lb?: number | null;
  weight_under_lb?: number | null;
  weight_at_least_lb?: number | null;
}

const DIMENSION_FIELDS = [
  'width_in', 'height_in', 'longest_in', 'width_at_least_in',
  'width_under_in', 'both_sides_at_least_in', 'min_side_under_in',
  'longest_under_in', 'longest_at_least_in', 'weight_lb',
  'weight_under_lb', 'weight_at_least_lb',
] as const;

export function parseDisposalDimensions(v: unknown): DisposalDimensions | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const out: DisposalDimensions = {};
  for (const field of DIMENSION_FIELDS) {
    const x = o[field];
    if (typeof x === 'number' && Number.isFinite(x) && x > 0 && x <= 1000) {
      out[field] = x;
    }
  }
  return Object.keys(out).length ? out : null;
}

/** Canonical disposal input persisted with the scan (migration
 * 0020) so fresh, reopened and location-refined assessments all
 * recompute from the same observations. Place/jurisdiction are
 * deliberately excluded: place stays in the browser. */
export interface CanonicalDisposalInput {
  physical_material: string | null;
  contamination: MaterialCondition | null;
  item: string | null;
  packaging_type: string | null;
  /** User-confirmed structured size, when a size question was
   *  answered. Optional: older stored inputs omit it. */
  dimensions?: DisposalDimensions | null;
}
export function parseCanonicalDisposalInput(v: unknown): CanonicalDisposalInput | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const str = (x: unknown) => typeof x === 'string' && x.trim() ? x.slice(0, 300) : null;
  return {
    physical_material: str(o.physical_material),
    contamination: parseMaterialConditionValue(o.contamination),
    item: str(o.item),
    packaging_type: str(o.packaging_type),
    dimensions: parseDisposalDimensions(o.dimensions),
  };
}
export function assessCanonicalDisposal(
  input: CanonicalDisposalInput,
  place?: string | null,
  jurisdiction?: DisposalJurisdiction | null,
): DisposalAssessment {
  return assessDisposal(input.physical_material, input.contamination, {
    item: input.item, packagingType: input.packaging_type, place,
    jurisdiction: jurisdiction ?? undefined,
    dimensions: input.dimensions ?? null,
  });
}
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

export interface DisposalAssessment {
  physical_material: string | null;
  contamination: MaterialCondition | null;
  /** Inherent material recyclability; does not change with place. */
  material_recyclability: MaterialRecyclability;
  /** Curbside eligibility here, as presented; changes with place. */
  local_eligibility: LocalEligibility;
  /** Resolved sourced jurisdiction, or null when none is known. */
  jurisdiction: DisposalJurisdiction | null;
  recyclable: boolean | null;
  disposal_recommendation: DisposalRecommendation;
  local_acceptance: 'varies_by_program' | 'not_applicable';
  disposal_note: string;
  /** Preparation needed before the route applies (empty/rinse/…). */
  preparation_required: string[];
  uncertainties: DisposalUncertainty[];
  /** Registry rule that produced this assessment. */
  rule_id: string;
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

// ---------------------------------------------------------------------------
// Feature extraction: negation, hedging, contradiction, mismatch.
// Item names are free text (product names / model output), so a
// keyword match alone is not evidence: "not a battery",
// "battery-free", "glass-look plastic jar" and "totally empty
// but still pressurised" must not route as their keywords.
// ---------------------------------------------------------------------------

interface Features {
  physical: string | null;
  mat: string;
  /** Item+packaging text with negated claims removed. */
  text: string;
  rawText: string;
  packaging: string;
  condition: MaterialCondition | null;
  jurisdiction: DisposalJurisdiction | null;
  source: { label: string; publisher: string } | null;
  uncertainties: Set<DisposalUncertainty>;
  hedged: boolean;
  mismatch: boolean;
  ambiguous: boolean;
  contradictory: boolean;
  soiledStated: boolean;
  cleanStated: boolean;
  /** User answered the clarification: clean and dry now. */
  userConfirmedClean: boolean;
  /** Structured size evidence (context, else parsed text). */
  dimensions: DisposalDimensions;
}

const NEGATED_NOUNS =
  'batter(?:y|ies)|fluorescent|electronics?|propane|sharps?|needles?|syringes?|appliances?|compostable|biodegradable|glass|plastic|cardboard|metal|ceramic|aerosol';

/**
 * Parse stated dimensions from item text into the same
 * structured shape clarification answers produce, so rules
 * validate numbers ("1 inch" must not satisfy a 2x2 minimum
 * just because a dimension word is present). Explicit
 * structured context dimensions win over text: a user answer
 * supersedes the scan's older wording.
 */
export function dimensionsFromText(text: string): DisposalDimensions {
  const d: DisposalDimensions = {};
  const pair = text.match(/\b(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*(?:inches|inch|in\.?)?\b/);
  if (pair) {
    d.width_in = parseFloat(pair[1]);
    d.height_in = parseFloat(pair[2]);
    d.longest_in = Math.max(d.width_in, d.height_in);
  }
  if (/\b2x2\s*(?:inches\s+)?or\s+larger\b|\b2 by 2 inches or larger\b/.test(text)) {
    d.both_sides_at_least_in = 2;
  }
  if (/\bsmaller than 2x2\b/.test(text)) d.min_side_under_in = 2;
  const under = text.match(/\b(?:under|less than|smaller than)\s+(\d+(?:\.\d+)?)\s*(inches|inch|in\.?|ft|feet)\b/);
  if (under) {
    const inches = parseFloat(under[1]) * (/ft|feet/.test(under[2]) ? 12 : 1);
    d.longest_under_in = inches;
    if (inches === 3) d.width_under_in = 3;
  }
  const atLeast = text.match(/\b(\d+(?:\.\d+)?)\s*(inches|inch|in\.?|ft|feet)\s+or\s+(?:larger|wider|bigger|longer)\b/);
  if (atLeast) {
    const inches = parseFloat(atLeast[1]) * (/ft|feet/.test(atLeast[2]) ? 12 : 1);
    d.width_at_least_in = inches;
    if (inches >= 24) d.longest_at_least_in = inches;
  }
  const over = text.match(/\b(?:over|more than|larger than|bigger than)\s+(\d+(?:\.\d+)?)\s*(inches|inch|in\.?|ft|feet)\b/);
  if (over) {
    d.longest_at_least_in = parseFloat(over[1]) * (/ft|feet/.test(over[2]) ? 12 : 1);
  }
  const weightUnder = text.match(/\b(?:under|less than)\s+(?:\d+(?:\.\d+)?\s*(?:in\.?|ft|feet)\s+(?:and|\/)\s*)?(\d+(?:\.\d+)?)\s*lbs?\b/)
    || text.match(/\b(\d+(?:\.\d+)?)\s*lbs?\b/);
  // "under 2 ft/60 lbs" / "under 18 in and 10 lbs": the under
  // covers both numbers. A bare weight is exact evidence.
  if (/\bunder\b[^.]*\blbs?\b/.test(text) && weightUnder) {
    d.weight_under_lb = parseFloat(weightUnder[1]);
  } else if (weightUnder) {
    d.weight_lb = parseFloat(weightUnder[1]);
  }
  if (!pair) {
    // Threshold phrases ("under 2 ft") already recorded their
    // bound; strip them so their number is not also read as an
    // exact dimension, while a separate exact size still is
    // ("under 3 inches, 4 inches wide" stays contradictory).
    const exactText = text
      .replace(/\b(?:under|less than|smaller than|over|more than|larger than|bigger than)\s+\d+(?:\.\d+)?\s*(?:inches|inch|in\.?|ft|feet)\b/g, ' ')
      .replace(/\b\d+(?:\.\d+)?\s*(?:inches|inch|in\.?|ft|feet)\s+or\s+(?:larger|wider|bigger|longer)\b/g, ' ');
    const singles = [
      ...[...exactText.matchAll(/\b(\d+(?:\.\d+)?)\s*(?:inches|inch|in\.|")\b/g)]
        .map((m) => parseFloat(m[1])),
      ...[...exactText.matchAll(/\b(\d+(?:\.\d+)?)\s*cm\b/g)]
        .map((m) => parseFloat(m[1]) / 2.54),
      ...[...exactText.matchAll(/\b(\d+(?:\.\d+)?)\s*(?:ft|feet)\b/g)]
        .map((m) => parseFloat(m[1]) * 12),
    ];
    if (singles.length && d.width_in === undefined) {
      d.width_in = singles[0];
      d.longest_in = Math.max(...singles);
      // Sizes on both sides of the 3-inch lid threshold are
      // contradictory evidence, not a pass.
      if (Math.min(...singles) < 3 && Math.max(...singles) >= 3
        && d.width_under_in === undefined && d.width_at_least_in === undefined) {
        d.width_under_in = 3;
        d.width_at_least_in = 3;
      }
    }
  }
  return d;
}

function extractFeatures(
  material: string | null,
  condition: MaterialCondition | null,
  context: DisposalContext,
): Features {
  const physical = material && material !== 'unknown' ? material : null;
  const mat = (physical || '').toLowerCase();
  const item = (context.item || '').trim().toLowerCase();
  const packaging = (context.packagingType || '').trim().toLowerCase();
  const rawText = `${item} ${packaging}`.trim();
  const jurisdiction = resolveJurisdiction(context);
  const uncertainties = new Set<DisposalUncertainty>();
  if (!physical) uncertainties.add('material_unknown');
  if (condition === null || condition === 'unknown') uncertainties.add('condition_unknown');
  if (!jurisdiction) uncertainties.add('jurisdiction_unknown');

  // Remove negated claims ("not a battery", "no glass",
  // "battery-free", "non-compostable") so keyword rules only
  // see affirmed terms. "no food left" / "no shiny coating" /
  // "no lid" are preparation evidence and are NOT removed:
  // only the nouns above are.
  const text = rawText
    .replace(new RegExp(`\\b(?:not|no|never|without)\\s+(?:a\\s+|an\\s+|the\\s+)?(?:${NEGATED_NOUNS})\\b`, 'g'), ' ')
    .replace(new RegExp(`\\b(?:${NEGATED_NOUNS})-free\\b`, 'g'), ' ')
    .replace(/\bnon-(?:compostable|recyclable|biodegradable)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();

  // A clarification answer ("user confirmed …", written only by
  // applyDisposalClarificationAnswer) is first-hand current
  // evidence and supersedes the scan's older descriptive words:
  // it clears hedging/look-alike ambiguity and the stated
  // condition it replaces. It never overrides a hazard named in
  // the item — the specialist rules still read the full text.
  const userConfirmedMaterial = /\buser confirmed material:/.test(rawText);
  const userConfirmedClean = /\buser confirmed clean and dry\b/.test(rawText);
  const userConfirmedDirty = /\buser confirmed dirty or wet\b/.test(rawText);
  const hedged = !userConfirmedMaterial
    && /\b(possible|possibly|maybe|might be|may be|looks like|appears to be|probably|uncertain|unidentified)\b/.test(rawText);
  const ambiguous = !userConfirmedMaterial && (
    /\b(fake|imitation|faux|look-alike|lookalike)\b|\b\w+-look(?:ing)?\b|\brecyclable-looking\b/.test(rawText)
    || (/\bglass\b/.test(text) && !/\b(bottles?|jars?|drinking|window|broken|pane)\b/.test(text) && !/glass/.test(mat)));
  if (ambiguous) uncertainties.add('ambiguous_item_name');

  const soiledStated = userConfirmedDirty
    || (!userConfirmedClean
      && /\bfood-soiled\b|\bgreasy\b|\bdirty\b|\bfood residue\b|\bnot (rinsed|cleaned|empty)\b|\bliquid inside\b|\bsoaked\b|\bwet\b/.test(text));
  const cleanStated = userConfirmedClean
    || (!userConfirmedDirty
      && /\bclean\b|\brinsed\b|\bempty clean dry\b|\bno residue\b/.test(text));
  let contradictory = false;
  if (condition === 'clean' && soiledStated) contradictory = true;
  if (condition === 'contaminated' && cleanStated && !soiledStated
    && !/\bpizza\b/.test(text)) contradictory = true;
  if (/\b(totally|completely) empty\b|\bemptied\b/.test(text)
    && /\bpressuri[sz]ed\b|\bhissing\b|\bstill full\b|\bnot empty\b|\bhalf[- ]full\b/.test(rawText)) contradictory = true;
  if (/\bempty\b/.test(text) && /\bfood left\b/.test(text) && !/\bno food left\b/.test(text)) contradictory = true;
  if (/\bcompostable\b/.test(rawText) && /\bnot compostable\b|\bnon-compostable\b/.test(rawText)) contradictory = true;
  if (contradictory) {
    uncertainties.add('description_contradictory');
    if (condition === 'clean' || condition === 'contaminated') {
      uncertainties.add('condition_contradictory');
    }
  }

  // Explicit material in the item name vs the stated physical
  // material ("glass" material, "plastic bottle" item). Mixed
  // materials and specialist contents (oil in a plastic jug)
  // are not mismatches; safety rules run before this is used.
  const family = (s: string): string | null => {
    if (/bioplastic|compostable/.test(s)) return 'bioplastic';
    if (/polystyrene|foam|styrofoam/.test(s)) return 'foam';
    if (/ceramic/.test(s)) return 'ceramic';
    if (/glass/.test(s)) return 'glass';
    if (/plastic|pet\b|hdpe|ldpe|polypropylene|film/.test(s)) return 'plastic';
    if (/cardboard|paper|tetra|poly-coated|lined carton/.test(s)) return 'fibrous';
    if (/alumin|steel|tin\b|metal|iron|copper/.test(s)) return 'metal';
    if (/rubber/.test(s)) return 'rubber';
    if (/wood/.test(s)) return 'wood';
    return null;
  };
  const itemMaterial = text.match(
    /\b(glass|plastic|cardboard|paper|metal|aluminum|aluminium|steel|tin|ceramic|foam|rubber|wooden|wood)\s+(bottles?|jars?|cans?|box(?:es)?|bags?|containers?|cups?|tubs?|jugs?|trays?|mugs?|lids?|caps?|plates?|hoses?)\b/,
  );
  const matFamily = family(mat);
  const itemFamily = itemMaterial ? family(itemMaterial[1]) : null;
  const mismatch = Boolean(
    physical && matFamily && itemFamily && matFamily !== itemFamily
    && !/mixed/.test(mat) && !userConfirmedMaterial,
  );
  if (mismatch) uncertainties.add('material_item_mismatch');

  return {
    physical, mat, text, rawText, packaging, condition, jurisdiction,
    source: jurisdiction ? JURISDICTION_SOURCE[jurisdiction] : null,
    uncertainties, hedged, mismatch, ambiguous, contradictory,
    soiledStated, cleanStated, userConfirmedClean,
    dimensions: parseDisposalDimensions(context.dimensions)
      ?? dimensionsFromText(text),
  };
}

/** Inherent recyclability from material (+ film/foam form),
 *  independent of jurisdiction and condition. */
function materialRecyclability(f: Features): MaterialRecyclability {
  const { mat, text } = f;
  if (!f.physical) return 'unknown';
  if (/batter|fluorescent|electronics|chemical|sharps|appliance|motor oil|cooking oil|propane/.test(mat)) {
    return 'specialist_only';
  }
  if (/bioplastic|compostable/.test(mat)) return 'compostable';
  if (mat === 'trash' || /ceramic|rubber/.test(mat)) return 'not_recyclable';
  if (/mixed/.test(mat)) return 'unknown';
  if (/polystyrene|foam|styrofoam|plastic film|film|tetra|poly-coated|lined carton/.test(mat)
    || /\bplastic bags?\b|\bplastic wrap\b/.test(text)) {
    return 'limited_recyclability';
  }
  if (/glass|alumin|steel|tin|metal|paper|cardboard|plastic|pet|hdpe|ldpe|polypropylene/.test(mat)) {
    return 'commonly_recyclable';
  }
  return 'unknown';
}

// ---------------------------------------------------------------------------
// Rule registry
// ---------------------------------------------------------------------------

interface Decision {
  route: DisposalRecommendation;
  recyclable: boolean | null;
  note: string;
  preparation?: string[];
  uncertainties?: DisposalUncertainty[];
}

interface RuleContext extends Features {
  has: (re: RegExp) => boolean;
  matHas: (re: RegExp) => boolean;
  local: (note: string) => string;
  check: (recyclable: boolean | null, note: string, extra?: Partial<Decision>) => Decision;
  recycle: (note: string, preparation?: string[]) => Decision;
}

interface DisposalRule {
  id: string;
  summary: string;
  apply: (c: RuleContext) => Decision | null;
}

const rule = (id: string, summary: string, apply: DisposalRule['apply']): DisposalRule =>
  ({ id, summary, apply });

export const DISPOSAL_RULES: DisposalRule[] = [
  rule('bagged-recyclables',
    'Bagged recyclables are rejected as presented; unbagging is the fix.',
    (c) => c.has(/recyclables?\b.*\b(inside|in)\b.*\bbag\b|\bbagged recyclables?\b/)
      ? c.check(false, c.local('Do not bag recyclables — empty them loose into the recycling container.'),
        { preparation: ['Empty the bag loose into the recycling container'] })
      : null),

  rule('specialist-hazardous',
    'Batteries, fluorescents, electronics, propane, sharps, appliances, chemicals/oils: specialist in every jurisdiction, any condition. Hedged identification still routes specialist (safe side) with an uncertainty flag.',
    (c) => {
      const specialist =
        c.matHas(/batter|fluorescent|electronics|chemical|sharps|appliance|motor oil|cooking oil/)
        || c.has(/\bbatter(y|ies)\b|\bfluorescent\b|\belectronics?\b|\btelevision\b|\btv\b|\bcomputer\b|\bmonitor\b|\bpropane\b|\bsharps?\b|\bneedles?\b|\bsyringes?\b|\bappliances?\b|\blarge furniture\b|\bhousehold hazardous\b|\bhazardous (products?|waste)\b|\bhousehold cleaners?\b|\bcleaners?\/chemicals\b|\bmotor oil\b|\bcooking oil\b/);
      if (!specialist) return null;
      return {
        route: 'specialist_collection', recyclable: false,
        note: 'Specialist collection — do not put this in recycling or general waste. '
          + (c.source
            ? `${c.source.label} guide (${c.source.publisher}) routes this to a special-item / household hazardous waste collection; check its instructions for drop-off or beside-bin placement.`
            : 'Use your local household hazardous waste or special-item collection; check your city instructions for drop-off.'),
        uncertainties: c.hedged ? ['specialist_unconfirmed'] : undefined,
      };
    }),

  rule('uncertain-specialist',
    'Possibly-hazardous but unconfirmed (unknown chemical/oil/paint residue, unidentified bulb): never recycling or general waste until confirmed.',
    (c) => {
      if (c.has(/\bpaint cans?\b/) && c.has(/\bpaint (left|remaining|inside)\b|\bnot empty\b|\bhalf[- ]full\b/)) {
        return {
          route: 'specialist_collection', recyclable: false,
          note: 'A paint can with paint remaining goes to household hazardous waste / specialist collection, not recycling or general waste.',
        };
      }
      if (c.has(/\b(unknown|unidentified|unlabelled|unlabeled) (chemical|liquid|substance|oil)\b|\bchemical (bottle|container)\b/)
        || (c.hedged && c.has(/\b(batter(y|ies)|fluorescent|propane|sharps?|electronics?)\b/))) {
        return c.check(false,
          'This may need household hazardous waste / specialist collection — confirm what it is before using recycling or general waste.',
          { uncertainties: ['specialist_unconfirmed'] });
      }
      if (c.has(/\blight bulbs?\b/) && !c.has(/\bfluorescent\b/)) {
        return c.check(false,
          'Bulb type decides the route: fluorescent bulbs are specialist collection; check the bulb type and your city list.',
          { uncertainties: ['specialist_unconfirmed', 'ambiguous_item_name'] });
      }
      return null;
    }),

  rule('bellevue-oversize',
    'Bellevue: rigid items over 2 ft need scheduled pickup/drop-off.',
    (c) => c.jurisdiction === 'bellevue'
      && ((c.dimensions.longest_at_least_in ?? 0) > 24
        || (c.dimensions.longest_in ?? 0) > 24
        || c.has(/\b(over|bigger than|more than|larger than) 2 ?(ft|feet)\b|\b5-gallon\b.*\bbucket\b/))
      ? { route: 'specialist_collection', recyclable: false, note: c.local('items bigger than 2 ft need a scheduled pickup or drop-off centre, not the recycling container.') }
      : null),

  rule('aerosol',
    'Aerosol cans: pressurised unless totally empty is affirmed and uncontradicted; Portland recycles totally-empty cans, elsewhere unconfirmed. "Not empty"/"not emptied"/hissing never counts as empty.',
    (c) => {
      if (!c.has(/\baerosol\b/) && !c.matHas(/aerosol/)) return null;
      const emptied = /\b(totally|completely) empty\b|\bemptied\b/.test(c.text)
        && !/\bnot (totally |completely )?(empty|emptied)\b|\bpressuri[sz]ed\b|\bhissing\b|\bstill full\b|\bhalf[- ]full\b/.test(c.rawText);
      if (emptied && c.condition === 'contaminated') {
        return {
          route: 'specialist_collection', recyclable: false,
          note: 'An aerosol can with chemical residue is household hazardous waste / specialist collection, even if emptied of pressure.',
          uncertainties: ['specialist_unconfirmed'],
        };
      }
      if (emptied && c.jurisdiction === 'portland') {
        return c.recycle('aerosol cans go in the recycling cart only if totally empty.');
      }
      if (emptied) {
        return c.check(null,
          c.local('an emptied aerosol can may be scrap-metal recycling or garbage depending on the program — it is not confirmed curbside recycling here.'));
      }
      return {
        route: 'specialist_collection', recyclable: false,
        note: 'Aerosol cans that are not totally empty are pressurised: use household hazardous waste / specialist collection, never recycling or general waste. Check your city instructions.',
        uncertainties: c.has(/\bempty\b/) ? ['preparation_unknown'] : undefined,
      };
    }),

  rule('material-item-mismatch',
    'Item name states a different material than the physical material: contradictory evidence, fail safe (safety rules above already ran).',
    (c) => c.mismatch
      ? c.check(null,
        'The item description and the identified material disagree, so no route can be confirmed. Check what it is made of, then check your city list.')
      : null),

  rule('ambiguous-name',
    'Fake/look-alike material claims ("glass-look", "imitation cardboard"): the name is not material evidence.',
    (c) => c.ambiguous && c.has(/\b(fake|imitation|faux|look-alike|lookalike)\b|\b\w+-look(?:ing)?\b/)
      ? c.check(null,
        'This name describes a look, not a confirmed material, so curbside acceptance cannot be confirmed from it.')
      : null),

  rule('biodegradable-claim',
    '"Biodegradable" is general waste in Portland, unconfirmed elsewhere; never recycling. A certified-compostable claim is handled by the compostable rule.',
    (c) => {
      if (!c.has(/\bbiodegradable\b/)) return null;
      if (c.has(/compostable-certified|certified compostable/)
        && !/\bnot compostable\b/.test(c.rawText)) return null;
      if (c.jurisdiction === 'portland') {
        return { route: 'general_waste', recyclable: false, note: c.local('items labelled "biodegradable" go in the garbage.') };
      }
      return c.check(false, 'A "biodegradable" label does not make an item recyclable or compostable.');
    }),

  rule('compostable-claim',
    'Only approved "Compostable"-labelled packaging has a sourced compost route (Seattle). Elsewhere unconfirmed; mixed/unknown condition blocks even Seattle.',
    (c) => {
      const labelled = c.has(/\bcompostable\b/) || c.matHas(/bioplastic|compostable/);
      if (!labelled) return null;
      if (c.jurisdiction === 'portland' && c.has(/\bto-go\b/)) return null; // general-form rule
      if (/\bnot compostable\b|\bnon-compostable\b/.test(c.rawText)) {
        return c.check(false, 'This item is stated not compostable, so it has no compost route; it is not curbside recycling either.');
      }
      if (c.jurisdiction === 'seattle' && c.has(/\bcompostable\b/)
        && (c.condition === 'clean' || c.condition === 'contaminated')) {
        return { route: 'compost', recyclable: false, note: c.local('approved compostable packaging that says "Compostable" goes in compost, not recycling.') };
      }
      return c.check(false,
        'Compostable/bioplastic packaging is not curbside recycling; compost it only where your program accepts labelled compostable packaging, otherwise general waste.');
    }),

  rule('shredded-paper',
    'Shredded paper: compost in Seattle, excluded from the cart in Portland, no sourced route elsewhere.',
    (c) => {
      if (!c.has(/\bshredded paper\b/)) return null;
      if (c.jurisdiction === 'seattle' && c.condition !== 'mixed_materials') {
        return { route: 'compost', recyclable: false, note: c.local('shredded paper goes in compost, not recycling.') };
      }
      return c.check(false, c.local('shredded paper must not go in recycling.'));
    }),

  rule('portland-empty-pizza-box',
    'Portland exception: empty pizza delivery box, grease OK, no food left. Food left, food-soiled, or unknown/mixed condition blocks it.',
    (c) => {
      if (c.jurisdiction !== 'portland' || !c.has(/\bpizza\b/)) return null;
      const emptyAffirmed = c.has(/\bempty\b/)
        && !(/\bfood left\b/.test(c.text) && !/\bno food left\b/.test(c.text))
        && !c.has(/\bfood-soiled\b/);
      if (!emptyAffirmed) return null;
      if (c.condition === 'unknown' || c.condition === null || c.condition === 'mixed_materials') {
        return c.check(null, c.local('empty pizza delivery boxes go in the recycling cart only when no food is left — the condition here is not confirmed.'),
          { uncertainties: ['condition_unknown'] });
      }
      return c.recycle('empty pizza delivery boxes go in the recycling cart, grease on the cardboard included.');
    }),

  rule('food-organics',
    'Food itself (scraps, peels, spoiled/leftover food, produce residue): compost in Seattle/King County/Portland, never garbage there; unconfirmed elsewhere. Packaging named with food is not food.',
    (c) => {
      const packaged = c.has(/\bfood (containers?|bags?|wrappers?|packaging|boxes?|cans?|jars?|bottles?)\b|\bpackaged food\b/)
        || ['bag','wrapper','container','box','can','jar','bottle','carton'].includes(c.packaging);
      const food = c.has(/\bfood (scraps?|waste|leftovers?)\b|\b(vegetable|fruit|produce) (scraps?|peels?|residue|waste)\b|\b(banana|orange|apple|potato) peels?\b|\borganic (food )?waste\b|\bspoiled food\b|\brotten (food|produce|pepper|fruit|vegetables?)\b|\bfood crackers?\b|\bpineapple crown\b|\bdiscarded produce\b/)
        || (/\b(raw potato|rotten pepper|fruit or vegetable)\b/.test(c.text) && !packaged);
      if (!food || packaged || c.condition === 'mixed_materials'
        || c.has(/\bchemical|pet waste|diapers?\b/)) return null;
      if (c.jurisdiction === 'seattle' || c.jurisdiction === 'king-county' || c.jurisdiction === 'portland') {
        return { route: 'compost', recyclable: false,
          note: c.local('food scraps go in compost/food-and-yard waste, not garbage or recycling. Remove packaging and stickers first.'),
          preparation: ['Remove packaging and stickers'] };
      }
      return c.check(false, 'Food scraps are not recycling; compost them where your program accepts food waste, otherwise check your city list.');
    }),

  rule('food-soiled-fibrous',
    'Food-soiled paper/cardboard: compost where the guide says so (Seattle/Portland/King County), check-local in Bellevue or with no jurisdiction (compost vs general waste is a local decision), never recycling. Shiny/coated or mixed-material fibrous is not compost.',
    (c) => {
      const fibrous = c.matHas(/cardboard|paper/)
        || c.has(/\bpizza box\b|\bnapkins?\b|\bpaper towels?\b|\bcoffee filters?\b|\btea bags?\b|\bpaper plates?\b/);
      const towelOrNapkin = c.has(/\bnapkins?\b|\bpaper towels?\b/);
      const soiled = towelOrNapkin || c.has(/\bfood wrappers?\b/)
        || (!c.userConfirmedClean
          && (c.condition === 'contaminated' || c.soiledStated || c.has(/\bused\b/)));
      if (!fibrous || !soiled) return null;
      const shinyOrCoated = c.matHas(/poly-coated|coated/)
        || (c.has(/\bshiny\b|\bcoated\b/) && !c.has(/\bno shiny\b/));
      if (shinyOrCoated || c.condition === 'mixed_materials') {
        return c.check(false,
          'Shiny/coated or mixed-material paper/cardboard is not confirmed compost or recycling; check your city list.');
      }
      if (c.jurisdiction === 'bellevue') {
        return c.check(false, c.local('all materials must be clean, empty and dry — food-soiled paper/cardboard must not go in recycling as presented.'));
      }
      if (c.jurisdiction) {
        return { route: 'compost', recyclable: false, note: c.local('food-soiled paper/cardboard and paper towels/napkins must not go in recycling; they go in compost.') };
      }
      return c.check(false,
        'Food-soiled paper/cardboard must not go in recycling. It goes in compost where your program accepts it, otherwise general waste — that choice is local, so check your city list.');
    }),

  rule('plastic-film-bags-wrap',
    'Plastic film/bags/wrap: clean dry film is retail drop-off in Seattle/King County (Seattle Housing Authority / King County guide), general waste in Portland; dirty film is not retail drop-off; unconfirmed elsewhere.',
    (c) => {
      const filmBagWrap = c.matHas(/plastic film|film/)
        || c.has(/\bplastic bags?\b|\bzipper bags?\b|\bfilm\b|\bfrozen food bags?\b|\bstretchy plastic\b|\bplastic wrap\b|\bflexible plastic (bags?|film)\b/)
        || (c.packaging === 'bag' && c.matHas(/plastic|hdpe|ldpe|film|mixed/));
      if (!filmBagWrap || c.packaging === 'wrapper') return null;
      if (c.has(/\bfrozen food bags?\b/) && (c.jurisdiction === 'seattle' || c.jurisdiction === 'king-county' || c.jurisdiction === 'portland')) {
        return { route: 'general_waste', recyclable: false, note: c.local('frozen food bags are not eligible retail film or curbside recycling; they go in the garbage.') };
      }
      if (c.jurisdiction === 'seattle' || c.jurisdiction === 'king-county') {
        if (c.condition === 'clean' && !c.soiledStated) {
          return { route: 'retail_drop_off', recyclable: false, note: c.local('plastic bags and wrap are not curbside recycling — bring clean, dry film to a retail drop-off such as a grocery store; otherwise garbage.') };
        }
        if (c.condition === 'contaminated' || c.soiledStated) {
          return { route: 'general_waste', recyclable: false, note: c.local('dirty plastic film is not retail drop-off or curbside recycling; it goes in the garbage.') };
        }
        return c.check(false, c.local('only clean, dry plastic film goes to retail drop-off; unconfirmed film is not curbside recycling.'),
          { uncertainties: ['condition_unknown'] });
      }
      if (c.jurisdiction === 'portland') {
        return { route: 'general_waste', recyclable: false, note: c.local('plastic bags, wraps and film go in the garbage, not recycling.') };
      }
      return c.check(c.condition === 'clean' ? null : false,
        'Plastic bags and film are not curbside recycling; some areas have retail drop-off for clean film, otherwise general waste.');
    }),

  rule('wrappers-mailers',
    'Wrappers and padded/bubble mailers: general waste in Seattle/Portland, unconfirmed elsewhere.',
    (c) => {
      if (!c.has(/\bcandy wrappers?\b|\bbubble (envelopes?|mailers?)\b|\bpadded mailers?\b/)
        && !(c.packaging === 'wrapper' && c.matHas(/plastic|film|mixed|metallis/))) return null;
      if (c.jurisdiction === 'seattle' || c.jurisdiction === 'portland') {
        return { route: 'general_waste', recyclable: false, note: c.local('wrappers and padded/bubble mailers go in the garbage, not recycling.') };
      }
      return c.check(false, 'Wrappers and padded/bubble mailers are not curbside recycling.');
    }),

  rule('foam',
    'Foam/polystyrene: Seattle EPS blocks/forms are scheduled special-item pickup (remove tape/packing; no peanuts/oversized pieces), foam trays/containers/cups are garbage; King County foam is general waste; unconfirmed elsewhere.',
    (c) => {
      const foam = c.matHas(/polystyrene|foam|styrofoam/)
        || c.has(/\bstyrofoam\b|\bexpanded polystyrene\b|\bfoam\b|\beps\b/);
      if (!foam) return null;
      const blockForm = c.has(/\bfoam (blocks?|forms?|packing|protective packaging|packaging (inserts?|pieces?))\b|\bexpanded polystyrene\b|\bstyrofoam (blocks?|forms?|packaging)\b|\bfoam cooler\b/);
      const nonBlock = c.has(/\bfoam (trays?|containers?|cups?|plates?|peanuts?)\b|\bpacking peanuts?\b/);
      if (c.jurisdiction === 'seattle' && blockForm && !nonBlock) {
        if (c.condition === 'contaminated' || c.condition === 'mixed_materials' || c.soiledStated) {
          return c.check(false, c.local('foam blocks for special-item pickup must have tape and packing removed; dirty or mixed foam is not confirmed for pickup.'),
            { preparation: ['Remove tape and packing material'] });
        }
        return { route: 'specialist_collection', recyclable: false,
          note: c.local('expanded polystyrene foam blocks/forms go to scheduled special-item pickup, not recycling or garbage. Remove tape and packing; no packing peanuts or overly large pieces.'),
          preparation: ['Remove tape and packing material', 'Schedule special-item pickup'] };
      }
      if (c.jurisdiction === 'seattle' || c.jurisdiction === 'king-county') {
        return { route: 'general_waste', recyclable: false, note: c.local('foam trays, containers and other non-block foam go in the garbage, not recycling.') };
      }
      return c.check(null, 'Foam/polystyrene is not curbside recycling in the sourced guides.');
    }),

  rule('broken-glass',
    'Broken glass: bagged general waste in Portland, never recycling elsewhere.',
    (c) => {
      if (!c.has(/\bbroken glass\b/)) return null;
      if (c.jurisdiction === 'portland') {
        return { route: 'general_waste', recyclable: false, note: c.local('bag broken glass and put it in the garbage; no broken glass in the glass-only bin.'), preparation: ['Bag the broken glass first'] };
      }
      return c.check(false, 'Broken glass must not go in recycling; bag it and check your city garbage instructions.',
        { preparation: ['Bag the broken glass first'] });
    }),

  rule('non-container-glass-ceramics',
    'Drinking/window glass and ceramics: only bottles/jars recycle. Seattle broken dishes are general waste.',
    (c) => {
      if (!c.has(/\bdrinking glass\b|\bdrink glasses\b|\bwindow glass\b|\bceramics?\b|\bbroken dish(es)?\b|\bceramic mugs?\b/)
        && !c.matHas(/ceramic/)) return null;
      if (c.jurisdiction === 'seattle' && c.has(/\bbroken dish(es)?\b/)) {
        return { route: 'general_waste', recyclable: false, note: c.local('broken dishes go in the garbage.') };
      }
      return c.check(false, c.local('only glass bottles and jars are accepted — drinking/window glass and ceramics must not go in recycling.'));
    }),

  rule('loose-caps-lids',
    'Loose caps/lids: size + jurisdiction + clean condition decide. Missing size is unconfirmed, never recycling; a lid still on its bottle is handled by the bottle rules.',
    (c) => {
      if (!c.has(/\b(caps?|lids?)\b/)
        || c.has(/\b(cap|lid) (removed|kept|screwed|on)\b|\bwith (lid|cap)\b|\bto-go\b|\bno (lid|cap)s?\b/)) return null;
      // A lid described as removed from a container is a loose lid.
      // Structured dimensions validate the 3-inch threshold
      // numerically; contradictory threshold evidence abstains.
      const d = c.dimensions;
      const bigLid = (d.width_at_least_in ?? 0) >= 3
        || (d.width_in !== null && d.width_in !== undefined && d.width_in >= 3)
        || c.has(/\b3-inch or (larger|wider|bigger)\b/);
      const smallLid = (d.width_under_in !== null && d.width_under_in !== undefined
          && d.width_under_in <= 3)
        || (d.width_in !== null && d.width_in !== undefined && d.width_in < 3);
      if (bigLid && smallLid) {
        return c.check(null, 'The stated lid size is contradictory, so curbside acceptance cannot be confirmed.',
          { uncertainties: ['description_contradictory', 'size_unknown'] });
      }
      if (bigLid && (c.jurisdiction === 'bellevue' || c.jurisdiction === 'king-county')) {
        if (c.condition !== 'clean' || c.soiledStated) {
          return c.check(c.condition === 'contaminated' ? false : null,
            c.local('loose lids 3 inches or wider are accepted only clean, empty and dry — the condition here is not confirmed clean.'),
            { uncertainties: ['condition_unknown'] });
        }
        return c.recycle('loose lids 3 inches or wider are accepted in recycling.');
      }
      if (c.jurisdiction === 'seattle' && c.has(/\bcaps?\b/) && !bigLid) {
        return { route: 'general_waste', recyclable: false, note: c.local('loose bottle caps go in the garbage; items must be bigger than 3 inches.') };
      }
      if (smallLid || bigLid) {
        return c.check(false, c.local('loose caps/lids of this size are not confirmed curbside recycling here.'));
      }
      return c.check(null, 'Loose caps and small lids fall through sorting equipment; size decides acceptance, and no size is stated. Keep caps on bottles only where your program allows it.',
        { uncertainties: ['size_unknown'] });
    }),

  rule('general-waste-forms',
    'Sourced general-waste forms (Portland/King County); elsewhere still never recycling.',
    (c) => {
      if (!c.has(/\bto-go (containers?|cups?)\b|\bplastic cutlery\b|\bcutlery\b|\bgarden hoses?\b|\bhoses?\b|\bdiapers?\b|\bpet waste\b|\bproduce stickers?\b|\bfrozen food box(es)?\b/)) {
        return null;
      }
      const sourced = (c.jurisdiction === 'portland'
        && c.has(/\bto-go\b|\bcutlery\b|\bhoses?\b|\bfrozen food box/))
        || (c.jurisdiction === 'king-county' && c.has(/\bdiapers?\b|\bpet waste\b|\bproduce stickers?\b/));
      if (sourced) {
        return { route: 'general_waste', recyclable: false, note: c.local('this item goes in the garbage, not recycling or compost.') };
      }
      return c.check(false, 'This item form is not curbside recycling in the sourced guides.');
    }),

  rule('unknown-material',
    'No physical material: no route can be given (safety rules above may still have fired on the item name).',
    (c) => !c.physical
      ? { route: 'unknown', recyclable: null, note: 'Material unknown, so no disposal route can be given yet.' }
      : null),

  rule('trash-material',
    'Material positively identified as trash: general waste.',
    (c) => c.mat === 'trash'
      ? { route: 'general_waste', recyclable: false, note: 'General waste — not recycling or compost.' }
      : null),

  rule('contradictory-condition',
    'Condition and description contradict each other (clean vs dirty stated, contaminated vs clean stated): fail safe, never recycle as presented.',
    (c) => {
      if (!c.uncertainties.has('condition_contradictory')) return null;
      // Soiled fibrous / film / aerosol branches above already
      // routed on the stated evidence; what reaches here is a
      // container/form whose recycling would need the clean claim.
      if (c.condition === 'clean' && c.soiledStated) {
        return c.check(false, 'The description says this is dirty/soiled even though the condition says clean, so it must not go in recycling as presented. Empty, rinse and dry it first.');
      }
      return c.check(null, 'The stated condition and description disagree, so recyclability cannot be confirmed. Empty, clean and dry it first.');
    }),

  rule('contaminated-nonfibrous',
    'Contaminated non-fibrous: Seattle dirty food containers are general waste; Bellevue requires clean/empty/dry; elsewhere rinsing may restore recycling.',
    (c) => {
      if (c.condition !== 'contaminated') return null;
      if (c.jurisdiction === 'seattle' && c.has(/\bdirty\b|\bfood\b/)) {
        return { route: 'general_waste', recyclable: false, note: c.local('dirty food containers go in the garbage.') };
      }
      if (c.jurisdiction === 'bellevue') {
        return c.check(false, c.local('all materials must be clean, empty and dry — not recyclable as presented; empty and rinse first.'),
          { preparation: ['Empty, rinse and dry it'] });
      }
      return c.check(null, 'Empty and rinse it if you can; contaminated items must not go in recycling as presented.',
        { preparation: ['Empty, rinse and dry it'] });
    }),

  rule('mixed-materials',
    'Mixed materials are not curbside recyclable as one item.',
    (c) => c.condition === 'mixed_materials' || c.matHas(/mixed plastic|mixed materials/)
      ? c.check(false, 'Mixed materials are usually not curbside recyclable as one item; separate what comes apart easily and check each part.')
      : null),

  rule('uncertain-condition',
    'Unknown/missing condition: never recycle.',
    (c) => c.condition !== 'clean'
      ? c.check(null, 'Condition is uncertain, so this cannot be confirmed recyclable. Empty, clean and dry it first.',
        { uncertainties: ['condition_unknown'] })
      : null),

  // --- Clean, positively identified forms only below. Each form
  // lists the jurisdictions whose guide accepts it; with no
  // jurisdiction known, only forms accepted in every sourced
  // guide covering them recycle, with the check-local caveat.

  rule('cartons-cups',
    'Poly-coated cartons/paper cups: Bellevue/Portland only; Seattle guide is silent on lined cartons. Portland to-go cups are general waste; cap-on cartons need preparation.',
    (c) => {
      const carton = c.matHas(/tetra|poly-coated|lined carton/) || c.packaging === 'carton'
        || c.has(/\b(coffee cups?|milk cartons?|juice cartons?|soup cartons?|food\/beverage cartons?|beverage cartons?|paper cartons?)\b/);
      if (!carton) return null;
      if (c.jurisdiction === 'bellevue') {
        return c.recycle('empty paper cups and poly-coated cartons/boxes are accepted in recycling.');
      }
      if (c.jurisdiction === 'portland' && c.has(/\bcartons?\b/) && !c.has(/\bcups?\b/)) {
        if (c.has(/\bcap (on|kept|screwed)\b|\bwith cap\b/)) {
          return c.check(false, c.local('food and beverage cartons go in the recycling cart with caps removed, empty and dry — remove the cap first.'),
            { preparation: ['Remove the cap', 'Empty and dry it'] });
        }
        return c.recycle('food and beverage cartons go in the recycling cart, caps removed, empty and dry.');
      }
      if (c.jurisdiction === 'portland') {
        return c.check(false, c.local('to-go cups are garbage; only food/beverage cartons go in the recycling cart.'));
      }
      return c.check(null, 'Carton/cup acceptance varies and is not confirmed for this place; recycle only if your program lists this exact item.');
    }),

  rule('glass-bottles-jars',
    'Clean glass bottles/jars. Portland/Bellevue/King County require lids/caps removed: lid-on is preparation-needed, not accepted as presented.',
    (c) => {
      const bottleOrJar = c.has(/\bbottles?\b|\bjars?\b/) || c.packaging === 'bottle' || c.packaging === 'jar';
      if (!c.matHas(/glass/) || !bottleOrJar) return null;
      const lidOn = c.has(/\b(lid|cap) (on|kept|screwed)\b|\bwith (lid|cap)\b/);
      if (lidOn && (c.jurisdiction === 'portland' || c.jurisdiction === 'bellevue' || c.jurisdiction === 'king-county')) {
        return c.check(false, c.local('glass bottles and jars are accepted with lids/caps removed — remove it first.'),
          { preparation: ['Remove the lid/cap', 'Empty and dry it'] });
      }
      if (c.jurisdiction === 'portland') {
        return c.recycle('glass bottles and jars go in the glass-only bin, empty and dry, with no lids or caps.');
      }
      if (c.jurisdiction === 'bellevue' || c.jurisdiction === 'king-county') {
        return c.recycle('glass bottles and jars are accepted in recycling, rinsed/empty with caps and lids removed.');
      }
      return c.recycle('Clean glass bottles and jars are commonly recyclable.',
        lidOn ? ['Check whether your program wants the lid off'] : undefined);
    }),

  rule('plastic-bottles-jugs-tubs',
    'Clean plastic bottles/jugs/tubs; King County guide here confirms bottles only.',
    (c) => {
      const plastic = c.matHas(/plastic|pet|hdpe|ldpe|polypropylene/);
      if (!plastic || !(c.has(/\bbottles?\b|\bjugs?\b|\btubs?\b/) || c.packaging === 'bottle')) return null;
      const tubOrJugOnly = !c.has(/\bbottles?\b/) && c.packaging !== 'bottle';
      // Portland tubs carry the 2x2 minimum: the rigid-forms
      // rule below validates it, so do not recycle here first.
      if (c.jurisdiction === 'portland' && c.has(/\btubs?\b/)
        && !c.has(/\bbottles?\b|\bjugs?\b/)) return null;
      if (c.jurisdiction === 'king-county' && tubOrJugOnly) {
        return c.check(null, 'The King County guide here confirms plastic bottles; tubs/jugs are not confirmed — check your hauler.');
      }
      return c.recycle(c.source
        ? 'plastic bottles, jugs and tubs are accepted in recycling, empty, clean and dry.'
        : 'Clean plastic bottles, jugs and tubs are commonly recyclable.');
    }),

  rule('rigid-plastic-forms',
    'Plastic cups/clamshells/plant pots/rigid plastic/buckets/tubs: Bellevue/Portland forms, validated against structured dimensions (Portland 2x2 minimum, Bellevue rigid under 2 ft), never mere dimension-word presence.',
    (c) => {
      const plastic = c.matHas(/plastic|pet|hdpe|ldpe|polypropylene/);
      if (!plastic || !c.has(/\bcups?\b|\bclamshells?\b|\bplant pots?\b|\brigid plastic\b|\bbuckets?\b|\btubs?\b/)) return null;
      const d = c.dimensions;
      if (c.jurisdiction === 'bellevue'
        && c.has(/\bcups?\b|\bclamshells?\b|\bplant pots?\b|\brigid plastic\b|\btubs?\b/)) {
        if (c.has(/\brigid plastic\b/)) {
          const under = (d.longest_under_in !== null && d.longest_under_in !== undefined && d.longest_under_in <= 24)
            || (d.longest_in !== null && d.longest_in !== undefined && d.longest_in < 24);
          const over = (d.longest_at_least_in ?? 0) >= 24
            || (d.longest_in !== null && d.longest_in !== undefined && d.longest_in >= 24);
          if (!under || over) {
            return c.check(over ? false : null, c.local(over
              ? 'rigid plastic 2 ft or longer is not accepted in the recycling container.'
              : 'rigid plastic is accepted smaller than 2 ft — no size is stated, so acceptance cannot be confirmed.'),
              { uncertainties: ['size_unknown'] });
          }
        }
        return c.recycle('plastic cups, tubs, clamshells, plant pots and rigid plastic under 2 ft are accepted, empty and rinsed.');
      }
      if (c.jurisdiction === 'portland' && c.has(/\bplant pots?\b|\bbuckets?\b|\btubs?\b/)) {
        const meets = (d.both_sides_at_least_in ?? 0) >= 2
          || (d.width_in !== null && d.width_in !== undefined && d.width_in >= 2
            && d.height_in !== null && d.height_in !== undefined && d.height_in >= 2);
        const tooSmall = (d.min_side_under_in !== null && d.min_side_under_in !== undefined && d.min_side_under_in <= 2)
          || (d.width_in !== null && d.width_in !== undefined && d.width_in < 2)
          || (d.height_in !== null && d.height_in !== undefined && d.height_in < 2);
        if (!meets || tooSmall) {
          return c.check(tooSmall ? false : null, c.local(tooSmall
            ? 'plastic tubs, buckets and rigid plant pots smaller than 2x2 inches are not accepted in the recycling cart.'
            : 'plastic tubs, buckets and rigid plant pots are accepted 2x2 inches or larger — no size is stated, so acceptance cannot be confirmed.'),
            { uncertainties: ['size_unknown'] });
        }
        return c.recycle('plastic tubs, buckets and rigid plant pots 2x2 inches or larger go in the recycling cart, empty and dry.');
      }
      return c.check(null, 'This rigid-plastic form is not confirmed curbside recycling for this place.');
    }),

  rule('plastic-containers',
    'Generic plastic containers: Seattle/Bellevue accept; elsewhere the accepted forms are bottles/jugs/tubs.',
    (c) => {
      const plastic = c.matHas(/plastic|pet|hdpe|ldpe|polypropylene/);
      if (!plastic || !(c.has(/\bcontainers?\b/) || c.packaging === 'container')) return null;
      if (c.jurisdiction === 'seattle' || c.jurisdiction === 'bellevue') {
        return c.recycle('plastic containers are accepted in recycling, empty, clean and dry.');
      }
      return c.check(null, 'A generic plastic container is not confirmed curbside recycling here; tubs, bottles and jugs are the accepted forms in the sourced guides.');
    }),

  rule('scrap-metal',
    'Scrap metal: Portland under 18 in and 10 lbs, Bellevue under 2 ft and 60 lbs (sourced labels); both limits must be established by structured dimensions, missing/over is unconfirmed.',
    (c) => {
      if (!c.has(/\bscrap metal\b/) && !c.matHas(/scrap metal/)) return null;
      if (c.jurisdiction === 'bellevue' || c.jurisdiction === 'portland') {
        const maxIn = c.jurisdiction === 'portland' ? 18 : 24;
        const maxLb = c.jurisdiction === 'portland' ? 10 : 60;
        const d = c.dimensions;
        const sizeUnder = (d.longest_under_in !== null && d.longest_under_in !== undefined && d.longest_under_in <= maxIn)
          || (d.longest_in !== null && d.longest_in !== undefined && d.longest_in < maxIn);
        const weightUnder = (d.weight_under_lb !== null && d.weight_under_lb !== undefined && d.weight_under_lb <= maxLb)
          || (d.weight_lb !== null && d.weight_lb !== undefined && d.weight_lb < maxLb);
        const over = (d.longest_at_least_in ?? 0) >= maxIn
          || (d.longest_in !== null && d.longest_in !== undefined && d.longest_in >= maxIn)
          || (d.weight_at_least_lb ?? 0) >= maxLb
          || (d.weight_lb !== null && d.weight_lb !== undefined && d.weight_lb >= maxLb);
        if (!sizeUnder || !weightUnder || over) {
          return c.check(over ? false : null, c.local(over
            ? `scrap metal at or over the ${maxIn} inch / ${maxLb} lb limit is not accepted in the recycling container.`
            : `clean scrap metal is accepted under ${maxIn} inches and ${maxLb} pounds — size and weight are not both stated, so acceptance cannot be confirmed.`),
            { uncertainties: ['size_unknown'] });
        }
        return c.recycle(`clean scrap metal under ${maxIn} inches and ${maxLb} pounds is accepted in recycling.`);
      }
      return c.check(null, 'Scrap metal usually needs a scrap-metal facility or local program confirmation.');
    }),

  rule('paint-cans',
    'Metal paint cans: Portland recycling when empty and dry; unknown preparation is unconfirmed (paint remaining is specialist, handled above).',
    (c) => {
      if (!c.has(/\bpaint cans?\b/)) return null;
      if (c.jurisdiction === 'portland' && c.has(/\bempty\b/)) {
        return c.recycle('metal paint cans go in the recycling cart, empty and dry.');
      }
      return c.check(null, 'Paint cans are not confirmed curbside recycling here; check household hazardous waste guidance if any paint remains.',
        { uncertainties: ['preparation_unknown', 'specialist_unconfirmed'] });
    }),

  rule('metal-cans',
    'Clean metal food/beverage cans; King County excerpt does not confirm them.',
    (c) => {
      const metalCan = (c.matHas(/alumin|steel|tin|metal/) && (c.has(/\bcans?\b/) || c.packaging === 'can'))
        || c.has(/\b(aluminum|aluminium|steel|tin|metal) (food |beverage )?cans?\b/);
      if (!metalCan) return null;
      if (c.jurisdiction === 'king-county') {
        return c.check(null, 'Metal cans are not confirmed in the King County guide excerpt used here — check your hauler.');
      }
      return c.recycle(c.source
        ? 'metal food and beverage cans are accepted in recycling, empty, clean and dry.'
        : 'Clean metal cans are commonly recyclable.');
    }),

  rule('aluminum-foil-trays',
    'Clean aluminum foil/trays/food containers: Seattle/Bellevue.',
    (c) => {
      if (!c.matHas(/alumin/) || !c.has(/\bfoil\b|\btrays?\b|\bpie tins?\b|\bfood containers?\b/)) return null;
      if (c.jurisdiction === 'seattle' || c.jurisdiction === 'bellevue') {
        return c.recycle('clean aluminum foil, trays and food containers are accepted in recycling.');
      }
      return c.check(null, 'Aluminum foil/trays are not confirmed curbside recycling for this place.');
    }),

  rule('cardboard-forms',
    'Clean flattened cardboard/paperboard boxes.',
    (c) => {
      const cardboardForm = c.has(/\bcardboard\b|\bcorrugated\b|\bpaperboard\b/)
        || (c.matHas(/cardboard/) && (c.packaging === 'box' || c.has(/\bbox(es)?\b/)));
      if (!cardboardForm || !c.matHas(/cardboard|paper/)) return null;
      return c.recycle(c.source
        ? 'flattened clean cardboard is accepted in recycling.'
        : 'Clean flattened cardboard is commonly recyclable.',
        c.has(/\bflatten/) ? undefined : ['Flatten it']);
    }),

  rule('paper-forms',
    'Clean dry newspaper/magazines/mail/office paper; King County excerpt does not confirm paper forms.',
    (c) => {
      const paperForm = c.has(/\bnewspapers?\b|\bmagazines?\b|\boffice paper\b|\bcolored paper\b|\bcatalogues?\b|\bcatalogs?\b|\bmail\b|\bphone books?\b|\bnewsprint\b|\bpaperboard\b|\badvertising supplements?\b/);
      if (!paperForm || !c.matHas(/paper|cardboard/)) return null;
      if (c.jurisdiction === 'king-county') {
        return c.check(null, 'Paper forms are not confirmed in the King County guide excerpt used here — check your hauler.');
      }
      return c.recycle(c.source
        ? 'clean dry paper of this form is accepted in recycling.'
        : 'Clean dry newspaper, magazines, mail and office paper are commonly recyclable.');
    }),

  rule('unsupported-clean-form',
    'Clean but unsupported/uncertain item form: fail safe.',
    (c) => c.check(null,
      `Clean ${c.physical} alone does not confirm curbside acceptance — the item form matters.`,
      { uncertainties: ['form_unknown'] })),
];

export function assessDisposal(
  material: string | null,
  condition: MaterialCondition | null,
  context: DisposalContext = {},
): DisposalAssessment {
  const f = extractFeatures(material, condition, context);
  const ctx: RuleContext = {
    ...f,
    has: (re) => re.test(f.text),
    matHas: (re) => re.test(f.mat),
    local: (note) => (f.source ? `${f.source.label} guide (${f.source.publisher}): ${note}` : note),
    check: (recyclable, note, extra) => ({
      route: 'check_local_rules', recyclable, note: `${note} ${VARIES}`, ...extra,
    }),
    recycle: (note, preparation) => ({
      route: 'recycle', recyclable: true,
      note: f.source ? `${f.source.label} guide (${f.source.publisher}): ${note}` : `${note} ${VARIES}`,
      preparation,
    }),
  };

  for (const r of DISPOSAL_RULES) {
    const d = r.apply(ctx);
    if (!d) continue;
    const uncertainties = new Set<DisposalUncertainty>([
      ...f.uncertainties, ...(d.uncertainties ?? []),
    ]);
    // A sourced jurisdiction decision is not jurisdiction-uncertain.
    if (f.jurisdiction) uncertainties.delete('jurisdiction_unknown');
    const localEligibility: LocalEligibility =
      d.route === 'recycle'
        ? (f.jurisdiction ? 'accepted_curbside' : 'unconfirmed')
        : d.route === 'check_local_rules' ? 'unconfirmed'
        : d.route === 'unknown' ? 'unknown'
        : 'not_accepted_curbside';
    return {
      physical_material: f.physical,
      contamination: condition,
      material_recyclability: materialRecyclability(f),
      local_eligibility: localEligibility,
      jurisdiction: f.jurisdiction,
      recyclable: d.recyclable,
      disposal_recommendation: d.route,
      local_acceptance: d.route === 'general_waste' || d.route === 'unknown'
        ? 'not_applicable' : 'varies_by_program',
      disposal_note: d.note,
      preparation_required: d.preparation ?? [],
      uncertainties: [...uncertainties],
      rule_id: r.id,
    };
  }
  // Unreachable: the last registry rule always decides.
  throw new Error('disposal rule registry exhausted without a decision');
}

/**
 * Whether the material recycling CO2e potential may count as a
 * saving for this item here. The potential figure is a
 * material-based hypothetical (stable across places); it only
 * counts when local eligibility is confirmed accepted
 * (`accepted_curbside` — a sourced jurisdiction accepts this
 * item as presented), the route here is recycling, and the
 * item is actually recycled. A generic/jurisdiction-blind
 * recycle route (`local_eligibility: 'unconfirmed'`) is not
 * confirmed local acceptance, so it stays hypothetical-only,
 * as do compost/general/retail/specialist routes for a
 * recyclable material — not a saving and not "unavailable
 * because no factor exists".
 */
export function recyclingBenefitStatus(
  a: DisposalAssessment | null | undefined,
): 'countable_if_recycled' | 'hypothetical_only' | 'not_applicable' {
  if (!a) return 'not_applicable';
  if (a.disposal_recommendation === 'recycle' && a.recyclable === true
    && a.local_eligibility === 'accepted_curbside') {
    return 'countable_if_recycled';
  }
  if (a.material_recyclability === 'commonly_recyclable'
    || a.material_recyclability === 'limited_recyclability'
    || (a.disposal_recommendation === 'recycle' && a.recyclable === true)) {
    return 'hypothetical_only';
  }
  return 'not_applicable';
}

/** Recycling CO2 potential only counts when recycling is the route here. */
export function recyclingPotentialEligible(a: DisposalAssessment | null | undefined): boolean {
  return recyclingBenefitStatus(a) === 'countable_if_recycled';
}

export function disposalLabel(r: DisposalRecommendation): string {
  return DISPOSAL_ROUTE_TAXONOMY[r].label;
}

export function materialRecyclabilityLabel(m: MaterialRecyclability): string {
  return {
    commonly_recyclable: 'Recyclable material in principle',
    limited_recyclability: 'Limited recyclability — form and program decide',
    compostable: 'Compostable material, not recyclable',
    specialist_only: 'Specialist-only material, not curbside recyclable',
    not_recyclable: 'Not a recyclable material',
    unknown: 'Material recyclability unknown',
  }[m];
}

export function localEligibilityLabel(a: DisposalAssessment): string {
  const place = a.jurisdiction ? JURISDICTION_SOURCE[a.jurisdiction].label : null;
  switch (a.local_eligibility) {
    case 'accepted_curbside':
      return `Accepted in ${place} curbside recycling as presented${a.preparation_required.length ? ' after the preparation below' : ''}`;
    case 'not_accepted_curbside':
      return place
        ? `Not accepted in ${place} curbside recycling as presented`
        : 'Not accepted in curbside recycling as presented';
    case 'unconfirmed':
      return place
        ? `Not confirmed for ${place} curbside recycling — check the local list`
        : 'Local acceptance not confirmed — add your city/ZIP or check your city list';
    default:
      return 'Local eligibility unknown';
  }
}

export function parseMaterialConditionValue(v: unknown): MaterialCondition | null {
  return v === 'clean' || v === 'contaminated' || v === 'mixed_materials' || v === 'unknown' ? v : null;
}

export function diyConditionNote(c: MaterialCondition | null | undefined): string {
  if (c==='contaminated') return ' Condition: contaminated — first step must wash/rinse and fully dry it, or choose a use where residue does not matter; never food-contact use.';
  if (c==='mixed_materials') return ' Condition: mixed materials — do not assume layers separate; avoid cutting/sewing through unknown layers.';
  return '';
}
