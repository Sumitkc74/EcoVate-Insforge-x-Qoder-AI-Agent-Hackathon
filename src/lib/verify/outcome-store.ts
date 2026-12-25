/**
 * Persisting the verification outcome on the user_actions row.
 *
 * action_type alone cannot tell an inconclusive attempt from an
 * outage (both are diy_pending) or say why a project failed, so
 * the classifier's precise outcome + machine-readable reason are
 * stored in verify_outcome / verify_reason when those columns
 * exist (docs/ops-persistence.sql). Until that SQL runs, the
 * columns ride only the top insert tier in /api/verify: the
 * insert fails on the missing column and the existing tiers save
 * exactly as before. Nothing here decides points — that stays in
 * verify-outcome.ts.
 */
import type { VerifyClassification, VerifyOutcome } from './verify-outcome';

export const VERIFY_OUTCOMES: readonly VerifyOutcome[] = [
  'approved',
  'inconclusive',
  'failed',
  'unavailable',
];

export interface VerifyOutcomeColumns {
  verify_outcome: VerifyOutcome;
  /** Classifier reasonCode; null when approved. */
  verify_reason: string | null;
}

export function verifyOutcomeColumns(
  classification: Pick<VerifyClassification, 'outcome' | 'reasonCode'>,
): VerifyOutcomeColumns {
  return {
    verify_outcome: classification.outcome,
    verify_reason: classification.reasonCode,
  };
}

/** Row with the outcome columns added, for the top insert tier. */
export function withVerifyOutcome<T extends Record<string, unknown>>(
  row: T,
  classification: Pick<VerifyClassification, 'outcome' | 'reasonCode'>,
): T & VerifyOutcomeColumns {
  return { ...row, ...verifyOutcomeColumns(classification) };
}

export function isVerifyOutcome(value: unknown): value is VerifyOutcome {
  return typeof value === 'string' && (VERIFY_OUTCOMES as readonly string[]).includes(value);
}

/**
 * True when a PostgREST error is the missing-column failure the
 * tiered insert falls back on (same test /api/verify already
 * uses), narrowed to these columns when the message names one.
 */
export function isMissingOutcomeColumnError(error: { message?: string } | null | undefined): boolean {
  const message = error?.message || '';
  return /column/i.test(message) && /verify_(outcome|reason)/i.test(message);
}
