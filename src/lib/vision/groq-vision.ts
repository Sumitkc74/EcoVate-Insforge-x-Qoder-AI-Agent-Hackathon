/**
 * Groq free-tier vision fallback (second attempt after Gemini).
 *
 * The model ID lives in GROQ_VISION_MODEL, not hard-coded, because
 * Groq has renamed its vision model repeatedly (Llama 4 Scout, then
 * Qwen 3.6, then Qwen 3.8). If the model 404s in future, changing
 * the env var in Vercel is enough — no code change needed.
 * Default: the model Groq's own vision docs list as of Nov 2026.
 */

import { matchAsk, physicalSceneAsk } from '../verify/verify-prompts';
import { constraintsPromptNote, NO_FILTERS, type DiyFilters } from '../diy-filters';
import { clearGroqBackoff, isGroqBackedOff, noteGroqRateLimit } from './groq-backoff';
import { UNTRUSTED_TEXT_RULE, quoteUntrusted, quoteUntrustedList } from '../prompt-guard';

const GROQ_MODEL = process.env.GROQ_VISION_MODEL || 'qwen/qwen3.8-27b';

async function callGroqVision(prompt: string, imageDataUrl: string, timeoutMs = 25000, temperature = 0.2, secondImageDataUrl?: string): Promise<Record<string, unknown> | null> {
  if (isGroqBackedOff()) return null;
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    // A missing key fails exactly like a rejected call from the
    // caller's side, so name it here instead of returning silently.
    console.error('Groq vision error: GROQ_API_KEY is not set');
    return null;
  }
  try {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        model: GROQ_MODEL,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image_url', image_url: { url: imageDataUrl } },
              ...(secondImageDataUrl ? [{ type: 'image_url', image_url: { url: secondImageDataUrl } }] : []),
            ],
          },
        ],
        response_format: { type: 'json_object' },
        max_completion_tokens: 300,
        temperature,
      }),
    });
    if (!response.ok) {
      // Log the status instead of swallowing it: a 401 (bad key), a
      // 404 (retired model) and a 429 (rate limit) all return null
      // below, and without this line they are indistinguishable.
      let detail = '';
      try {
        detail = (await response.text()).slice(0, 200);
      } catch {
        // The status alone is the useful part.
      }
      if (response.status === 429) noteGroqRateLimit();
      console.error(`Groq vision error: HTTP ${response.status} ${detail}`);
      return null;
    }
    clearGroqBackoff();
    clearGroqBackoff();
    const json = await response.json();
    const content = json?.choices?.[0]?.message?.content || '';
    const match = typeof content === 'string' ? content.match(/\{[\s\S]*\}/) : null;
    if (!match) return null;
    return JSON.parse(match[0]) as Record<string, unknown>;
  } catch (err) {
    console.error('Groq vision error:', err);
    return null;
  }
}

// Text-only Groq call for the DIY agent (no image). Same shape as
// callGroqVision but with a plain text message, and the reply parsed
// as JSON (object or array) instead of matched as an object.
//
// Two things differ from the vision call, both because this answer
// is long (3 detailed ideas as JSON) and the model thinks:
// - 4096 output tokens, not 1200: reasoning tokens count against
//   the budget, and 1200 left no room for the answer once the
//   model had thought first — the reply came back truncated and
//   unparseable, so the Groq fallback almost never saved a DIY
//   call. That is the most likely reason refreshes failed about
//   half the time under rapid use.
// - reasoning_effort 'none': this is a structured JSON call, not
//   a reasoning task — thinking just burns the budget. (qwen3
//   models support 'none' to disable reasoning.)
async function callGroqText(
  prompt: string,
  timeoutMs = 15000,
  temperature = 0.7,
): Promise<unknown> {
  if (isGroqBackedOff()) return null;
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    console.error('Groq text error: GROQ_API_KEY is not set');
    return null;
  }
  try {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        model: GROQ_MODEL,
        messages: [{ role: 'user', content: prompt }],
        response_format: { type: 'json_object' },
        max_completion_tokens: 4096,
        reasoning_effort: 'none',
        temperature,
      }),
    });
    if (!response.ok) {
      // Same as the vision call: log the status so a bad key, a
      // retired model and a rate limit stop looking identical.
      let detail = '';
      try {
        detail = (await response.text()).slice(0, 200);
      } catch {
        // The status alone is the useful part.
      }
      if (response.status === 429) noteGroqRateLimit();
      console.error(`Groq text error: HTTP ${response.status} ${detail}`);
      return null;
    }
    clearGroqBackoff();
    clearGroqBackoff();
    const json = await response.json();
    const content = json?.choices?.[0]?.message?.content || '';
    if (typeof content !== 'string') return null;
    const match = content.match(/\{[\s\S]*\}/);
    if (!match) return null;
    return JSON.parse(match[0]) as unknown;
  } catch (err) {
    console.error('Groq text error:', err);
    return null;
  }
}

// Photo tips for ideas that were stored before photo_tips existed.
// One short call for the whole set: 2-3 tips per idea, naming what
// must be visible in the verification photo of the finished
// project. Returns the tips aligned with the input ideas by index,
// or null when the call fails — the caller then serves the ideas
// without tips and the next open retries.
export async function generatePhotoTipsForIdeas(
  ideas: { title: string; materials_needed: string[]; steps: string[] }[],
  timeoutMs = 15000,
): Promise<string[][] | null> {
  const listing = ideas
    .map(
      (idea, idx) =>
        `${idx + 1}. ${quoteUntrusted(idea.title)} — materials: ${idea.materials_needed.length ? quoteUntrustedList(idea.materials_needed) : 'none besides the packaging'}; steps: ${quoteUntrusted(idea.steps.join(' / '), 600)}`,
    )
    .join('\n');
  const parsed = await callGroqText(
    `${UNTRUSTED_TEXT_RULE} For each of these DIY upcycling projects, give 2-3 short photo tips naming what must be visible in the verification photo of the finished project — the key parts of that project, e.g. the wick and the water reservoir for a self-watering planter. Do not mention any handwritten code. Projects:\n${listing}\nReply with a JSON object only: {"tips": [["tip 1", "tip 2"], ["tip 1", "tip 2"]]} — one array per project, in the same order as the list above.`,
    timeoutMs,
  );
  if (!parsed || typeof parsed !== 'object') return null;
  const tips = (parsed as { tips?: unknown }).tips;
  if (!Array.isArray(tips)) return null;
  return tips.map((group) =>
    Array.isArray(group)
      ? (group as unknown[]).filter((t): t is string => typeof t === 'string' && t.trim() !== '').slice(0, 3)
      : [],
  );
}

// DIY ideas from Groq, second attempt after Gemini. Asks for the
// ideas wrapped in an object ({"ideas": [...]}) because the JSON
// object response format cannot return a bare array.
export async function generateIdeasWithGroq(
  packagingType: string,
  materials: readonly string[],
  // Up to 25s (was 15s): the 15s cap aborted slow first attempts
  // outright — the Nov 26–27 probe failures died on exactly this
  // call. The caller clamps it to the scan's shared budget.
  timeoutMs = 25000,
  constraints: DiyFilters = NO_FILTERS,
  avoidTitles: readonly string[] = [],
): Promise<unknown[] | null> {
  const parsed = await callGroqText(
    `${UNTRUSTED_TEXT_RULE} You are a creative DIY upcycling expert. Given this packaging — type: ${quoteUntrusted(packagingType)}, materials: ${materials.length ? quoteUntrustedList(materials) : 'unknown'} — generate up to 3 creative upcycling ideas that transform this packaging waste into useful items.${constraintsPromptNote(constraints)}${avoidTitles.length ? ` Do not repeat these previous ideas or close variants of them: ${quoteUntrustedList(avoidTitles)}.` : ''} Each idea must be a different project from the others. For each idea, provide: a catchy title, difficulty level (easy, medium, or hard), materials needed (besides the packaging itself), step-by-step instructions (3-5 steps), an estimated CO2 saved in kg (realistic, under 5 kg — a single project saves well under that), an estimated time in minutes for one person to finish the project (realistic, e.g. 10 for a quick no-tools project, 60 for an involved one), tools needed (besides the packaging itself), e.g. scissors, glue gun, paintbrush — an empty list when no tools are needed, and photo tips for verifying the finished project: 2-3 short tips naming what must be visible in the verification photo — the key parts of this project, e.g. the wick and the water reservoir for a self-watering planter. Do not mention the handwritten code: the app already explains that separately. Every step may only use the packaging itself and items from that idea's own materials_needed and tools_needed lists — never name a supply in a step that is not in those lists. Any object the project is used on, in, around, or attached to counts as a material and must be listed, even when it is not consumed — for example a plant pot, box, tin, or handle. A step that is purely decorative must end with (optional). List each item once: a tool goes only in tools_needed, never in materials_needed. materials_needed is construction materials only — items consumed or incorporated into the project, each counted once with no duplicate variants (not both "tape" and "electrical tape"). Tools and protective gear (gloves, goggles) go in tools_needed. Items the finished project merely holds (pens, cards, a tea light) are not construction materials; list them in materials_needed only so they are shown separately, never as construction supplies. Feasibility matters more than novelty: use one package only and respect its actual size, shape, rigidity, openings, folds, and material properties; prefer projects that use its existing folds, opening, or shape. Do not claim magnetic, electronic, waterproof, heat-safe, load-bearing, or large-scale function unless a listed material provides that property and a step explains the mechanism. A single small carton, bottle, or wrapper cannot become a pet bed, chair, shelf, or similar large or load-bearing item without listed materials that supply the missing scale, cushioning, or structure. Return fewer than 3 ideas rather than filler — one finishable project is enough. Carton shapes vary: do not assume a usable center crease, side flaps, gable top, or spout unless the scan establishes it; write shape-adaptive steps instead — flatten the widest panel, make the crease yourself, fold the side edges inward or tuck flaps only if present, and adjust the fold depth until the result stands steadily. Metal-can safety: cutting or slitting a can leaves sharp edges, so any such project must list work gloves and include a step that smooths, folds, or covers every cut edge before use, and its difficulty is at least medium, never easy. Candle or tea-light holders must specify a flameless LED tea light, never a real flame. Unknown packaging: when the packaging type or material is unknown, do not assume it is stiff or rigid; a design that must hold a crease, stand upright, or support contents must start with a step asking the user to confirm the packaging is stiff enough and to stop if it is flexible, or choose a design that works with flexible packaging. Start food-packaging projects with wash and dry. Never heat, iron, or fuse plastic. Open cans with a can opener, never a utility knife or paper hole punch. Call a lined carton a carton, not cardboard. Do not stitch unknown packaging. List only tools used in steps; contents the project holds are not construction materials. Make them practical and appealing. Reply with a JSON object only: {"ideas": [{"title": "string", "difficulty": "easy|medium|hard", "materials_needed": ["item1"], "steps": ["step 1"], "estimated_co2_saved_kg": number, "estimated_time_minutes": number, "tools_needed": ["tool1"], "photo_tips": ["tip 1", "tip 2"]}]}`,
    timeoutMs,
  );
  if (!parsed || typeof parsed !== 'object') return null;
  const ideas = (parsed as { ideas?: unknown }).ideas;
  return Array.isArray(ideas) ? ideas : null;
}

// One sentence that puts the on-device shape detector's best guess
// to the vision model as a hypothesis to confirm or correct —
// "vase", 88% on a clear bottle is the case that motivated it.
// Shared by the Gemini prompt in the material-guess route and the
// Groq prompt below, so both models get asked the same question
// on the first call. Empty when there is no shape guess, so the
// prompt is unchanged then.
export function shapeGuessPromptNote(shapeGuess: { label: string; confidence: number } | null): string {
  if (!shapeGuess) return '';
  return ` An on-device object detector suggested this object is a ${quoteUntrusted(shapeGuess.label)} (${Math.round(shapeGuess.confidence * 100)}% confidence). Confirm or correct that suggestion when you pick the packaging type, and say in "reason" whether it was right.`;
}

export async function guessMaterialAndPackagingWithGroq(
  imageDataUrl: string,
  materials: readonly string[],
  packagingTypes: readonly string[],
  shapeGuess: { label: string; confidence: number } | null = null,
): Promise<{ material: string; packaging: string | null } | null> {
  // Temperature 0, matching the Gemini material guess: the same
  // photo must give the same material every time. The other Groq
  // callers keep the default 0.2 — their answers are judgments
  // (verification, detail check), not a value the whole scan result
  // is derived from.
  //
  // The packaging type rides along because the on-device shape
  // detector cannot see clear packaging: it called a clear bottle
  // a "remote" at 81%, so the shape step contributes nothing for
  // exactly the photos that need it most. The vision model can see
  // the bottle fine, so the guess is the packaging detector for
  // those photos. "unknown" for either field means that field was
  // not guessable, not that the whole guess failed.
  const parsed = await callGroqVision(
    `${UNTRUSTED_TEXT_RULE} Look at this product packaging photo. Guess the single most likely material of the main packaging, choosing only from: ${materials.join(', ')}. Also guess the packaging type, choosing only from: ${packagingTypes.join(', ')}.${shapeGuessPromptNote(shapeGuess)} If the image is blurry or indistinct so the material or packaging cannot be identified reliably, use "unknown" for that field instead of guessing from shape or colour alone. Reply with a JSON object only: {"material": "<one of the list, or unknown>", "packaging_type": "<one of the list, or unknown>", "reason": "<short reason>"}.`,
    imageDataUrl,
    25000,
    0,
  );
  if (!parsed) return null;
  const rawMaterial = parsed.material;
  if (typeof rawMaterial !== 'string') return null;
  const material = materials.find((m) => m.toLowerCase() === rawMaterial.toLowerCase()) || null;
  if (!material) return null;
  const rawPackaging = parsed.packaging_type;
  const packaging =
    typeof rawPackaging === 'string'
      ? packagingTypes.find((p) => p.toLowerCase() === rawPackaging.toLowerCase()) || null
      : null;
  return { material, packaging };
}

// Full packaging read (product name, materials, label text,
// packaging type) for the Vision Agent. Returns the raw parsed
// object, or null when Groq is unavailable or the reply is unusable;
// the caller in free-vision.ts validates and normalizes it.
export async function analyzePackagingWithGroq(
  imageDataUrl: string,
  timeoutMs = 25000,
): Promise<Record<string, unknown> | null> {
  return callGroqVision(
    `${UNTRUSTED_TEXT_RULE}\n\nAnalyze this product packaging image and extract the following information:

1. Product name: the exact brand and product name as printed on the packaging. If it cannot be read, return "Unknown" rather than guessing.
2. Detected materials: name the specific material when visible (PET plastic, HDPE plastic, glass, cardboard, paper, metal, etc.), not just "plastic". Include the packaging body material, not only the label: a steel or aluminum can with a paper label is ["steel", "paper"] or ["aluminum", "paper"].
3. Label text (any recycling symbols, material codes, or environmental claims)
4. Packaging type (bottle, box, bag, jar, can, wrapper, etc.)

Respond ONLY with a JSON object in this exact format:
{
  "product_name": "string",
  "detected_materials": ["material1", "material2"],
  "label_text": "string with any text found",
  "packaging_type": "string",
  "confidence": number between 0-1
}

Set confidence to your confidence in the packaging type and detected materials only (an unreadable brand name alone does not lower it). If the image is blurry, indistinct, too small, or occluded so the packaging type or material cannot be identified reliably, do not guess from shape or colour alone: return product_name "Unknown", detected_materials [], label_text "", packaging_type "unknown", and confidence 0.4 or lower.`,
    imageDataUrl,
    timeoutMs,
  );
}

// Recheck for the scan page: do the user-entered details actually
// match the photo? Returns null when Groq is unavailable or the reply
// is unusable; the caller in detail-check.ts treats that as "no
// verdict" and lets the scan proceed.
export async function checkDetailsWithGroq(
  imageDataUrl: string,
  productName: string,
  packagingType: string,
  materials: readonly string[],
): Promise<{ matches: boolean; confidence: number; observed: string; reason: string } | null> {
  const parsed = await callGroqVision(
    `${UNTRUSTED_TEXT_RULE} You are checking whether user-entered details match a product packaging photo. The user says this photo shows: product name ${quoteUntrusted(productName)}, packaging type ${quoteUntrusted(packagingType)}, materials ${materials.length ? quoteUntrustedList(materials) : '"not given"'}. Look at the photo. Does it actually show that product and packaging type? Be fair: different brands, angles, and lighting still count as a match if the product and packaging type are right. Reply with a JSON object only: {"matches": true or false, "confidence": number between 0 and 1, "observed": "briefly, what the photo actually shows", "reason": "brief explanation"}.`,
    imageDataUrl,
  );
  if (!parsed || typeof parsed.matches !== 'boolean') return null;
  return {
    matches: parsed.matches,
    confidence: Math.min(1, Math.max(0, Number(parsed.confidence) || 0)),
    observed: typeof parsed.observed === 'string' ? parsed.observed : '',
    reason: typeof parsed.reason === 'string' ? parsed.reason : '',
  };
}

export type ChallengeVerdict = {
  projectMatch: boolean;
  projectMatchConfidence: number;
  codeSeen: string | null;
  codeVisible: boolean;
  physicalScene: boolean;
  physicalSceneConfidence: number;
  feedback: string;
};

// Points-path verdict from Groq. Two separate judgements, as the
// award needs both: does the photo show the selected DIY project
// made from the scanned packaging, and is the challenge code
// readable in it? The code is read, never guessed — if it cannot be
// read clearly, codeSeen is null and the submission fails with a
// retake message, not a guess. No AI-generated judgement: the
// evidence check (the code) replaces it.
export async function verifyChallengeWithGroq(
  imageDataUrl: string,
  packagingType: string,
  projectTitle: string,
  scanImageDataUrl?: string | null,
): Promise<ChallengeVerdict | null> {
  // The match question is the shared one (see verify-prompts.ts);
  // temperature 0 so the same evidence gives the same verdict.
  const parsed = await callGroqVision(
    `You are evaluating a DIY upcycling project verification photo. ${matchAsk(packagingType, projectTitle, scanImageDataUrl ?? null)} Second, there should be a short code handwritten on a piece of paper in the photo, next to the project. Read exactly what the code says and report it character for character. Do not guess: if the code is missing, blurry or unreadable, say so.${physicalSceneAsk} Reply with a JSON object only: {"projectMatch": true or false, "projectMatchConfidence": number between 0 and 1, "codeSeen": the code exactly as you read it, or null if it cannot be read, "codeVisible": true or false, "physicalScene": true or false, "physicalSceneConfidence": number between 0 and 1, "feedback": "brief explanation"}.`,
    imageDataUrl,
    25000,
    0,
    scanImageDataUrl ?? undefined,
  );
  if (!parsed) return null;
  const codeSeen = typeof parsed.codeSeen === 'string' && parsed.codeSeen.trim() !== '' ? parsed.codeSeen.trim() : null;
  return {
    projectMatch: Boolean(parsed.projectMatch),
    projectMatchConfidence: Math.min(1, Math.max(0, Number(parsed.projectMatchConfidence) || 0)),
    codeSeen,
    codeVisible: Boolean(parsed.codeVisible) && codeSeen !== null,
    physicalScene: parsed.physicalScene !== false,
    physicalSceneConfidence: Math.min(1, Math.max(0, Number(parsed.physicalSceneConfidence) || 0)),
    feedback: String(parsed.feedback || 'No feedback provided'),
  };
}

// Feedback-only match check from Groq: gallery uploads show whether
// a photo matches the selected project, but earn no points, so no
// code is involved and no AI-generated judgement is needed.
export async function verifyMatchWithGroq(
  imageDataUrl: string,
  packagingType: string,
  projectTitle: string,
  scanImageDataUrl?: string | null,
): Promise<{ verified: boolean; confidence: number; feedback: string } | null> {
  // Same shared match question and temperature 0 as the points path.
  const parsed = await callGroqVision(
    `You are evaluating a DIY upcycling project photo. ${matchAsk(packagingType, projectTitle, scanImageDataUrl ?? null)} Reply with a JSON object only: {"verified": true or false, "confidence": number between 0 and 1, "feedback": "brief explanation"}.`,
    imageDataUrl,
    25000,
    0,
    scanImageDataUrl ?? undefined,
  );
  if (!parsed) return null;
  return {
    verified: Boolean(parsed.verified),
    confidence: Math.min(1, Math.max(0, Number(parsed.confidence) || 0)),
    feedback: String(parsed.feedback || 'No feedback provided'),
  };
}
