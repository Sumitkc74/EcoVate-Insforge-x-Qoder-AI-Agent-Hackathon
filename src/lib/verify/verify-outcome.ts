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
 * Confidence validation is strict (review point 5): a confidence
 * is only usable as a finite number inside 0–1. Anything else —
 * a percent-scale 85, 1.2, -0.1, NaN, Infinity, a string, a
 * missing field — is a malformed verdict, never clamped into
 * range: clamping 85 to 1.0 used to turn a broken payload into
 * an approval. Malformed is inconclusive, no points.
 *
 * Outcomes:
 * - approved: match at 0.85+, the issued code visibly read back
 *   from the photo (codeVisible AND codeOk — a code cannot match
 *   without being seen), valid confidences, and strong positive
 *   physical-scene evidence: physicalScene true at
 *   PHYSICAL_SCENE_APPROVAL_CONFIDENCE or above. Absence of a
 *   confident non-physical verdict is NOT enough — a weak
 *   positive (true at 0.3) or a low-confidence negative (false
 *   at 0.3) proves nothing about the scene and cannot approve.
 *   This is the only outcome that earns points.
 * - inconclusive: the evidence is genuinely uncertain — a
 *   malformed confidence, match confidence 0.5–0.85 (including
 *   "code is fine but the match is uncertain"), a match boolean
 *   that contradicts its own confidence, or a scene verdict
 *   that is neither strong-positive nor confident-negative.
 *   No points, no failure verdict on the project: retry
 *   guidance and a fresh code. Stored as diy_pending (the
 *   existing action_type set has no inconclusive value, and
 *   History/caps already understand pending); the API response
 *   carries the precise outcome.
 * - failed: a confident negative on a required dimension — a
 *   confident non-physical scene (false at the scene threshold
 *   or above), a clear no-match (match denied under 0.5), or a
 *   strong match whose code is missing or wrong. No points;
 *   the reason says which. Confident negatives are decided
 *   before uncertain evidence, except the code: an uncertain
 *   match or scene stays inconclusive even with a bad code,
 *   because the retry needs a fresh code either way.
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
  /**
   * Whether the original scan photograph was retrieved for the
   * match comparison. Points require it: without the original
   * packaging evidence the project cannot be tied to the scan,
   * so the outcome is inconclusive however strong the rest
   * looks. Undefined = caller did not check (legacy tests);
   * the points route always passes it explicitly.
   */
  originalPhotoPresent?: boolean;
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
/**
 * Scene evidence needed to approve: physicalScene must be true
 * at this confidence or above. The same value, read the other
 * way, is a confident non-physical verdict (false at this
 * confidence or above fails). Everything between — weak
 * positive, low-confidence negative — is inconclusive. Named
 * separately from APPROVAL_CONFIDENCE so the scene bar can move
 * without moving the match bar.
 */
export const PHYSICAL_SCENE_APPROVAL_CONFIDENCE = 0.85;

/** A confidence is usable only as a finite number inside 0–1. */
export function isValidConfidence(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

/**
 * Parse a provider-supplied confidence strictly: a valid 0–1
 * number passes through unchanged; anything else (out of range,
 * non-finite, string, boolean, null, missing) becomes NaN, which
 * the classifiers below treat as a malformed verdict. Never
 * clamp — 85 is a broken payload, not 100% confidence.
 */
export function strictConfidence(value: unknown): number {
  return isValidConfidence(value) ? value : NaN;
}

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

  // Original-evidence guard: points verification compares the
  // finished project with the original scan photograph. When
  // that photo cannot be retrieved the comparison never ran,
  // so no verdict — however confident — can award points.
  // Inconclusive, not failed: the project may be genuine, the
  // evidence chain is what is missing. Feedback-only checks
  // (no points) do not use this classifier.
  if (verdict.originalPhotoPresent === false) {
    return {
      outcome: 'inconclusive',
      isApproved: false,
      actionType: 'diy_pending',
      reasonCode: 'original_photo_missing',
      failureReason: 'Inconclusive — the original scan photo could not be loaded, so the project could not be compared with your packaging.',
      retryGuidance:
        'No points yet, and this is not a failure. Reopen the scan so its photo loads, then verify again with a fresh code.',
    };
  }

  // Malformed verdict guard (review18 item 8; strict range
  // validation, review point 5): a confidence that is not a
  // finite number inside 0–1 must never reach the approval
  // branch. NaN comparisons are all false, so a NaN scene
  // confidence once slipped past both non-physical checks; a
  // finite 85 or 1.2 was clamped to 1.0 by the parsers and
  // approved as certainty. Inconclusive, no points, fresh
  // code: the photo proved nothing either way.
  if (
    !isValidConfidence(verdict.projectMatchConfidence) ||
    !isValidConfidence(verdict.physicalSceneConfidence)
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

  const confidence = verdict.projectMatchConfidence;
  // Scene evidence, three ways: strong positive (the only kind
  // that can approve), confident negative (fails), and
  // everything else — weak positive or low-confidence negative
  // — which is uncertain and can do neither.
  const strongPhysicalScene =
    verdict.physicalScene &&
    verdict.physicalSceneConfidence >= PHYSICAL_SCENE_APPROVAL_CONFIDENCE;
  const nonPhysical =
    !verdict.physicalScene &&
    verdict.physicalSceneConfidence >= PHYSICAL_SCENE_APPROVAL_CONFIDENCE;
  const sceneUncertain = !strongPhysicalScene && !nonPhysical;
  const strongMatch = verdict.projectMatch && confidence >= APPROVAL_CONFIDENCE;

  if (strongMatch && verdict.codeVisible && verdict.codeOk && strongPhysicalScene) {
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

  // Clear no-match: the match is denied below the inconclusive
  // floor. That is a confident negative on the project itself,
  // so it fails even when the scene evidence is uncertain —
  // scene uncertainty cannot make an absent project uncertain.
  if (!verdict.projectMatch && confidence < INCONCLUSIVE_FLOOR) {
    return {
      outcome: 'failed',
      isApproved: false,
      actionType: 'diy_failed',
      reasonCode: 'project_not_shown',
      failureReason: 'This photo does not show the completed project yet.',
      retryGuidance: 'Finish the project, then retake showing the whole project and the fresh code beside it.',
    };
  }

  // Uncertain evidence: the match is in the 0.5–0.85 band, its
  // boolean contradicts its confidence (match claimed under
  // 0.5, or match denied at 0.85+), or the scene verdict is
  // neither strong-positive nor confident-negative. Either way
  // the photo has not proved the project, whatever the code
  // says — and the retry needs a fresh code regardless.
  const uncertainMatch =
    (confidence >= INCONCLUSIVE_FLOOR && confidence < APPROVAL_CONFIDENCE) ||
    (verdict.projectMatch && confidence < INCONCLUSIVE_FLOOR) ||
    (!verdict.projectMatch && confidence >= APPROVAL_CONFIDENCE);
  if (uncertainMatch || sceneUncertain) {
    const codeNote = !verdict.codeVisible
      ? ' The code also could not be read.'
      : !verdict.codeOk
        ? ' The code in the photo also did not match.'
        : '';
    const uncertainWhat =
      uncertainMatch && sceneUncertain
        ? 'the photo does not clearly show the finished project, and it is not clear it is a photo of a real scene'
        : sceneUncertain
          ? 'it is not clear this is a photo of a real scene'
          : 'the photo does not clearly show the finished project yet';
    return {
      outcome: 'inconclusive',
      isApproved: false,
      actionType: 'diy_pending',
      reasonCode: sceneUncertain && !uncertainMatch ? 'scene_uncertain' : 'match_uncertain',
      failureReason: `Inconclusive — ${uncertainWhat}.${codeNote}`,
      retryGuidance:
        'No points yet, and this is not a failure. Retake in good light showing the whole project and the fresh code on paper beside it.',
    };
  }

  // From here the match is strong and the scene is strong
  // positive, so the code is the only problem left.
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
 * Same confidence bands and the same strict validation, so a
 * gallery check and a points check describe the same photo the
 * same way: an out-of-range or non-finite confidence is
 * inconclusive, never clamped into a match.
 */
export function classifyMatchOnly(verified: boolean, confidence: number): {
  outcome: 'match' | 'inconclusive' | 'no_match';
  failureReason: string | null;
  retryGuidance: string | null;
} {
  if (!isValidConfidence(confidence)) {
    return {
      outcome: 'inconclusive',
      failureReason: 'Inconclusive — the check returned an unreadable result.',
      retryGuidance: 'Try again with a clearer photo in good light showing the whole project.',
    };
  }
  const value = confidence;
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
