/**
 * DIY Creative Agent
 *
 * Generates upcycling ideas for a packaging type + materials, using
 * the free vision path: Gemini first, Groq second (same order as
 * the material guess and the vision agent). This used to call
 * Insforge's AI gateway (openai/gpt-4o-mini), which is paid-gated —
 * the same path the vision agent was moved off of. Every scan and
 * every "Get different ideas" refresh goes through here, so the
 * gateway was billing on the app's most common action.
 *
 * The prompt and the idea shape are unchanged — only the model call
 * moved. Temperature stays 0.7: ideas are suggestions, so variation
 * is the point (it is what makes "Get different ideas" return
 * different ideas).
 *
 * There is deliberately NO fallback set of ideas: the project is
 * AI-driven, so when both models fail the agent returns no ideas
 * and an error, and the scan stops instead of showing generic
 * template ideas.
 */

import { generateIdeasWithGroq, generatePhotoTipsForIdeas } from '../vision/groq-vision';
import { constraintsPromptNote, NO_FILTERS, stepRequiredItems, withEffectiveRequirements, type DiyFilters } from '../diy-filters';
import { filterFeasibleIdeas } from '../diy-feasibility';
import { isGeminiBackedOff, noteGeminiQuotaHit, clearGeminiBackoff } from '../vision/gemini-backoff';
import { GEMINI_MODEL } from '../gemini-model';
import { RETRY_DELAY_MS, shouldRetryAfterFailure } from '../vision/retry-policy';
import type { DIYIdea } from '../data/supabase';
import { UNTRUSTED_TEXT_RULE, quoteUntrusted, quoteUntrustedList } from '../prompt-guard';
import { diyConditionNote } from '../disposal';
import type { MaterialCondition } from '../vision/material-prompt';


function buildPrompt(packagingType: string, detectedMaterials: string[], constraints: DiyFilters = NO_FILTERS, avoidTitles: readonly string[] = [], condition: MaterialCondition | null = null): string {
  return `
You are a creative DIY upcycling expert. Given the following packaging information:

Packaging Type: ${quoteUntrusted(packagingType)}
Materials: ${quoteUntrustedList(detectedMaterials)}${diyConditionNote(condition)}

${UNTRUSTED_TEXT_RULE}

Generate up to 3 creative upcycling ideas that transform this packaging waste into useful items.${constraintsPromptNote(constraints)}${avoidTitles.length ? ` Do not repeat these previous ideas or close variants of them: ${quoteUntrustedList(avoidTitles)}.` : ''} Each idea must be a different project from the others.

For each idea, provide:
1. A catchy title
2. Difficulty level (easy, medium, or hard)
3. Materials needed (besides the packaging itself)
4. Step-by-step instructions (3-5 steps)
5. Estimated CO2 saved in kg (realistic estimate based on diverting this waste, under 5 kg — a single project saves well under that)
6. Estimated time in minutes for one person to finish the project (a realistic number, e.g. 10 for a quick no-tools project, 60 for an involved one)
7. Tools needed (besides the packaging itself), e.g. scissors, glue gun, paintbrush — an empty list when no tools are needed
8. Photo tips for verifying the finished project: 2-3 short tips naming what must be visible in the verification photo — the key parts of this project, e.g. the wick and the water reservoir for a self-watering planter. Do not mention the handwritten code: the app already explains that separately.

Every step may only use the packaging itself and items from that idea's own materials_needed and tools_needed lists — never name a supply in a step that is not in those lists. Any object the project is used on, in, around, or attached to counts as a material and must be listed, even when it is not consumed — for example a plant pot, box, tin, or handle. A step that is purely decorative (it only makes the project look nicer) must end with (optional). List each item once: a tool goes only in tools_needed, never in materials_needed. materials_needed is construction materials only — items consumed or incorporated into the project, each counted once with no duplicate variants (not both "tape" and "electrical tape"). Tools and protective gear (gloves, goggles) go in tools_needed. Items the finished project merely holds (pens, cards, a tea light) are not construction materials; list them in materials_needed only so they are shown separately, never as construction supplies.

Feasibility matters more than novelty. Use one package only and respect its actual size, shape, rigidity, openings, folds, and material properties; prefer projects that use its existing folds, opening, or shape. Do not claim magnetic, electronic, waterproof, heat-safe, load-bearing, or large-scale function unless a listed material provides that property and a step explains the mechanism. A single small carton, bottle, or wrapper cannot become a pet bed, chair, shelf, or similar large or load-bearing item without listed materials that supply the missing scale, cushioning, or structure. Return fewer than 3 ideas rather than filler — one finishable project is enough. Carton shapes vary: do not assume a usable center crease, side flaps, gable top, or spout unless the scan establishes it; write shape-adaptive steps instead — flatten the widest panel, make the crease yourself, fold the side edges inward or tuck flaps only if present, and adjust the fold depth until the result stands steadily. Metal-can safety: cutting or slitting a can leaves sharp edges, so any such project must list work gloves and include a step that smooths, folds, or covers every cut edge before use, and its difficulty is at least medium, never easy. Candle or tea-light holders must specify a flameless LED tea light, never a real flame. Unknown packaging: when the packaging type or material is unknown, do not assume it is stiff or rigid; a design that must hold a crease, stand upright, or support contents must start with a step asking the user to confirm the packaging is stiff enough and to stop if it is flexible, or choose a design that works with flexible packaging. Start food-packaging projects with wash and dry. Never heat, iron, or fuse plastic. Open cans with a can opener, never a utility knife or paper hole punch. Call a lined carton a carton, not cardboard. Do not stitch unknown packaging. List only tools used in steps; contents the project holds are not construction materials.

Think step by step about each idea and make them practical and appealing.

Respond ONLY with a JSON array in this exact format:
[
  {
    "title": "string",
    "difficulty": "easy|medium|hard",
    "materials_needed": ["item1", "item2"],
    "steps": ["step 1", "step 2", "step 3"],
    "estimated_co2_saved_kg": number,
    "estimated_time_minutes": number,
    "tools_needed": ["tool1", "tool2"],
    "photo_tips": ["tip 1", "tip 2"]
  }
]
`;
}

// One retry, but only when the first attempt failed FAST (under
// 10s) AND transiently (5xx or a fast exception): a 429 means the
// quota is exhausted and will not recover in 1.5s — retrying it
// just burns budget the Groq fallback needs. (Gemini has been
// quota-out since Nov 14, so the retry was pure waste on every
// scan.) A 25s timeout means the model is slow — retrying that
// would add another 25s and push the scan past the route's 60s
// limit (vision alone can take 40s, so the budget is already
// tight). The retry costs nothing when the first attempt succeeds.
async function generateIdeasWithGemini(
  packagingType: string,
  detectedMaterials: string[],
  deadlineMs?: number,
  constraints: DiyFilters = NO_FILTERS,
  avoidTitles: readonly string[] = [],
  condition: MaterialCondition | null = null,
): Promise<unknown[] | null> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  // Gemini's quota is backed off: skip the dead attempt and let
  // the caller fall straight through to Groq.
  if (isGeminiBackedOff()) return null;
  const remainingMs = () =>
    deadlineMs === undefined ? Infinity : deadlineMs - Date.now();
  // Last HTTP status seen, so the retry below can tell a quota
  // failure (429, never worth retrying) from a transient one.
  let lastStatus: number | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const attemptStarted = Date.now();
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          // Clamped to the scan's shared budget: an unclamped 25s
          // attempt (plus a retry) after a 40s vision step is what
          // pushed scans past the route's 60s limit.
          signal: AbortSignal.timeout(
            Math.min(25000, Math.max(5000, remainingMs() - 5000)),
          ),
          body: JSON.stringify({
            contents: [{ parts: [{ text: buildPrompt(packagingType, detectedMaterials, constraints, avoidTitles, condition) }] }],
            generationConfig: {
              temperature: 0.7,
              maxOutputTokens: 2048,
              responseMimeType: 'application/json',
            },
          }),
        },
      );
      if (!response.ok) {
        lastStatus = response.status;
        if (response.status === 429) noteGeminiQuotaHit();
        console.error('Gemini DIY status:', response.status);
      } else {
        // An answer at all proves the quota is back: clear the
        // backoff so the next call tries Gemini first again.
        clearGeminiBackoff();
        const json = await response.json();
        const raw: string =
          json?.candidates?.[0]?.content?.parts
            ?.map((part: { text?: string }) => part.text || '')
            .join(' ')
            .trim() || '';
        const jsonMatch = raw.match(/\[[\s\S]*\]/);
        if (jsonMatch) {
          const parsed: unknown = JSON.parse(jsonMatch[0]);
          if (Array.isArray(parsed)) return parsed;
        }
      }
    } catch (err) {
      console.error('Gemini DIY error:', err);
    }
    // Retry only a fast transient failure (see above): a slow
    // timeout means the model is busy, and another 25s would blow
    // the 60s budget. Also only when the shared budget still has
    // room for it.
    const retryable = lastStatus === null || lastStatus >= 500;
    if (attempt === 0 && retryable && Date.now() - attemptStarted < 10000 && remainingMs() > 25000) {
      await new Promise((r) => setTimeout(r, 1500));
    } else {
      break;
    }
  }
  return null;
}

// Validate and sanitize a model's ideas. The CO2 number is clamped:
// /api/verify scores points from it (10 + CO2 x 20), so a hallucinated
// 500 kg would mint points with no attacker involved.
// Supplies a step may name without being listed. These are
// decorative by nature — stones, sand, glitter and the like are
// dressing, not structure — so when a step names one that the
// idea's own materials and tools lists never mention, the step is
// marked optional instead of silently demanding a supply the user
// was never told to have. The prompt (above) tells the model not
// to do this at all; this is the backstop for when it does anyway.
// Required non-decorative items named only in a step are handled
// separately by withEffectiveRequirements below, which adds them
// to materials_needed or tools_needed. A step that also names a
// required item is never relabeled optional just because it names
// a decorative one too.
const DECORATIVE_SUPPLIES = [
  'stones', 'pebbles', 'sand', 'glitter', 'beads', 'ribbon',
  'moss', 'shells', 'gravel', 'sequins', 'stickers', 'gems', 'crystals',
];

function labelOptionalSteps(materials: string[], tools: string[], steps: string[]): string[] {
  const listed = [...materials, ...tools].join(' ').toLowerCase();
  return steps.map((step) => {
    const lower = step.toLowerCase();
    if (lower.includes('(optional)')) return step;
    const required = stepRequiredItems({
      materials_needed: [],
      tools_needed: [],
      steps: [step],
    });
    if (required.materials.length > 0 || required.tools.length > 0) return step;
    const namesUnlistedDecor = DECORATIVE_SUPPLIES.some(
      (supply) => lower.includes(supply) && !listed.includes(supply),
    );
    return namesUnlistedDecor ? `${step} (optional)` : step;
  });
}

export function validateIdeas(
  ideas: unknown,
  packagingType: string = 'unknown',
  detectedMaterials: readonly string[] = [],
): DIYIdea[] | null {
  if (!Array.isArray(ideas) || ideas.length === 0) return null;
  const validated = (ideas as Record<string, unknown>[]).map((idea) => {
    const toolsNeeded: string[] = Array.isArray(idea.tools_needed)
      ? (idea.tools_needed as unknown[]).filter((t): t is string => typeof t === 'string' && t.trim() !== '')
      : [];
    // A tool listed under both headings shows up twice on the
    // project page (supplies list and tools list) and pollutes the
    // supplies picker, which ranks on materials only. The prompts
    // now say to list each item once; the backstop drops a materials
    // entry that exactly matches a tools entry (same words, ignoring
    // case and surrounding space) — the item stays listed, under
    // tools. Exact match only: a near-miss like "drill bit" next to
    // "drill" is left alone, since string matching cannot tell a
    // real material from a tool variant.
    const toolNames = new Set(toolsNeeded.map((t) => t.trim().toLowerCase()));
    const materialsNeeded: string[] = Array.isArray(idea.materials_needed)
      ? (idea.materials_needed as unknown[]).filter((m): m is string => typeof m === 'string' && m.trim() !== '' && !toolNames.has(m.trim().toLowerCase()))
      : [];
    const steps: string[] = Array.isArray(idea.steps)
      ? (idea.steps as unknown[]).filter((s): s is string => typeof s === 'string' && s.trim() !== '')
      : [];
    // Add any required object, supply, or tool the steps name but
    // the model's lists omitted, so the stored idea, the card, the
    // project page, and the filters all agree on what is needed.
    return withEffectiveRequirements({
    title: typeof idea.title === 'string' && idea.title ? idea.title : 'Untitled Project',
    difficulty: ['easy', 'medium', 'hard'].includes(idea.difficulty as string)
      ? (idea.difficulty as 'easy' | 'medium' | 'hard')
      : 'medium' as const,
    materials_needed: materialsNeeded,
    steps: labelOptionalSteps(materialsNeeded, toolsNeeded, steps),
    estimated_co2_saved_kg:
      typeof idea.estimated_co2_saved_kg === 'number'
        ? Math.min(Math.max(idea.estimated_co2_saved_kg, 0), 5)
        : 0.5,
    // Time is an estimate the user filters on, so a missing or
    // absurd value stays null instead of a made-up default: the
    // results page says "Time not listed" and a time filter skips
    // it. A reported time is clamped to a sane range (5–240 min).
    estimated_time_minutes:
      typeof idea.estimated_time_minutes === 'number' &&
      Number.isFinite(idea.estimated_time_minutes)
        ? Math.min(Math.max(Math.round(idea.estimated_time_minutes), 5), 240)
        : null,
    tools_needed: toolsNeeded,
    photo_tips: Array.isArray(idea.photo_tips)
      ? (idea.photo_tips as unknown[]).filter((t): t is string => typeof t === 'string' && t.trim() !== '')
      : [],
    });
  });
  // Drop clear physical mismatches before storage or display:
  // fewer ideas is better than a project the user cannot finish.
  // An empty array (not null) means the model answered but every
  // idea failed feasibility, so the caller can try the other model.
  // The same project twice in one batch is one idea, not two:
  // dedupe by normalized title before feasibility filtering.
  const seenTitles = new Set<string>();
  const deduped = validated.filter((idea) => {
    const key = idea.title.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!key || seenTitles.has(key)) return false;
    seenTitles.add(key);
    return true;
  });
  return filterFeasibleIdeas(deduped, packagingType, detectedMaterials);
}

export async function runDIYAgent(
  packagingType: string,
  detectedMaterials: string[],
  deadlineMs?: number,
  constraints: DiyFilters = NO_FILTERS,
  avoidTitles: readonly string[] = [],
  condition: MaterialCondition | null = null,
): Promise<{ ideas: DIYIdea[]; error: Error | null }> {
  try {
    const remainingMs = () =>
      deadlineMs === undefined ? Infinity : deadlineMs - Date.now();
    const geminiIdeas = validateIdeas(
      await generateIdeasWithGemini(packagingType, detectedMaterials, deadlineMs, constraints, avoidTitles, condition),
      packagingType,
      detectedMaterials,
    );
    if (geminiIdeas && geminiIdeas.length > 0) return { ideas: geminiIdeas, error: null };

    // Too little time left in the scan's budget for a second model
    // call: return the error instead of starting a Groq call
    // Vercel would kill mid-flight.
    if (remainingMs() <= 12000) {
      throw new Error('DIY generation ran out of time (Gemini failed and too little time remains for a second attempt)');
    }

    // Up to 25s for the Groq ideas call, clamped to the shared
    // budget so a slow call still ends inside the deadline.
    // Groq first attempts fail transiently (and a first batch can
    // come back all-infeasible), so retry once automatically when
    // the budget allows instead of showing no project cards.
    let groqIdeas: DIYIdea[] | null = null;
    let sawGroqAnswer = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      const attemptStarted = Date.now();
      const attemptIdeas = validateIdeas(
        await generateIdeasWithGroq(
          packagingType,
          detectedMaterials,
          Math.min(25000, Math.max(5000, remainingMs() - 5000)),
          constraints,
          avoidTitles,
          condition,
        ),
        packagingType,
        detectedMaterials,
      );
      if (attemptIdeas !== null) sawGroqAnswer = true;
      if (attemptIdeas && attemptIdeas.length > 0) {
        groqIdeas = attemptIdeas;
        break;
      }
      if (
        attempt === 0 &&
        shouldRetryAfterFailure(Date.now() - attemptStarted, remainingMs())
      ) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
        continue;
      }
      groqIdeas = attemptIdeas;
      break;
    }
    if (groqIdeas && groqIdeas.length > 0) return { ideas: groqIdeas, error: null };
    if (geminiIdeas !== null || sawGroqAnswer) {
      throw new Error('DIY generation produced no feasible ideas for this packaging');
    }

    throw new Error('Free DIY generation unavailable (Gemini and Groq both failed)');
  } catch (error) {
    console.error('DIY Agent error:', error);

    // No fallback ideas: the project is AI-driven, so generic
    // template ideas are worse than stopping. The caller (the
    // coordinator, or the diy-ideas route) turns this error into
    // a plain "AI unavailable, try again later" message.
    return { ideas: [], error: error as Error };
  }
}

// Photo tips for ideas stored before photo_tips existed, generated
// lazily on first open and stored back. Groq-only, deliberately:
// tips are a background fill, not a scan-critical generation, and
// Gemini has been quota-out since Nov 14 (the backoff would skip
// it anyway). A failed call returns null and the ideas are served
// without tips — the next open retries.
export async function generatePhotoTips(
  ideas: { title: string; materials_needed: string[]; steps: string[] }[],
): Promise<string[][] | null> {
  try {
    return await generatePhotoTipsForIdeas(ideas, 15000);
  } catch (error) {
    console.error('Photo tips error:', error);
    return null;
  }
}
