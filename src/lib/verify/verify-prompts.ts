/**
 * Verify prompts — the single source of truth for the project-match
 * question both verify paths ask.
 *
 * The points path and the feedback-only path ask the same match
 * question, and Gemini and Groq get the same text. It used to be
 * copy-pasted in four places (two in the verify route, two in
 * groq-vision.ts), so the two paths could drift apart silently — and
 * on Nov 23 they disagreed on the same photo pair (points approved,
 * feedback rejected on a cap-color difference). With one shared
 * builder, a disagreement is sampling variance, not a prompt
 * difference; temperature 0 on the verify calls narrows even that.
 * The match bar was loosened Nov 23 from "that exact item" to
 * "the same kind of packaging": the challenge code is the fraud
 * defense now, not cap color, and the strict bar rejected
 * legitimate completions (same bottle, different cap) and made
 * the two paths disagree on the same photo pair.
 */

import { UNTRUSTED_TEXT_RULE, quoteUntrusted } from '../prompt-guard';

/** The full match question, identical in both paths. */
export function matchAsk(
  packagingType: string,
  projectTitle: string,
  scanPhoto: string | null,
): string {
  const scanMatch = scanPhoto
    ? ` The second image is the original scan of the packaging this project was made from. The finished project must plausibly be made from the same kind of packaging — the same type of container, not necessarily that exact item. A different cap, color, or label on the same kind of container is fine.`
    : '';
  // The confidence definition rides in the shared question so
  // both paths and both providers report the same quantity: the
  // probability the photo DOES show the project. It used to be
  // undefined, and the result screen read a low confidence on a
  // "no" verdict as confidence in the "no" — the opposite of
  // what the 0.5–0.85 inconclusive band assumes.
  return `${UNTRUSTED_TEXT_RULE} Expected project: a DIY project made from a ${quoteUntrusted(packagingType)}, titled ${quoteUntrusted(projectTitle)}. Does this image show that completed DIY project made from that packaging? Be fair but accurate. Report your match confidence as the probability, between 0 and 1, that the photo does show the completed project — below 0.5 means it probably does not, and 0.5 to 0.85 means you are genuinely unsure.${scanMatch}`;
}

/** Physical-scene check for the points path: a generated image or a
 * photo of a screen/printout must not earn points even with the
 * code visible. Only a confident non-physical verdict blocks. */
export const physicalSceneAsk = ` Third, judge whether this is a photograph of a real physical scene, or instead an AI-generated image, a photo of a screen, or a photo of a printed picture. Look for generated-image signs (impossible or melted details, garbled text, inconsistent shadows or reflections, overly smooth surfaces) and screen/print signs (pixel grid, moire, glare, bezel or paper edges around the whole scene). Report physicalScene true only for a real physical scene, with physicalSceneConfidence between 0 and 1.`;
