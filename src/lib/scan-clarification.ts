/**
 * Persisted disposal clarification (review 2026-12-30, P1-2).
 *
 * Clarification answers used to live only in React state:
 * refresh lost them, reopening restored the old route, and a
 * corrected material could disagree with the environmental
 * figures. The results page now offers two explicit actions:
 * answering updates the recommendation temporarily in the
 * browser; "Save corrected details" sends the ANSWERS (never a
 * client-built disposal input) here. The server replays each
 * answer against the stored canonical input, requiring every
 * answer to match the question the deterministic rules would
 * ask at that step — so a client cannot rewrite item,
 * packaging or material beyond the offered options. The route
 * then persists the observations and recalculates the
 * dependent metrics from them.
 *
 * Jurisdiction privacy (review 2026-12-30): the browser asks
 * questions using its saved place, which never leaves the
 * browser. Some questions only exist under one jurisdiction
 * (Portland's 2x2 plant-pot size), so replaying with no
 * jurisdiction rejected valid answers. The server therefore
 * validates against every sourced jurisdiction (plus none)
 * and keeps the set of jurisdictions under which the whole
 * answer sequence is valid; the client sends no place and no
 * jurisdiction, and none is stored. An answer sequence no
 * single jurisdiction would ask is still rejected.
 */
import {
  applyDisposalClarificationAnswer,
  assessCanonicalDisposal,
  disposalClarification,
  type CanonicalDisposalInput,
  type DisposalClarificationKind,
  type DisposalJurisdiction,
} from './disposal';

export interface ClarificationAnswer {
  kind: DisposalClarificationKind;
  optionId: string;
}

const KINDS: readonly string[] = [
  'material', 'condition', 'size', 'preparation', 'separability', 'form',
];

export type ClarificationReplay =
  | { ok: true; input: CanonicalDisposalInput; answered: DisposalClarificationKind[] }
  | { ok: false; error: string };

/** Validate + replay answers over the stored canonical input. Pure. */
export function replayClarificationAnswers(
  stored: CanonicalDisposalInput,
  rawAnswers: unknown,
): ClarificationReplay {
  if (!Array.isArray(rawAnswers) || rawAnswers.length === 0 || rawAnswers.length > 8) {
    return { ok: false, error: 'Answer at least one question before saving.' };
  }
  let input = stored;
  let answered: DisposalClarificationKind[] = [];
  // Jurisdictions (plus none) under which every answer so far
  // matches the question asked at that step. Narrowed each
  // step; empty means no single place explains the sequence.
  let candidates: (DisposalJurisdiction | null)[] = [
    null, 'seattle', 'bellevue', 'portland', 'king-county',
  ];
  for (const raw of rawAnswers) {
    if (!raw || typeof raw !== 'object') {
      return { ok: false, error: 'Those answers could not be read. Please answer again.' };
    }
    const { kind, optionId } = raw as { kind?: unknown; optionId?: unknown };
    if (typeof kind !== 'string' || !KINDS.includes(kind)
      || typeof optionId !== 'string' || optionId.length > 40) {
      return { ok: false, error: 'Those answers could not be read. Please answer again.' };
    }
    // The answer must be to the question the rules ask now
    // under at least one still-possible jurisdiction, with one
    // of its offered options — nothing else is a clarification
    // answer. Place itself is never sent or stored.
    candidates = candidates.filter((jurisdiction) => {
      const question = disposalClarification(
        assessCanonicalDisposal(input, null, jurisdiction), answered);
      return question?.kind === kind
        && question.options.some((option) => option.id === optionId);
    });
    if (candidates.length === 0) {
      return {
        ok: false,
        error: 'This scan changed since you answered. Please reopen it and answer again.',
      };
    }
    input = applyDisposalClarificationAnswer(
      input, kind as DisposalClarificationKind, optionId,
    );
    // Mirror the page: "parts come apart" reopens material and
    // condition so they may be asked (and answered) again.
    const kept = kind === 'separability' && optionId === 'separable'
      ? answered.filter((k) => k !== 'material' && k !== 'condition')
      : answered;
    answered = [...kept, kind as DisposalClarificationKind];
  }
  return { ok: true, input, answered };
}

/**
 * Materials list implied by a user-confirmed single material,
 * or null when the clarification did not settle one (mixed /
 * unchanged descriptive material): the stored list stands.
 */
export function confirmedSingleMaterial(
  input: CanonicalDisposalInput,
): string | null {
  const material = (input.physical_material || '').trim().toLowerCase();
  if (!['plastic', 'glass', 'cardboard', 'metal', 'paper'].includes(material)) {
    return null;
  }
  return (input.item || '').toLowerCase()
    .includes(`user confirmed material: ${material}`)
    ? material
    : null;
}
