/**
 * POST /api/benchmark/material — owner-only material benchmark.
 *
 * Runs ONE image through the same material identification the
 * app uses (Gemini prompt/vocabulary from /api/material-guess,
 * Groq via guessMaterialAndPackagingWithGroq) so the TrashNet
 * eval can run against the deployment, where the provider keys
 * live, instead of needing keys on a laptop.
 *
 * Auth: owner token, benchmark scope — X-Benchmark-Token (or
 * the legacy X-Backup-Token header) must equal BENCHMARK_TOKEN,
 * or BACKUP_TOKEN while BENCHMARK_TOKEN is unset.
 * No token, no access — there is no public path here.
 *
 * Body: { image: "data:image/jpeg;base64,...",
 *         provider?: "gemini" | "groq" | "auto" }  (default auto)
 * Explicit provider = that provider only, no fallback, so a
 * per-provider benchmark measures one model. Auto = Gemini
 * first, Groq fallback, like the app.
 *
 * Hard caps: one image per request, image size capped like the
 * scan route, and BENCHMARK_DAILY_CAP calls per rolling 24h
 * claimed in ai_metrics before any AI runs (in-memory fallback
 * per instance when the table is unreachable). The image is
 * EXIF-stripped before any provider sees it, fail closed.
 *
 * Returns { provider, model, material, materials,
 * primary_material, secondary_materials, item, construction,
 * separability, packaging_type, condition, prompt_version,
 * uncertain, latency_ms, daily_cap: { limit, used }, plus the
 * disposal engine's fields }.
 * Prompt reverted 2026-12-28 to prior disposal-guidance
 * wording (physical-observation-v1 regressed paired-96);
 * material/materials is the benchmark vocabulary via
 * benchmarkMaterialForObservation — a model "trash" answer
 * is a positive residual read. material is null and
 * uncertain true when the primary material is "unknown";
 * materials is then [] — an abstention, scored separately,
 * never as trash.
 */
import { NextRequest, NextResponse } from 'next/server';
import { ownerTokenMatches } from '@/lib/backup/backup-auth';
import { assessDisposal } from '@/lib/disposal';
import { checkedDisposal } from '@/lib/disposal-output';
import { serverDb } from '@/lib/data/supabase';
import { sanitizeImageDataUrl } from '@/lib/image-metadata';
import { GEMINI_MODEL } from '@/lib/gemini-model';
import { buildMaterialGuessPrompt, parsePhysicalObservation, benchmarkMaterialForObservation, MATERIAL_PROMPT_VERSION, type PhysicalObservation } from '@/lib/vision/material-prompt';
import { guessMaterialAndPackagingWithGroq } from '@/lib/vision/groq-vision';
import {
  isGeminiBackedOff,
  noteGeminiQuotaHit,
  clearGeminiBackoff,
} from '@/lib/vision/gemini-backoff';
import {
  BENCHMARK_DAILY_CAP,
  BENCHMARK_WINDOW_MS,
  benchmarkOverCap,
  claimBenchmarkInMemory,
} from '@/lib/benchmark-cap';
import { recordAiMetric } from '@/lib/alerts';

// Two provider attempts must fit the 60s function limit.
export const maxDuration = 60;

// Same vocabulary as /api/material-guess so benchmark numbers
// describe the shipped guess, not a benchmark-only prompt.
const MATERIALS = [
  'glass',
  'PET plastic',
  'HDPE plastic',
  'aluminum',
  'steel',
  'cardboard',
  'paper',
  'mixed plastic',
  'trash',
] as const;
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
// Same ceiling as the scan route's image.
const MAX_IMAGE_CHARS = 3_000_000;

type Provider = 'gemini' | 'groq';
type Guess = { observation: PhysicalObservation };

const groqModel = () => process.env.GROQ_VISION_MODEL || 'qwen/qwen3.8-27b';

/**
 * Claim one of today's benchmark calls. Returns calls used in
 * the window including this one, or null when over the cap.
 * The claim row lands before counting, so concurrent requests
 * see each other; a rejected claim stays logged (the attempt
 * was made), matching claimAttemptWithId.
 */
async function claimBenchmarkCall(provider: string): Promise<number | null> {
  const since = new Date(Date.now() - BENCHMARK_WINDOW_MS).toISOString();
  try {
    const { error } = await serverDb
      .from('ai_metrics')
      .insert([{ route: 'benchmark', outcome: 'claim', provider }]);
    if (error) throw error;
    // Exact head count: fetching cap+1 claim rows (1001 at the
    // temporary benchmark cap) put a needless payload on every
    // call's critical path before the provider even started.
    const { count, error: countError } = await serverDb
      .from('ai_metrics')
      .select('id', { count: 'exact', head: true })
      .eq('route', 'benchmark')
      .eq('outcome', 'claim')
      .gte('created_at', since);
    if (countError || count === null) throw countError ?? new Error('claim count unavailable');
    const used = count;
    return benchmarkOverCap(used) ? null : used;
  } catch {
    // Table missing/unreachable: cap this instance in memory.
    return claimBenchmarkInMemory() ? -1 : null;
  }
}

async function guessWithGemini(dataUrl: string): Promise<Guess | null> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || isGeminiBackedOff()) return null;
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  const [, mimeType, base64] = match;
  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text: buildMaterialGuessPrompt(MATERIALS, PACKAGING_TYPES),
                },
                { inlineData: { mimeType, data: base64 } },
              ],
            },
          ],
          generationConfig: { temperature: 0, maxOutputTokens: 256 },
        }),
        signal: AbortSignal.timeout(25000),
      },
    );
    if (response.status === 429) {
      noteGeminiQuotaHit();
      return null;
    }
    if (!response.ok) return null;
    clearGeminiBackoff();
    const json = await response.json();
    const raw: string =
      json?.candidates?.[0]?.content?.parts
        ?.map((p: { text?: string }) => p.text || '')
        .join(' ')
        .trim() || '';
    const objectMatch = raw.match(/\{[\s\S]*\}/);
    if (!objectMatch) return null;
    const observation = parsePhysicalObservation(
      JSON.parse(objectMatch[0]), MATERIALS, PACKAGING_TYPES);
    // A parsed answer with primary "unknown" is still an
    // answer (an abstention, scored separately), not a
    // provider failure and never trash.
    if (!observation) return null;
    if (!observation.primary_material && !observation.uncertain) return null;
    return { observation };
  } catch {
    return null;
  }
}

async function guessWithGroq(dataUrl: string): Promise<Guess | null> {
  const guess = await guessMaterialAndPackagingWithGroq(dataUrl, MATERIALS, PACKAGING_TYPES);
  return guess ? { observation: guess.observation } : null;
}

export async function POST(request: NextRequest) {
  if (!ownerTokenMatches('benchmark', request.headers.get('x-benchmark-token') ?? request.headers.get('x-backup-token'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  let body: { image?: unknown; provider?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }
  const requested = body.provider === undefined ? 'auto' : body.provider;
  if (requested !== 'auto' && requested !== 'gemini' && requested !== 'groq') {
    return NextResponse.json(
      { error: 'provider must be "gemini", "groq" or "auto"' },
      { status: 400 },
    );
  }
  const rawDataUrl = typeof body.image === 'string' ? body.image : '';
  if (!/^data:([^;]+);base64,(.+)$/.test(rawDataUrl)) {
    return NextResponse.json({ error: 'No image supplied' }, { status: 400 });
  }
  if (rawDataUrl.length > MAX_IMAGE_CHARS) {
    return NextResponse.json({ error: 'Image too large' }, { status: 413 });
  }
  // Strip EXIF/metadata before any provider, fail closed —
  // same rule as scan/material-guess.
  const dataUrl = sanitizeImageDataUrl(rawDataUrl);
  if (!dataUrl) {
    return NextResponse.json(
      { error: 'Photo could not be read. Use a JPEG, PNG or WebP photo.' },
      { status: 400 },
    );
  }

  const claimStarted = Date.now();
  const used = await claimBenchmarkCall(requested);
  const claimMs = Date.now() - claimStarted;
  if (used === null) {
    return NextResponse.json(
      { error: `Benchmark daily cap reached (${BENCHMARK_DAILY_CAP}/day). Try again tomorrow.` },
      { status: 429 },
    );
  }

  const started = Date.now();
  let provider: Provider | null = null;
  let guess: Guess | null = null;
  if (requested === 'gemini' || requested === 'auto') {
    guess = await guessWithGemini(dataUrl);
    if (guess) provider = 'gemini';
  }
  if (!guess && (requested === 'groq' || requested === 'auto')) {
    guess = await guessWithGroq(dataUrl);
    if (guess) provider = 'groq';
  }
  const latencyMs = Date.now() - started;
  // Per-attempt provenance: the exact deployed commit that
  // served this call, so attempt logs never pool prompt/commit
  // versions unattributed. Null locally, never invented.
  const commitSha = process.env.VERCEL_GIT_COMMIT_SHA || '';
  const deployedCommit = /^[0-9a-f]{40}$/i.test(commitSha)
    ? commitSha.toLowerCase() : null;
  if (!guess || !provider) {
    recordAiMetric('benchmark', 'error', { latencyMs, provider: requested, unavailable: true, cacheHit: false });
    return NextResponse.json(
      { error: 'Benchmark provider unavailable', provider: requested, latency_ms: latencyMs,
        claim_ms: claimMs, prompt_version: MATERIAL_PROMPT_VERSION, deployed_commit: deployedCommit },
      { status: 503 },
    );
  }
  // Provider known, but guess helpers discard token usage: uncosted_no_tokens.
  recordAiMetric('benchmark', 'ok', { latencyMs, provider, cacheHit: false });
  const obs = guess.observation;
  const benchmarkMaterial = benchmarkMaterialForObservation(obs);
  return NextResponse.json(
    {
      provider,
      model: provider === 'gemini' ? GEMINI_MODEL : groqModel(),
      // Benchmark vocabulary (explicit mapping, see header).
      material: benchmarkMaterial,
      materials: benchmarkMaterial ? [benchmarkMaterial] : [],
      // Physical observation, as reported by the model.
      primary_material: obs.primary_material,
      secondary_materials: obs.secondary_materials,
      item: obs.item,
      construction: obs.construction,
      separability: obs.separability,
      packaging_type: obs.packaging_type,
      condition: obs.condition,
      prompt_version: MATERIAL_PROMPT_VERSION,
      ...checkedDisposal(assessDisposal(obs.primary_material, obs.condition, {
        item: [obs.item,
          obs.construction === 'inseparable_composite'
            ? 'inseparable composite' : null].filter(Boolean).join(', ') || null,
        packagingType: obs.packaging_type,
      })),
      uncertain: obs.uncertain,
      latency_ms: latencyMs,
      claim_ms: claimMs,
      deployed_commit: deployedCommit,
      daily_cap: { limit: BENCHMARK_DAILY_CAP, used: used > 0 ? used : null },
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
