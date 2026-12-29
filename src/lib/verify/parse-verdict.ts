/**
 * Strict parsing of provider verification verdicts — one parser
 * shared by the Gemini path (api/verify route) and the Groq
 * fallback (vision/groq-vision), so the two providers' payloads
 * are judged by exactly the same rules.
 *
 * Strict means (review point 5):
 * - Confidences pass through strictConfidence: only a finite
 *   number inside 0–1 survives; 85, 1.2, -0.1, "0.9", true,
 *   null or a missing field become NaN, which the outcome
 *   classifier treats as a malformed, inconclusive verdict.
 *   Nothing is clamped into approval range.
 * - Booleans must be literal booleans, and true to count. A
 *   missing or garbled physicalScene/projectMatch makes the
 *   paired confidence NaN — a malformed, inconclusive verdict,
 *   not reinterpreted as a confident negative, and never as
 *   positive evidence. The string "false" is not a match
 *   (Boolean("false") is true).
 * - The code counts as visible only when a non-empty code was
 *   actually read back.
 */

import { strictConfidence } from './verify-outcome';

export type ChallengeVerdict = {
  projectMatch: boolean;
  projectMatchConfidence: number;
  codeSeen: string | null;
  codeVisible: boolean;
  physicalScene: boolean;
  physicalSceneConfidence: number;
  feedback: string;
};

export type MatchVerdict = {
  verified: boolean;
  confidence: number;
  feedback: string;
};

function feedbackOf(parsed: Record<string, unknown>): string {
  return typeof parsed.feedback === 'string' && parsed.feedback !== ''
    ? parsed.feedback
    : 'No feedback provided';
}

export function parseChallengeVerdict(parsed: Record<string, unknown>): ChallengeVerdict {
  const codeSeen =
    typeof parsed.codeSeen === 'string' && parsed.codeSeen.trim() !== ''
      ? parsed.codeSeen.trim()
      : null;
  return {
    projectMatch: parsed.projectMatch === true,
    // A non-boolean match flag garbles the whole judgement:
    // NaN confidence -> malformed/inconclusive downstream.
    projectMatchConfidence:
      typeof parsed.projectMatch === 'boolean'
        ? strictConfidence(parsed.projectMatchConfidence)
        : NaN,
    codeSeen,
    codeVisible: parsed.codeVisible === true && codeSeen !== null,
    physicalScene: parsed.physicalScene === true,
    physicalSceneConfidence:
      typeof parsed.physicalScene === 'boolean'
        ? strictConfidence(parsed.physicalSceneConfidence)
        : NaN,
    feedback: feedbackOf(parsed),
  };
}

export function parseMatchVerdict(parsed: Record<string, unknown>): MatchVerdict {
  return {
    verified: parsed.verified === true,
    confidence:
      typeof parsed.verified === 'boolean' ? strictConfidence(parsed.confidence) : NaN,
    feedback: feedbackOf(parsed),
  };
}
