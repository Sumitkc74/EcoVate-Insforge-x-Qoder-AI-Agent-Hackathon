/**
 * Free-tier vision for the Vision Agent (replaces Insforge paid AI).
 *
 * The Vision Agent used to call Insforge's AI gateway
 * (openai/gpt-4o-mini), which is paid-gated on the free plan and
 * failed with "Invalid anon key". This module tries the two free
 * options the app already uses, in the same order as the
 * material-guess route: Gemini first, Groq second. Groq is only asked
 * when Gemini failed or its read was vague/unsure, and then on a
 * shorter 15s timeout, so both attempts still fit inside the scan
 * route's 60s function limit.
 *
 * Either model is asked for the same JSON the old Vision Agent
 * asked for: product name, materials, label text, packaging type,
 * confidence. The reply is validated the same way (product name and
 * packaging type are required), so the coordinator's handling of a
 * failed vision call does not change.
 */

import { analyzePackagingWithGroq } from './groq-vision';
import { mergeVisionWithHints, isVagueVision } from './vision-merge';
import { isGeminiBackedOff, noteGeminiQuotaHit, clearGeminiBackoff } from './gemini-backoff';
import { GEMINI_MODEL } from '../gemini-model';
import { RETRY_DELAY_MS, shouldRetryAfterFailure } from './retry-policy';
import { buildPackagingVisionPrompt, parsePhysicalObservation, EXTRA_PHYSICAL_MATERIALS, type Construction, type MaterialCondition, type Separability } from './material-prompt';

export interface FreeVisionResult {
  product_name: string;
  detected_materials: string[];
  label_text: string;
  packaging_type: string;
  confidence: number;
  condition?: MaterialCondition | null;
  // Physical observation (item 2): disposal is derived from
  // these by the engine, never reported by the model.
  primary_material?: string | null;
  secondary_materials?: string[];
  item?: string | null;
  construction?: Construction;
  separability?: Separability;
}


// Shorter than the full first attempt (25s): the second opinion only
// runs when the first read was weak, and both attempts still have to
// fit inside the scan route's 60s function limit.
const SECOND_OPINION_TIMEOUT_MS = 15000;

// The packaging types a vision read may return. Anything else is
// not a packaging type the rest of the app understands ("a clear
// plastic bottle", "pouch", "metal") — it becomes 'unknown' instead
// of flowing through as free text and silently scoring as
// mixed plastic downstream.
const KNOWN_PACKAGING_TYPES = [
  'bottle',
  'jar',
  'can',
  'box',
  'bag',
  'carton',
  'wrapper',
  'container',
] as const;

// Materials the research agent knows. A generic "plastic" is the
// mixed-plastic default; anything unrecognised is dropped, not
// defaulted — the coordinator flags the material as unknown instead
// of presenting a guess as a reading.
const KNOWN_MATERIALS = [
  'PET plastic',
  'HDPE plastic',
  'glass',
  'aluminum',
  'steel',
  'paper',
  'cardboard',
  'mixed plastic',
  'bioplastic',
  // Restored prior prompt: a clearly non-recyclable item is
  // a positive "trash" read; [] means material unknown.
  // Physical residual materials (film, foam, textile…) stay
  // recognised for replies that name them.
  'trash',
  ...EXTRA_PHYSICAL_MATERIALS,
] as const;

const VISION_PROMPT = buildPackagingVisionPrompt();
// Validate + normalize a model's reply. Returns null when the reply
// is unusable (not JSON, or missing the product name). The packaging
// type is validated against the known list and materials against the
// known materials — anything else is dropped or marked unknown,
// never passed through as free text for the research agent to
// silently score as mixed plastic.
function normalizeVision(parsed: unknown): FreeVisionResult | null {
  if (!parsed || typeof parsed !== 'object') return null;
  const p = parsed as Record<string, unknown>;
  const product =
    typeof p['product_name'] === 'string' ? p['product_name'].trim() : '';
  const rawPackaging =
    typeof p['packaging_type'] === 'string'
      ? p['packaging_type'].trim().toLowerCase()
      : '';
  if (!product || !rawPackaging) return null;
  const packaging = (KNOWN_PACKAGING_TYPES as readonly string[]).includes(rawPackaging)
    ? rawPackaging
    : 'unknown';
  const rawMaterials: (string | null)[] = Array.isArray(p['detected_materials'])
    ? p['detected_materials']
        .filter((m): m is string => typeof m === 'string')
        .map((m) => {
          const lower = m.trim().toLowerCase();
          if (!lower) return null;
          const known = KNOWN_MATERIALS.find(
            (k) => k.toLowerCase() === lower || lower.includes(k.toLowerCase()),
          );
          if (known) return known;
          if (lower === 'plastic') return 'mixed plastic';
          return null;
        })
    : [];
  const materials = rawMaterials
    .filter((m): m is string => m !== null)
    .filter((m, i, arr) => arr.indexOf(m) === i);
  // A specific plastic and the generic default are the same claim
  // twice: "PET plastic, mixed plastic" would split the
  // recyclability 50/50 and score a PET bottle at ~63% instead of
  // 85%. Keep only the specific one.
  const specificPlastic = materials.some((m) => m === 'PET plastic' || m === 'HDPE plastic');
  const legacyDetected = specificPlastic
    ? materials.filter((m) => m !== 'mixed plastic')
    : materials;
  // Physical observation is authoritative when present:
  // detected_materials is [primary, ...secondary], so a
  // laminated pouch reads paper + plastic film (inseparable),
  // not "trash". Legacy replies without the new fields fall
  // back to the detected list, primary = first entry.
  const obs = parsePhysicalObservation(p, KNOWN_MATERIALS, KNOWN_PACKAGING_TYPES);
  const hasObservation = typeof p['primary_material'] === 'string';
  const detected_materials = hasObservation && obs?.primary_material
    ? [obs.primary_material, ...obs.secondary_materials]
    : hasObservation
      ? []
      : legacyDetected;
  return {
    product_name: product.slice(0, 100),
    detected_materials,
    label_text: typeof p['label_text'] === 'string' ? p['label_text'] : '',
    packaging_type: packaging,
    condition: obs?.condition ?? null,
    primary_material: hasObservation
      ? obs?.primary_material ?? null
      : detected_materials[0] ?? null,
    secondary_materials: hasObservation
      ? obs?.secondary_materials ?? []
      : detected_materials.slice(1),
    item: obs?.item ?? null,
    construction: obs?.construction ?? 'unknown',
    separability: obs?.separability ?? 'unknown',
    confidence: Math.min(1, Math.max(0, Number(p['confidence']) || 0)),
  };
}

async function analyzePackagingWithGemini(
  imageDataUrl: string,
  timeoutMs = 25000,
): Promise<FreeVisionResult | null> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  const match = imageDataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  const [, mimeType, base64] = match;
  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: VISION_PROMPT },
                { inlineData: { mimeType, data: base64 } },
              ],
            },
          ],
          generationConfig: { maxOutputTokens: 512 },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    if (!response.ok) {
      if (response.status === 429) noteGeminiQuotaHit();
      console.error('Gemini vision status:', response.status);
      return null;
    }
    // An answer at all proves the quota is back: clear the backoff
    // so the next call tries Gemini first again.
    clearGeminiBackoff();
    const json = await response.json();
    const raw: string =
      json?.candidates?.[0]?.content?.parts
        ?.map((part: { text?: string }) => part.text || '')
        .join(' ')
        .trim() || '';
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    return normalizeVision(JSON.parse(jsonMatch[0]));
  } catch (err) {
    console.error('Gemini vision error:', err);
    return null;
  }
}

// Gemini first, Groq second. If Gemini's read is vague or unsure,
// ask Groq for a second opinion and keep the more specific answer
// (Groq is the authority, Gemini fills in where Groq is vague).
// The extra Groq call only happens when the first read is weak.
// Throws only when neither free option produced a usable read, so the
// caller can tell the user to fill the fields in by hand instead.
//
// deadlineMs (epoch ms, from the scan route) is the shared budget
// for the whole scan: without it the steps' timeouts added up to
// ~145s against the route's 60s limit and Vercel killed the scan
// mid-flight. Each attempt is clamped to the time remaining, and
// the second opinion is skipped when too little time is left.
export async function analyzePackagingWithFreeVision(
  imageDataUrl: string,
  deadlineMs?: number,
): Promise<FreeVisionResult> {
  const remainingMs = () =>
    deadlineMs === undefined ? Infinity : deadlineMs - Date.now();
  // Too little time left for even a short attempt: fail fast so the
  // caller falls back to the on-device results instead of burning
  // the last seconds on a call Vercel would kill anyway.
  if (remainingMs() < 8000) {
    throw new Error(
      'Free vision ran out of time (Gemini and Groq both too slow for this scan). Fill in the product name and packaging type yourself, then tap Analyze again.',
    );
  }
  const geminiTimeout = Math.min(25000, Math.max(5000, remainingMs() - 5000));
  // Gemini's quota is backed off: skip the dead attempt and let
  // Groq answer first instead of second.
  const skippedGemini = isGeminiBackedOff();
  const gemini = skippedGemini
    ? null
    : await analyzePackagingWithGemini(imageDataUrl, geminiTimeout);
  if (gemini && !isVagueVision(gemini)) return gemini;
  if (!skippedGemini && remainingMs() < 20000) {
    if (gemini) return gemini;
    throw new Error(
      'Free vision is unavailable right now (Gemini and Groq both failed). Fill in the product name and packaging type yourself, then tap Analyze again.',
    );
  }
  // When Gemini was skipped, Groq is the first attempt, not a
  // second opinion, so it gets the first attempt's budget instead
  // of the shorter second-opinion timeout.
  const groqTimeout = skippedGemini
    ? Math.min(25000, Math.max(5000, remainingMs() - 5000))
    : Math.min(
        SECOND_OPINION_TIMEOUT_MS,
        Math.max(5000, remainingMs() - 5000),
      );
  const groqStarted = Date.now();
  let groq = normalizeVision(
    await analyzePackagingWithGroq(imageDataUrl, groqTimeout),
  );
  // Groq first attempts fail transiently often enough that a
  // manual retry usually succeeds (lined carton and metal can
  // both failed first attempt in QA). Retry once automatically
  // when the shared deadline still has room.
  if (!groq && shouldRetryAfterFailure(Date.now() - groqStarted, remainingMs())) {
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    groq = normalizeVision(
      await analyzePackagingWithGroq(
        imageDataUrl,
        Math.min(25000, Math.max(5000, remainingMs() - 5000)),
      ),
    );
  }
  if (groq) {
    const merged = mergeVisionWithHints(groq, gemini ?? {});
    // The merged answer is only as confident as its weakest source:
    // Groq's confidence used to be replaced by the max of the two,
    // so a Gemini "Unknown" at 0.95 handed its confidence to Groq's
    // different answer.
    return {
      ...merged,
      confidence: Math.min(groq.confidence, gemini?.confidence ?? groq.confidence),
    };
  }
  if (gemini) return gemini;
  throw new Error(
    'Free vision is unavailable right now (Gemini and Groq both failed). Fill in the product name and packaging type yourself, then tap Analyze again.',
  );
}
