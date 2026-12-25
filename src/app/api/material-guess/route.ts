import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { guessMaterialAndPackagingWithGroq, shapeGuessPromptNote } from '@/lib/vision/groq-vision';
import { isGeminiBackedOff, noteGeminiQuotaHit, clearGeminiBackoff } from '@/lib/vision/gemini-backoff';
import { GEMINI_MODEL } from '@/lib/gemini-model';
import { UNTRUSTED_TEXT_RULE } from '@/lib/prompt-guard';
import { sanitizeImageDataUrl } from '@/lib/image-metadata';
import { serverDb } from '@/lib/data/supabase';
import {
  requireUser,
  overAttemptCap,
  claimAttemptWithId,
  guestPoolUsed,
  aiVelocityExceeded,
  AI_VELOCITY_MESSAGE,
  GLOBAL_AI_MESSAGE,
  guestPoolMessage,
  GUEST_DAILY_POOL,
  unauthorizedResponse,
} from '@/lib/auth/server-auth';

// Two free attempts must fit inside the free-plan function
// limit of 60s, so each gets 25s: Gemini first, then Groq.
export const maxDuration = 60;

// Gemini free-tier material guess. The key lives only in the
// server environment (GEMINI_API_KEY, set in Vercel), never in
// the browser code and never in the repo. Without a key this
// route says so plainly instead of failing silently, so the
// button can tell the user what setup is still missing.
const MODEL = GEMINI_MODEL;
const MATERIALS = [
  'glass',
  'PET plastic',
  'HDPE plastic',
  'aluminum',
  'steel',
  'cardboard',
  'paper',
  'mixed plastic',
] as const;

// The packaging types the guess may return. Same words the scan
// page's label reader looks for, so a guess and a label agree on
// the vocabulary. The on-device shape detector may suggest any
// packaging-plausible class ("vase" on a clear bottle, at 88%);
// the guess is the arbiter — the shape guess rides along in the
// call for the vision model to confirm or correct, and only a
// confirmed label is ever shown.
const PACKAGING_TYPES = [
  'bottle',
  'jar',
  'can',
  'box',
  'bag',
  'carton',
  'wrapper',
  'container',
] as const;

export async function GET() {
  // Health check only. It used to report which AI keys are
  // configured; nothing reads those flags (the scan page only POSTs
  // here), and they tell an unauthenticated caller about the
  // server's setup.
  return NextResponse.json({ ok: true });
}

// Validate the shape guess the scan page may attach to the call:
// a short object-class label and a 0–1 confidence. Anything else
// is ignored, so a bad value cannot steer the prompt.
function parseShapeGuess(value: unknown): { label: string; confidence: number } | null {
  if (!value || typeof value !== 'object') return null;
  const { label, confidence } = value as { label?: unknown; confidence?: unknown };
  if (typeof label !== 'string') return null;
  const trimmed = label.trim();
  if (!/^[a-zA-Z ]{1,30}$/.test(trimmed)) return null;
  if (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) return null;
  return { label: trimmed, confidence };
}

// Identical simultaneous guesses share one provider call.
const guessInFlight = new Map<string, Promise<{ status: number; body: unknown }>>();

export async function POST(request: NextRequest) {
  const user = await requireUser(request);
  if (!user) return unauthorizedResponse();
  let body: { image?: string; shape_guess?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }
  const key = `${user.id}:${createHash('sha256').update(body.image || '').digest('hex')}:${JSON.stringify(body.shape_guess ?? '')}`;
  const existing = guessInFlight.get(key);
  if (existing) {
    const shared = await existing;
    return NextResponse.json(shared.body, { status: shared.status });
  }
  const promise = (async () => {
    const response = await handleGuess(user, body);
    return { status: response.status, body: await response.clone().json().catch(() => ({})) };
  })();
  guessInFlight.set(key, promise);
  try {
    const result = await promise;
    return NextResponse.json(result.body, { status: result.status });
  } finally {
    guessInFlight.delete(key);
  }
}

async function handleGuess(
  user: NonNullable<Awaited<ReturnType<typeof requireUser>>>,
  body: { image?: string; shape_guess?: unknown },
) {
  const userId = user.id;

  // Daily cap on guesses: 30/day signed in, 10/day for guests.
  // The scan page calls this on every photo — the guess is now
  // also the packaging detector for clear items the on-device
  // shape model cannot see. The shape's best guess rides along
  // in the call for the vision model to confirm or correct, so
  // the guess waits for the fast local shape step first. Guests
  // get more guesses than scans (10 vs 2) because retaking a
  // photo or comparing items is normal use — the cap bounds abuse,
  // not that.
  const guessCap = user.isAnonymous ? 10 : 30;
  if (await overAttemptCap(userId, 'material_guess', 'user_actions', ['material_guess'], guessCap)) {
    return NextResponse.json(
      {
        success: false,
        error: user.isAnonymous
          ? 'Daily material-guess limit reached (10 for guest accounts). Sign in with Google for 30 a day.'
          : 'Daily material-guess limit reached (30). Try again tomorrow.',
      },
      { status: 429 },
    );
  }

  // Shared guest pool: guesses used to be outside it, so minting a
  // fresh guest bought 10 more guesses with no aggregate limit —
  // each guess costs up to two model calls. All guests together now
  // share the 40/day pool with scans and verifications.
  if (user.isAnonymous && (await guestPoolUsed()) >= GUEST_DAILY_POOL) {
    return NextResponse.json(
      { success: false, error: await guestPoolMessage() },
      { status: 429 },
    );
  }

  const rawDataUrl = body.image || '';
  if (!/^data:([^;]+);base64,(.+)$/.test(rawDataUrl)) {
    return NextResponse.json({ error: 'No image supplied' }, { status: 400 });
  }
  // Strip EXIF/metadata before the photo reaches Gemini or Groq,
  // same as the scan route: GPS/device data must not leave for an
  // AI provider. Fail closed — an image that cannot be stripped
  // (unsupported type, corrupt container) is rejected here, before
  // any attempt is claimed, rather than sent unstripped. The
  // sniffed type replaces the client-declared one.
  const dataUrl = sanitizeImageDataUrl(rawDataUrl);
  if (!dataUrl) {
    return NextResponse.json(
      { error: 'Photo could not be read. Use a JPEG, PNG or WebP photo.' },
      { status: 400 },
    );
  }
  const [, mimeType, base64] = dataUrl.match(/^data:([^;]+);base64,(.+)$/)!;

  // The scan page may attach the on-device shape detector's best
  // guess: a hypothesis for the vision model to confirm or correct
  // in this same call, not a fact. Validated above because the
  // field arrives from the client — anything malformed is ignored
  // and the prompt is unchanged.
  const shapeGuess = parseShapeGuess(body.shape_guess);

  // Claim the attempt (insert-then-count) instead of the old
  // check-then-log: two requests racing the cap check above could
  // both pass and both burn AI quota. The user_actions row stays as
  // well: it is the fallback the cap counts until the one-time SQL
  // creates usage_attempts.
  if (await aiVelocityExceeded(userId)) {
    return NextResponse.json({ success: false, error: AI_VELOCITY_MESSAGE }, { status: 429 });
  }
  const claim = await claimAttemptWithId(userId, 'material_guess', 'user_actions', ['material_guess'], guessCap, user.isAnonymous);
  if (claim.overCap) {
    return NextResponse.json(
      {
        success: false,
        error: claim.reason === 'global'
          ? GLOBAL_AI_MESSAGE
          : claim.reason === 'pool'
            ? await guestPoolMessage()
            : user.isAnonymous
              ? 'Daily material-guess limit reached (10 for guest accounts). Sign in with Google for 30 a day.'
              : 'Daily material-guess limit reached (30). Try again tomorrow.',
      },
      { status: 429 },
    );
  }

  // Log the attempt so the cap above can count it. The row carries
  // no points and no scan, and History filters by action type, so
  // it never shows up as a project. The 'material_guess' type needs
  // the one-time SQL widening the user_actions check constraint —
  // until that is run the insert fails and is logged here, and the
  // guess still works (the cap just cannot be enforced yet).
  const { error: logError } = await serverDb.from('user_actions').insert([{
    user_id: userId,
    action_type: 'material_guess',
    impact_score: 0,
  }]);
  if (logError) {
    console.error('Material-guess log error (cap unenforced until the check constraint allows material_guess):', logError);
  }

  // No Gemini key: Groq alone is still a valid attempt.
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    const guess = await guessMaterialAndPackagingWithGroq(dataUrl, MATERIALS, PACKAGING_TYPES, shapeGuess);
    if (guess) {
      return NextResponse.json({
        material: guess.material,
        packaging: guess.packaging,
        raw: guess.material,
        source: 'groq',
        note: 'This is a model guess from appearance only — please confirm it before Analyze.',
      });
    }
    return NextResponse.json(
      { error: 'Material guess unavailable. Enter it yourself.' },
      { status: 503 },
    );
  }

  // Gemini's quota is backed off: skip the dead attempt and go
  // straight to Groq, the same call the 429 branch below makes.
  if (isGeminiBackedOff()) {
    const guess = await guessMaterialAndPackagingWithGroq(dataUrl, MATERIALS, PACKAGING_TYPES, shapeGuess);
    if (guess) {
      return NextResponse.json({
        material: guess.material,
        packaging: guess.packaging,
        raw: guess.material,
        source: 'groq',
        note: 'Groq guess — confirm before Analyze.',
      });
    }
    return NextResponse.json(
      { error: 'Gemini free-tier quota reached. Try again later, or enter the material yourself.' },
      { status: 429 },
    );
  }

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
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
                {
                  text: `${UNTRUSTED_TEXT_RULE} Look at this product packaging photo. Guess the single most likely material of the main packaging, choosing only from: glass, PET plastic, HDPE plastic, aluminum, steel, cardboard, paper, mixed plastic. Also guess the packaging type, choosing only from: bottle, jar, can, box, bag, carton, wrapper, container.${shapeGuessPromptNote(shapeGuess)} Reply with a JSON object only, for example {"material": "PET plastic", "packaging_type": "bottle", "reason": "clear thin-walled bottle"}. If the image is blurry or indistinct so a field cannot be identified reliably, use "unknown" for it instead of guessing from shape or colour alone.`,
                },
                { inlineData: { mimeType, data: base64 } },
              ],
            },
          ],
          // Deterministic: the same photo must give the same material
          // every time. The default temperature samples randomly, so
          // one photo read PET on one run and mixed plastic on the
          // next — and the recyclability score follows the material,
          // so the whole result flipped with it. Temperature 0 makes
          // the guess consistent; it does not make it right, so the
          // confirm-before-Analyze step stays the safety net.
          generationConfig: { temperature: 0, maxOutputTokens: 256 },
        }),
        signal: AbortSignal.timeout(25000),
      },
    );

    if (response.status === 429) {
      // Quota is not unavailability: Groq is the second attempt,
      // and it answers while Gemini is rate-limited. Only tell the
      // user the quota is reached when both models are out. The
      // rejection also arms the backoff, so the next calls skip
      // the dead Gemini attempt entirely.
      noteGeminiQuotaHit();
      const guess = await guessMaterialAndPackagingWithGroq(dataUrl, MATERIALS, PACKAGING_TYPES, shapeGuess);
      if (guess) {
        return NextResponse.json({
          material: guess.material,
          packaging: guess.packaging,
          raw: guess.material,
          source: 'groq',
          note: 'Groq guess — confirm before Analyze.',
        });
      }
      return NextResponse.json(
        { error: 'Gemini free-tier quota reached. Try again later, or enter the material yourself.' },
        { status: 429 },
      );
    }
    if (!response.ok) {
      const guess = await guessMaterialAndPackagingWithGroq(dataUrl, MATERIALS, PACKAGING_TYPES, shapeGuess);
      if (guess) {
        return NextResponse.json({
          material: guess.material,
          packaging: guess.packaging,
          raw: guess.material,
          source: 'groq',
          note: 'Groq guess — confirm before Analyze.',
        });
      }
      // Diagnostic: surface Gemini's own status and error message
      // (never the API key) so a failed guess can actually be
      // debugged from the page instead of hiding behind a generic
      // message. The body is capped to keep the response small.
      let detail = '';
      try {
        const text = await response.text();
        try {
          const parsed = JSON.parse(text);
          detail = parsed?.error?.message || '';
        } catch {
          detail = text;
        }
      } catch {
        detail = '';
      }
      return NextResponse.json(
        {
          error: 'Gemini could not guess the material. Enter it yourself instead.',
          geminiStatus: response.status,
          geminiDetail: detail.slice(0, 300),
        },
        { status: 502 },
      );
    }

    // An answer at all proves the quota is back: clear the backoff
    // so the next call tries Gemini first again.
    clearGeminiBackoff();
    const json = await response.json();
    const raw: string =
      json?.candidates?.[0]?.content?.parts
        ?.map((p: { text?: string }) => p.text || '')
        .join(' ')
        .trim() || '';
    // The prompt asks for a JSON object, but the reply is free
    // text without a JSON response mode, so parse defensively:
    // try the object first, then fall back to the old
    // starts-with-the-material read. A packaging guess is only
    // trusted when it comes from the parsed object.
    let material: string | null = null;
    let packaging: string | null = null;
    const objectMatch = raw.match(/\{[\s\S]*\}/);
    if (objectMatch) {
      try {
        const parsed = JSON.parse(objectMatch[0]) as { material?: unknown; packaging_type?: unknown };
        const rawMaterial = parsed.material;
        if (typeof rawMaterial === 'string') {
          material = MATERIALS.find((m) => m.toLowerCase() === rawMaterial.toLowerCase()) || null;
        }
        const rawPackaging = parsed.packaging_type;
        if (typeof rawPackaging === 'string') {
          packaging = PACKAGING_TYPES.find((p) => p.toLowerCase() === rawPackaging.toLowerCase()) || null;
        }
      } catch {
        // Not usable JSON — fall through to the plain-text read.
      }
    }
    if (!material) {
      const lower = raw.toLowerCase();
      material = MATERIALS.find((m) => lower.startsWith(m.toLowerCase())) || null;
    }
    if (!material) {
      const guess = await guessMaterialAndPackagingWithGroq(dataUrl, MATERIALS, PACKAGING_TYPES, shapeGuess);
      if (guess) {
        return NextResponse.json({
          material: guess.material,
          packaging: guess.packaging,
          raw: guess.material,
          source: 'groq',
          note: 'Groq guess — confirm before Analyze.',
        });
      }
    }
    return NextResponse.json({
      material,
      packaging,
      raw,
      source: 'gemini',
      note: 'This is a model guess from appearance only — please confirm it before Analyze.',
    });
  } catch (err) {
    console.error('Material guess error:', err);
    const guess = await guessMaterialAndPackagingWithGroq(dataUrl, MATERIALS, PACKAGING_TYPES, shapeGuess);
    if (guess) {
      return NextResponse.json({
        material: guess.material,
        packaging: guess.packaging,
        raw: guess.material,
        source: 'groq',
        note: 'Groq guess — confirm before Analyze.',
      });
    }
    return NextResponse.json(
      {
        error: 'Gemini could not guess the material. Enter it yourself instead.',
        geminiDetail: String((err as Error).message || err).slice(0, 300),
      },
      { status: 502 },
    );
  }
}
