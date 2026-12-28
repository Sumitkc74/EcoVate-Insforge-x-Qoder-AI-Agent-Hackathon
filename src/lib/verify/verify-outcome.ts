/**
 * Verification outcome classification — one place decides what a
 * verdict means, so the API response, the stored row and the
 * result screen cannot disagree.
 *
 * Confidence semantics (also stated in the model prompt, see
 * verify-prompts.ts): projectMatchConfidence is the probability
 * (0–1) that the photo DOES show the completed project. Below
 * 0.5 means it probably does not.
 *
 * Outcomes:
 * - approved: match at 0.85+, the issued code visibly read back
 *   from the photo (codeVisible AND codeOk — a code cannot match
 *   without being seen), finite confidences, and no confident
 *   non-physical-scene verdict. This is
 *   the only outcome that earns points; the criteria are exactly
 *   the ones the award has always required.
 * - inconclusive: the evidence is genuinely uncertain — match
 *   confidence 0.5–0.85 (including "code is fine but the match
 *   is uncertain"), a match boolean that contradicts its own
 *   confidence, or a possibly non-physical scene below the
 *   blocking threshold. No points, no failure verdict on the
 *   project: retry guidance and a fresh code. Stored as
 *   diy_pending (the existing action_type set has no
 *   inconclusive value, and History/caps already understand
 *   pending); the API response carries the precise outcome.
 * - failed: match confidence under 0.5, a confident
 *   non-physical scene, or a strong match whose code is missing
 *   or wrong. No points; the reason says which.
 * - unavailable: both AI providers failed. Pending, not a
 *   verdict — never shown as 0% confidence.
 */

export type VerifyOutcome = 'approved' | 'inconclusive' | 'failed' | 'unavailable';

export interface VerifyVerdictInput {
  projectMatch: boolean;
  /** Probability (0–1) the photo shows the completed project. */
  projectMatchConfidence: number;
  codeVisible: boolean;
  codeOk: boolean;
  physicalScene: boolean;
  physicalSceneConfidence: number;
  verificationUnavailable?: boolean;
}

export interface VerifyClassification {
  outcome: VerifyOutcome;
  isApproved: boolean;
  /** Stored user_actions.action_type for this outcome. */
  actionType: 'diy_completed' | 'diy_pending' | 'diy_failed';
  /** Short machine-readable reason, e.g. 'code_unreadable'. Null when approved. */
  reasonCode: string | null;
  /** Plain one-line reason for the result screen. Null when approved. */
  failureReason: string | null;
  /** What to do next, one or two plain sentences. Null when approved. */
  retryGuidance: string | null;
}

export const APPROVAL_CONFIDENCE = 0.85;
export const INCONCLUSIVE_FLOOR = 0.5;

export function classifyVerifyOutcome(verdict: VerifyVerdictInput): VerifyClassification {
  if (verdict.verificationUnavailable) {
    return {
      outcome: 'unavailable',
      isApproved: false,
      actionType: 'diy_pending',
      reasonCode: 'verification_unavailable',
      failureReason: 'The check could not run this time.',
      retryGuidance: 'Your project is saved as pending. Retry later with a fresh code.',
    };
  }

  // Malformed verdict guard (review18 item 8, synthetic fraud
  // cases): a non-finite confidence (NaN/Infinity from a broken
  // provider payload) must never reach the approval branch —
  // NaN comparisons are all false, so a NaN scene confidence
  // previously slipped past both non-physical checks and a
  // strong match + code could still approve. Inconclusive, no
  // points, fresh code: the photo proved nothing either way.
  if (
    !Number.isFinite(verdict.projectMatchConfidence) ||
    !Number.isFinite(verdict.physicalSceneConfidence)
  ) {
    return {
      outcome: 'inconclusive',
      isApproved: false,
      actionType: 'diy_pending',
      reasonCode: 'verdict_malformed',
      failureReason: 'Inconclusive — the check returned an unreadable result.',
      retryGuidance:
        'No points yet, and this is not a failure. Retake in good light showing the whole project and the fresh code on paper beside it.',
    };
  }

  const confidence = Math.min(1, Math.max(0, verdict.projectMatchConfidence));
  const nonPhysical = !verdict.physicalScene && verdict.physicalSceneConfidence >= APPROVAL_CONFIDENCE;
  const possiblyNonPhysical =
    !verdict.physicalScene && verdict.physicalSceneConfidence >= INCONCLUSIVE_FLOOR && !nonPhysical;
  const strongMatch = verdict.projectMatch && confidence >= APPROVAL_CONFIDENCE;

  if (strongMatch && verdict.codeVisible && verdict.codeOk && !nonPhysical && !possiblyNonPhysical) {
    return {
      outcome: 'approved',
      isApproved: true,
      actionType: 'diy_completed',
      reasonCode: null,
      failureReason: null,
      retryGuidance: null,
    };
  }

  if (nonPhysical) {
    return {
      outcome: 'failed',
      isApproved: false,
      actionType: 'diy_failed',
      reasonCode: 'not_physical_scene',
      failureReason: 'This does not look like a photo of a real project.',
      retryGuidance: 'Retake it with the camera, with the finished project and the code on paper beside it.',
    };
  }

  // Uncertain match: the 0.5–0.85 band, or a boolean that
  // contradicts its confidence (match claimed under 0.5, or
  // match denied at 0.85+). Either way the photo has not proved
  // or disproved the project, whatever the code says.
  const uncertainMatch =
    (confidence >= INCONCLUSIVE_FLOOR && confidence < APPROVAL_CONFIDENCE) ||
    (verdict.projectMatch && confidence < INCONCLUSIVE_FLOOR) ||
    (!verdict.projectMatch && confidence >= APPROVAL_CONFIDENCE);
  if (uncertainMatch || possiblyNonPhysical) {
    const codeNote = !verdict.codeVisible
      ? ' The code also could not be read.'
      : !verdict.codeOk
        ? ' The code in the photo also did not match.'
        : '';
    return {
      outcome: 'inconclusive',
      isApproved: false,
      actionType: 'diy_pending',
      reasonCode: possiblyNonPhysical && !uncertainMatch ? 'scene_uncertain' : 'match_uncertain',
      failureReason: `Inconclusive — the photo does not clearly show the finished project yet.${codeNote}`,
      retryGuidance:
        'No points yet, and this is not a failure. Retake in good light showing the whole project and the fresh code on paper beside it.',
    };
  }

  // From here the match is either strong (so the code is the
  // problem) or clearly absent.
  if (strongMatch && !verdict.codeVisible) {
    return {
      outcome: 'failed',
      isApproved: false,
      actionType: 'diy_failed',
      reasonCode: 'code_unreadable',
      failureReason: 'The project matched, but the code could not be read.',
      retryGuidance: 'Write the fresh code clearly on paper, place it beside the project, and retake.',
    };
  }
  if (strongMatch && !verdict.codeOk) {
    return {
      outcome: 'failed',
      isApproved: false,
      actionType: 'diy_failed',
      reasonCode: 'code_mismatch',
      failureReason: 'The project matched, but the code does not match the one issued.',
      retryGuidance: 'Get a fresh code, write it on paper beside the project, and retake.',
    };
  }
  return {
    outcome: 'failed',
    isApproved: false,
    actionType: 'diy_failed',
    reasonCode: 'project_not_shown',
    failureReason: 'This photo does not show the completed project yet.',
    retryGuidance: 'Finish the project, then retake showing the whole project and the fresh code beside it.',
  };
}

/**
 * Feedback-only (gallery) classification: no code, no points.
 * Same confidence bands, so a gallery check and a points check
 * describe the same photo the same way.
 */
export function classifyMatchOnly(verified: boolean, confidence: number): {
  outcome: 'match' | 'inconclusive' | 'no_match';
  failureReason: string | null;
  retryGuidance: string | null;
} {
  const value = Math.min(1, Math.max(0, confidence));
  const uncertain =
    (value >= INCONCLUSIVE_FLOOR && value < APPROVAL_CONFIDENCE) ||
    (verified && value < INCONCLUSIVE_FLOOR) ||
    (!verified && value >= APPROVAL_CONFIDENCE);
  if (uncertain) {
    return {
      outcome: 'inconclusive',
      failureReason: 'Inconclusive — the photo does not clearly show the finished project yet.',
      retryGuidance: 'Try a clearer photo in good light showing the whole project.',
    };
  }
  if (verified && value >= APPROVAL_CONFIDENCE) {
    return { outcome: 'match', failureReason: null, retryGuidance: null };
  }
  return {
    outcome: 'no_match',
    failureReason: 'This photo does not show the completed project yet.',
    retryGuidance: 'Finish the project, then check again with a photo of the whole project.',
  };
}
