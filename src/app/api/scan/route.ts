import { recordAiMetric } from '@/lib/alerts';
/**
 * POST /api/scan
 * 
 * Coordinator Agent endpoint that orchestrates Vision → Research.
 * DIY ideas are NOT generated here: they load separately on the
 * results page via /api/diy-ideas, so a failed idea generation
 * can never fail the scan. Accepts an image file, runs the
 * identification pipeline, and returns results.
 */

import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { runCoordinatorAgent } from '@/lib/agents';
import { runResearchAgent } from '@/lib/agents/research-agent';
import { serverDb } from '@/lib/data/supabase';
import { uploadImage, imageUrlForDisplay } from '@/lib/data/storage';
import { checkDetailsAgainstPhoto, DETAIL_MISMATCH_CONFIDENCE } from '@/lib/vision/detail-check';
import { sanitizeImageDataUrl } from '@/lib/image-metadata';
import { acquireLock } from '@/lib/inflight-lock';
import { decideScanDedupe } from '@/lib/scan-dedupe';
import { parsePackagingSizeBand } from '@/lib/emission-factors';
import {
  degradedPersistenceWarning,
  selectScanColumnsWithFallback,
  writeScanRowWithFallback,
  OPTIONAL_SCAN_COLUMN_MIGRATION,
} from '@/lib/scan-persistence';
import { warnMissingMigration } from '@/lib/migration-status';
import {
  assertServiceKey,
  requireUser,
  overAttemptCap,
  claimAttemptWithId,
  refundAttemptCapped,
  aiVelocityExceeded,
  AI_VELOCITY_MESSAGE,
  GLOBAL_AI_MESSAGE,
  guestPoolUsed,
  GUEST_DAILY_POOL,
  guestPoolMessage,
  unauthorizedResponse,
  handleRouteError,
  type AuthedUser,
} from '@/lib/auth/server-auth';

// Diagnostic marker: GET /api/scan returns this version, so a live
// check can prove which code the deployed site is actually running.
// Bump it on every diagnostic change.
export const SCAN_API_VERSION = 'imgcheck16-decoupled-diy';

export async function GET() {
  return NextResponse.json({ ok: true, version: SCAN_API_VERSION });
}

// Upload the photo to storage. Kept separate so the scan route can
// start it in parallel with the AI coordinator instead of after it:
// the upload needs only the photo, not the AI result.
async function uploadScanImage(
  base64Image: string,
  userId: string,
): Promise<{ imageUrl: string | null; imageUploadError: string | null }> {
  // Convert base64 to file for storage upload. The failure is
  // returned in the response (imageUploadError) instead of only
  // being logged server-side: previously the scan was saved with
  // no photo and nothing told the user why History showed a
  // placeholder.
  try {
    // Extract base64 data and mime type
    const base64Match = base64Image.match(/^data:(.*?);base64,(.*)$/);
    if (!base64Match) {
      throw new Error('Invalid base64 image format');
    }

    const mimeType = base64Match[1] || 'image/jpeg';
    const base64Data = base64Match[2];

    // Use Buffer for base64 decoding (works in Edge runtime)
    const byteArray = Buffer.from(base64Data, 'base64');
    const blob = new Blob([byteArray], { type: mimeType });
    const file = new File([blob], 'scan.jpg', { type: mimeType });

    const { url, error: uploadError } = await uploadImage(file, `scans/${userId}`);
    if (uploadError) {
      return { imageUrl: null, imageUploadError: uploadError.message };
    }
    return { imageUrl: url, imageUploadError: null };
  } catch (uploadErr) {
    console.error('Image upload error:', uploadErr);
    // Continue without image URL - non-critical error
    return { imageUrl: null, imageUploadError: (uploadErr as Error).message };
  }
}

// Ensure the public.users row exists: scans.user_id is a foreign
// key to public.users(id), and new sign-ins never get a row there
// (the callback's client-side profile insert is blocked by RLS,
// which has no INSERT policy for users). Without this row the scan
// insert fails on the foreign key and history stays empty, even
// with the server-side client that bypasses RLS. Returns an error
// message for the response, or null. Kept separate so it can run
// in parallel with the AI coordinator.
async function ensureUserProfile(user: AuthedUser): Promise<string | null> {
  try {
    // Identity comes from the validated session, never the body:
    // the old code took name/email/avatar from the request, so
    // anyone could rewrite any user's profile row by scanning as
    // them.
    const userEmail = user.email || `${user.id}@ecovate.local`;
    // ignoreDuplicates: a plain upsert overwrites EVERY column on
    // conflict, so this used to reset sustainability_score to 0 on
    // every scan — wiping points a user had already earned (e.g. the
    // 35 merged legacy points). With ignoreDuplicates, an existing
    // row is left untouched and the 0 score only applies to a
    // brand-new user row.
    const { error: profileError } = await serverDb
      .from('users')
      .upsert([{
        id: user.id,
        email: userEmail,
        // Anonymous accounts have no email to derive a name from,
        // so they fall back to 'Guest' (or the name they chose).
        name: user.name || (user.isAnonymous ? 'Guest' : userEmail.split('@')[0]),
        avatar: user.avatar,
        sustainability_score: 0,
      }], { onConflict: 'id', ignoreDuplicates: true });
    if (profileError) {
      console.error('Profile upsert error:', profileError);
      return 'Profile could not be saved.';
    }
    return null;
  } catch (profileErr) {
    console.error('Profile upsert exception:', profileErr);
    return 'Profile could not be saved.';
  }
}

// Research figures are estimates: when the research step failed
// there is no figure at all, and storing 0 presented a fabricated
// "0 kg / 0%" as a measured result. Null means unavailable, and the
// results page says so instead of showing a zero.
function researchValue(value: number | null | undefined): number | null {
  return typeof value === 'number' ? value : null;
}

// A dropped optional column is a missing migration, not a
// silent degrade: warn the owner (once per hour per column,
// plus the migration alert) naming the SQL file that adds it,
// while the response exposes the degraded save to the user.
function warnDroppedScanFields(droppedFields: readonly string[]): void {
  for (const field of droppedFields) {
    const migration = OPTIONAL_SCAN_COLUMN_MIGRATION[field];
    if (migration) {
      warnMissingMigration(
        `scans.${field}`,
        `not present yet; run ${migration}; scans are saving without ${field}`,
      );
    } else {
      console.warn(`[scan-persistence] scans.${field} missing; saving without it`);
    }
  }
}

export async function POST(request: NextRequest) {
  try {
    assertServiceKey();
    const user = await requireUser(request);
    if (!user) return unauthorizedResponse();
    const body = await request.json();
    // Serialize identical simultaneous scans: both used to miss
    // dedupe and each spend AI + a charge. The follower waits,
    // then dedupe returns the leader's saved scan.
    const image = typeof body.image === 'string' ? body.image : '';
    const lockKey = image
      ? `scan:${user.id}:${createHash('sha256').update(image).digest('hex')}:${body.product_name ?? ''}|${body.packaging_type ?? ''}|${JSON.stringify(body.materials ?? '')}`
      : null;
    const releaseUser = await acquireLock(`user-work:${user.id}`);
    const release = lockKey ? await acquireLock(lockKey) : null;
    try {
      return await handleScan(user, body);
    } finally {
      release?.();
      releaseUser();
    }
  } catch (error) {
    return handleRouteError(error, 'Scan API error:');
  }
}

async function handleScan(user: AuthedUser, body: Record<string, unknown>) {
  try {
    const userId = user.id;
    const base64Image = body.image as string;

    if (typeof base64Image !== 'string' || !base64Image) {
      return NextResponse.json({ error: 'No image provided' }, { status: 400 });
    }

    // Server-side size guard: the client downscales to 1024px before
    // sending, so a legitimate scan is well under this. Without it a
    // multi-megabyte body reached the AI calls and storage before
    // anything checked its size (Vercel's 4.5 MB platform limit was
    // the only guard).
    const MAX_SCAN_IMAGE_CHARS = 3_000_000;
    if (base64Image.length > MAX_SCAN_IMAGE_CHARS) {
      return NextResponse.json(
        { error: 'Photo too large. Use a smaller photo.' },
        { status: 413 },
      );
    }

    // Strip EXIF/metadata before the photo reaches any AI
    // provider (vision coordinator, detail recheck) or storage:
    // GPS/device data in the original must not leave for
    // Gemini/Groq. Fail closed — an image that cannot be
    // stripped (unsupported type, corrupt container) is
    // rejected here rather than sent unstripped. The dedupe
    // hash below stays on the submitted bytes so re-scanning
    // the identical photo still dedupes. Caveat: the EXIF
    // orientation tag goes with the metadata and pixels are
    // not rotated, so a small photo that relied on it can be
    // read rotated (see lib/image-metadata.ts).
    const sanitizedImage = sanitizeImageDataUrl(base64Image);
    if (!sanitizedImage) {
      return NextResponse.json(
        { error: 'Photo could not be read. Use a JPEG, PNG or WebP photo.' },
        { status: 400 },
      );
    }

    const submittedMaterials = Array.isArray(body.materials)
      ? body.materials.filter((m: unknown): m is string => typeof m === 'string')
      : typeof body.materials === 'string'
        ? body.materials.split(',').map((m: string) => m.trim()).filter(Boolean)
        : [];
    const submittedProduct = typeof body.product_name === 'string' ? body.product_name.trim() : '';
    const submittedCondition = (['clean','contaminated','mixed_materials','unknown'].includes(body.material_condition as string) ? body.material_condition : null) as 'clean'|'contaminated'|'mixed_materials'|'unknown'|null;
    const submittedPackaging = typeof body.packaging_type === 'string' ? body.packaging_type.trim() : '';

    const submittedSize = parsePackagingSizeBand(body.packaging_size);

    // Same-photo dedupe: re-scanning the identical photo returns
    // the stored scan with no AI call and no attempt spent.
    // Product/packaging/materials changes invalidate it (fresh
    // analysis); a condition or size change recalculates the
    // deterministic parts (disposal, material score, weight/CO2e)
    // and persists them — see lib/scan-dedupe.ts. The disposal
    // columns need migration 0016, packaging_size_band 0017 and
    // disposal_input 0020; until a column exists the select
    // drops only that named column (lib/scan-persistence.ts)
    // and dedupe still answers from the rest, with disposal
    // recalculated from whatever condition was submitted. The
    // dropped fields are exposed in the response, never silent.
    const imageHash = createHash('sha256').update(base64Image).digest('hex');
    try {
      const dedupeOutcome = await selectScanColumnsWithFallback(
        ['id', 'product_name', 'materials', 'carbon_footprint', 'recyclability_score',
          'image_url', 'diy_ideas', 'scan_source', 'scan_error', 'material_condition',
          'disposal_recommendation', 'packaging_size_band', 'disposal_input',
          'corrected_weight_kg', 'corrected_material_breakdown'],
        async (columns) => {
          const { data, error } = await serverDb
            .from('scans')
            .select(columns)
            .eq('user_id', userId)
            .eq('image_hash', imageHash)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();
          return { data, error };
        },
      );
      const existing = dedupeOutcome.data;
      const dedupeError = dedupeOutcome.error;
      const droppedReadFields = dedupeOutcome.droppedFields;
      warnDroppedScanFields(droppedReadFields);
      if (!dedupeError && existing && !(existing as { scan_error?: string | null }).scan_error) {
        const row = existing as unknown as Record<string, unknown>;
        const { data: action } = await serverDb
          .from('user_actions')
          .select('packaging_type')
          .eq('scan_id', row.id as string)
          .eq('action_type', 'scanned')
          .maybeSingle();
        const packagingType = (action as { packaging_type?: string } | null)?.packaging_type || 'unknown';
        const materials = Array.isArray(row.materials) ? (row.materials as string[]) : [];
        const decision = decideScanDedupe(row, packagingType, {
          productName: submittedProduct,
          packagingType: submittedPackaging,
          materials: submittedMaterials,
          materialCondition: submittedCondition,
        });
        if (decision.invalidate) throw new Error('details changed');
        const storedSize = parsePackagingSizeBand(row.packaging_size_band);
        const sizeChanged = submittedSize !== 'unknown' && submittedSize !== storedSize;
        const effectiveSize = sizeChanged ? submittedSize : storedSize;
        // Preserve a saved user correction across the re-scan:
        // research prices weight/shares/footprint/score on the
        // corrected basis, exactly as /api/diy-ideas does on a
        // return trip. Without this the deduped answer (and a
        // condition/size update persisted from it) reverted to
        // the assumed weight/split.
        const research = await runResearchAgent(materials, packagingType, {
          materialUnknown: materials.length === 1 && materials[0].toLowerCase() === 'mixed plastic',
          corrected: decision.corrected,
          sizeBand: effectiveSize,
        });
        // Re-decide with the recomputed research score: the
        // material score is independent of condition/disposal,
        // and recomputing repairs legacy rows whose stored
        // score was zeroed by a non-recycle disposal route.
        const finalDecision = decideScanDedupe(row, packagingType, {
          productName: submittedProduct,
          packagingType: submittedPackaging,
          materials: submittedMaterials,
          materialCondition: submittedCondition,
        }, research.result?.recyclability_score ?? null);
        // Persist a condition/size change so History, the
        // results page and points pricing (which re-read the
        // scan row) see the same figures this answer carries.
        // A missing optional column drops only itself: derived
        // disposal fields (disposal_input / disposal_recommendation,
        // recomputed on reopen) may degrade with the loss exposed
        // in the response, but the condition/size the figures are
        // priced from must land or the answer would split from
        // stored state — that still fails closed below.
        let droppedUpdateFields: string[] = [];
        if (decision.conditionChanged || sizeChanged) {
          const update: Record<string, unknown> = {
            material_condition: decision.materialCondition,
            disposal_recommendation: decision.disposal.disposal_recommendation,
            disposal_input: decision.disposalInput,
            recyclability_score: finalDecision.recyclabilityScore,
            carbon_footprint: research.result?.carbon_footprint_kg ?? row.carbon_footprint,
          };
          if (effectiveSize !== 'unknown') update.packaging_size_band = effectiveSize;
          // Critical fields are declared up front: if the
          // database lacks the condition (or the size being
          // changed), the helper refuses the drop-and-retry, so
          // NO part of this update lands — previously derived
          // fields saved and only then did the route 503,
          // splitting stored condition from stored figures.
          const updateOutcome = await writeScanRowWithFallback(update, async (rowToWrite) => {
            const { data, error } = await serverDb
              .from('scans').update(rowToWrite).eq('id', row.id as string).eq('user_id', userId)
              .select('id');
            return { data, error };
          }, {
            criticalColumns: [
              'material_condition',
              ...(sizeChanged ? ['packaging_size_band'] : []),
            ],
          });
          droppedUpdateFields = updateOutcome.droppedFields;
          warnDroppedScanFields(droppedUpdateFields);
          const criticalDropped = updateOutcome.criticalDroppedFields ?? [];
          if (updateOutcome.error || criticalDropped.length > 0) {
            // Never report a correction as saved when it was not:
            // History/points re-read the row, so serving the new
            // figures would split the answer from stored state.
            console.warn('Deduped scan condition/size update not stored:',
              (updateOutcome.error as { message?: string } | null)?.message
              || `missing column(s): ${criticalDropped.join(', ')}`);
            return NextResponse.json({
              success: false,
              error: 'Your change could not be saved. Please try again.',
              scanSaved: true,
              correctionSaved: false,
              persistenceDegraded: true,
              droppedFields: [...new Set([...droppedReadFields, ...droppedUpdateFields])],
              saveWarning: degradedPersistenceWarning(
                [...new Set([...droppedReadFields, ...droppedUpdateFields])]),
            }, { status: 503 });
          }
        }
        const droppedFields = [...new Set([...droppedReadFields, ...droppedUpdateFields])];
        return NextResponse.json({
          success: true,
          scanId: row.id,
          deduped: true,
          data: {
            product_name: row.product_name,
            packaging_type: packagingType,
            detected_materials: materials,
            label_text: '',
            carbon_footprint_kg: research.result?.carbon_footprint_kg ?? row.carbon_footprint,
            recyclability_score: finalDecision.recyclabilityScore,
            estimated_weight_kg: research.result?.estimated_weight_kg ?? null,
            weight_estimate: research.result?.weight_estimate ?? null,
            packaging_size_band: effectiveSize,
            material_condition: decision.materialCondition,
            disposal: decision.disposal,
            disposal_input: decision.disposalInput,
            material_breakdown: research.result?.material_breakdown ?? [],
            material_breakdown_basis: research.result?.material_breakdown_basis ?? 'unknown',
            material_breakdown_estimated: research.result?.material_breakdown_estimated ?? false,
            material_breakdown_note: research.result?.material_breakdown_note ?? 'Material split unknown, so no shares are shown.',
            corrected_weight_kg: decision.corrected?.weightKg ?? null,
            corrected_material_breakdown: decision.corrected?.breakdown ?? null,
            diy_ideas: Array.isArray(row.diy_ideas) ? row.diy_ideas : [],
            scan_source: row.scan_source ?? undefined,
            material_unknown: materials.length === 1 && materials[0].toLowerCase() === 'mixed plastic',
          },
          version: SCAN_API_VERSION,
          scanSaved: true,
          // Fully saved only when nothing was dropped; a degraded
          // save (e.g. disposal_input missing pre-0020) says so.
          correctionSaved: droppedFields.length === 0,
          persistenceDegraded: droppedFields.length > 0,
          droppedFields,
          saveWarning: degradedPersistenceWarning(droppedFields),
          imageUrl: await imageUrlForDisplay(typeof row.image_url === 'string' ? row.image_url : null),
        });
      }
    } catch {
      // Dedupe is an optimization: any failure runs the scan.
    }

    // Daily cap on scans: 30/day signed in, 2/day anonymous. Each
    // scan burns AI quota, so an account cannot script unlimited scans.
    // The cap counts attempts, not surviving scans rows — deleting a
    // scan used to refund the quota (scan, delete, scan again).
    const scanCap = user.isAnonymous ? 2 : 30;
    // Independent pre-checks run together; claimAttemptWithId
    // below remains the enforcement, these only fail fast.
    const [scanOverCap, guestPool] = await Promise.all([
      overAttemptCap(userId, 'scan', 'scans', null, scanCap),
      user.isAnonymous ? guestPoolUsed() : Promise.resolve(0),
    ]);
    if (scanOverCap) {
      return NextResponse.json(
        {
          success: false,
          error: user.isAnonymous
            ? 'Daily scan limit reached (2 for guest accounts). Sign in with Google for 30 a day.'
            : 'Daily scan limit reached (30). Try again tomorrow.',
        },
        { status: 429 },
      );
    }

    // Shared guest pool: all guests together get 40 scans +
    // verifications a day. Once it is used up, guest scans stop for
    // the day; signed-in users are unaffected.
    if (user.isAnonymous && guestPool >= GUEST_DAILY_POOL) {
      return NextResponse.json(
        { success: false, error: await guestPoolMessage() },
        { status: 429 },
      );
    }

    // Optional manual details: when product name + packaging type are
    // supplied, the coordinator skips Vision AI entirely (free-plan path).
    const manualMaterials = Array.isArray(body.materials)
      ? body.materials
      : typeof body.materials === 'string'
        ? body.materials.split(',').map((m: string) => m.trim()).filter(Boolean)
        : [];
    const rawHints =
      body.hints && typeof body.hints === 'object'
        ? (body.hints as Record<string, unknown>)
        : {};
    const hintMaterials = Array.isArray(rawHints.materials)
      ? rawHints.materials.filter(
          (m): m is string => typeof m === 'string' && m.trim() !== '',
        )
      : [];
    const manual = {
      product_name: typeof body.product_name === 'string' ? body.product_name : undefined,
      packaging_type: typeof body.packaging_type === 'string' ? body.packaging_type : undefined,
      detected_materials: manualMaterials,
      label_text: typeof body.label_text === 'string' ? body.label_text : undefined,
      material_condition: submittedCondition,
      packaging_size_band: submittedSize,
      hints: {
        product_name:
          typeof rawHints.product_name === 'string'
            ? rawHints.product_name
            : undefined,
        packaging_type:
          typeof rawHints.packaging_type === 'string'
            ? rawHints.packaging_type
            : undefined,
        detected_materials: hintMaterials,
        label_text:
          typeof rawHints.label_text === 'string'
            ? rawHints.label_text
            : undefined,
      },
    };

    // Shared time budget for the whole scan: 50s of the route's 60s
    // function limit. The steps used to run with independent
    // timeouts that added up to ~145s worst case, and Vercel killed
    // the scan mid-flight. Vision and DIY clamp their attempts to
    // this deadline and skip second attempts when it is nearly up.
    const deadlineMs = Date.now() + 50000;

    // The coordinator (AI), the photo upload, the profile upsert
    // and the detail recheck are independent, so they run together.
    // The recheck used to run first and alone (up to 40s) before
    // the coordinator even started. Running it in parallel means a
    // confidently-rejected scan wastes the coordinator's work — but
    // the common case no longer pays the recheck's time on top of
    // the coordinator's, which is what kept scans near the limit.
    // A rejected scan is still not logged as an attempt (below).
    //
    // The scan streams its answer: the coordinator reports each
    // real stage as it starts, and the client shows it while the
    // analysis runs. The stream's final event carries the exact
    // response the old single JSON reply did — same shape, same
    // status — so the client handles it the same way. Early
    // failures above (bad image, caps) still answer plain JSON:
    // nothing has started yet, so there is no progress to report.
    // The flow below runs inside runScan so the stream can report
    // its stages; its returns are { status, body }, not responses.
    const runScan = async (
      sendStep: (step: 'identifying' | 'saving') => void,
    ): Promise<{ status: number; body: unknown }> => {
    // Velocity limit, then claim BEFORE any AI runs: parallel
    // requests used to all pass the early cap check, burn vision
    // calls, and only then get rejected by the claim. A mismatch
    // (422) or AI failure refunds the claim (capped per day).
    if (await aiVelocityExceeded(userId)) {
      return { status: 429, body: { success: false, error: AI_VELOCITY_MESSAGE } };
    }
    const claim = await claimAttemptWithId(userId, 'scan', 'scans', null, scanCap, user.isAnonymous);
    if (claim.overCap) {
      return { status: 429, body: {
          success: false,
          error: claim.reason === 'global'
            ? GLOBAL_AI_MESSAGE
            : claim.reason === 'pool'
              ? await guestPoolMessage()
              : user.isAnonymous
                ? 'Daily scan limit reached (2 for guest accounts). Sign in with Google for 30 a day.'
                : 'Daily scan limit reached (30). Try again tomorrow.',
        } };
    }
    console.log('Starting Coordinator Agent...');
    const scanStartedAt = Date.now();
    const coordinatorPromise = runCoordinatorAgent(sanitizedImage, manual, deadlineMs, (step) => sendStep(step)).then((r) => {
      // scan_source says whether a provider ran at all:
      // manual/on-device scans cost no provider call (explicit
      // zero); ai_vision rows are uncosted_no_tokens until the
      // coordinator returns token counts (it discards usage).
      const scanSource = r.data?.scan_source ?? null;
      recordAiMetric('scan', r.success ? 'ok' : 'error', {
        latencyMs: Date.now() - scanStartedAt,
        source: scanSource,
        cacheHit: false,
        noProviderCall: scanSource === 'manual' || scanSource === 'on_device',
      });
      return r;
    });
    const uploadPromise = uploadScanImage(sanitizedImage, userId);
    const profilePromise = ensureUserProfile(user);
    const detailPromise: Promise<Awaited<ReturnType<typeof checkDetailsAgainstPhoto>> | null> =
      manual.product_name && manual.packaging_type
        ? checkDetailsAgainstPhoto(sanitizedImage, {
            productName: manual.product_name,
            packagingType: manual.packaging_type,
            materials: manualMaterials,
          })
        : Promise.resolve(null);

    const [coordinatorResult, check] = await Promise.all([
      coordinatorPromise,
      detailPromise,
    ]);

    // The analysis is done; what is left is claiming the attempt
    // and saving the scan. Say so, so the last message is not
    // still "Generating DIY ideas…".
    sendStep('saving');

    // Recheck hand-entered details against the photo. The coordinator
    // skips vision entirely when a product name + packaging type are
    // supplied, so without this anything random could be entered and
    // saved as a scan. A confident mismatch (85%+, the same bar as
    // verification) stops the scan and tells the user what the AI
    // actually sees, so they can correct the details or retake the
    // photo from a different angle. An unsure verdict, or vision
    // being unavailable, never blocks the scan.
    let detailWarning: string | null = null;
    if (check) {
      if (!check.matches && check.confidence >= DETAIL_MISMATCH_CONFIDENCE) {
        await refundAttemptCapped(claim.attemptId, userId, 'scan', scanCap);
        return { status: 422, body: {
          success: false,
          mismatch: true,
          error: `AI identified it as ${check.observed || 'something else'}, not ${manual.product_name} (${manual.packaging_type}) — edit the details or retake the photo.`,
          observed: check.observed,
          reason: check.reason,
          confidence: check.confidence,
        } };
      }
      if (!check.matches) {
        detailWarning = `AI identified it as ${check.observed || 'something else'} — check the name and packaging.`;
      }
    }

    // Honest degradation note: when vision was down and the scan was
    // built from the on-device results instead, say so on the results
    // page rather than presenting it as a full AI read.
    const visionFallback = coordinatorResult.errors.some((e) =>
      e.includes('using on-device results'),
    )
      ? 'AI vision unavailable — on-device reading used. Check details.'
      : null;

    if (!coordinatorResult.success && !coordinatorResult.data) {
      // No scan data came back (the AI failed): refund exactly the
      // row this request claimed, so the failed scan does not cost
      // the user one of their daily scans — or one of the shared
      // guest pool's. The refund deletes by the claimed id + user,
      // never another attempt, and fails silently if already gone.
      // A scan that returned results (including partial data with
      // warnings) keeps its row and still counts.
      await refundAttemptCapped(claim.attemptId, userId, 'scan', scanCap);
      // The failed attempt is recorded, not dropped: a scan that
      // fails here used to leave nothing behind — no History row,
      // no photo, no error — so the user could not tell what
      // happened to it. The row carries scan_error (the plain
      // message) and the already-uploaded photo, and History shows
      // it as a failed scan with a Retry action. No points, no DIY
      // ideas, no CO2 figures: nothing is invented for a scan that
      // never ran. The upload and the profile upsert ran in
      // parallel with the coordinator, so both are done by now in
      // the common case; await them here so the row can carry the
      // photo (and satisfy the users foreign key).
      const failedScanError = coordinatorResult.errors.join('; ') || 'Scan failed';
      const [{ imageUrl: failedImageUrl }, failedProfileError] = await Promise.all([
        uploadPromise,
        profilePromise,
      ]);
      let failedScanId: string | null = null;
      try {
        const failedScanData: Record<string, unknown> = {
          user_id: userId,
          // product_name is NOT NULL: keep the name the user typed
          // when the scan ran on manual details, otherwise a plain
          // marker (History renders the failed card from scan_error,
          // not from this value).
          product_name: manual.product_name?.trim() || 'Scan failed',
          materials: manualMaterials,
          carbon_footprint: null,
          recyclability_score: null,
          image_url: failedImageUrl,
          packaging_type: manual.packaging_type?.trim() || null,
          label_text: manual.label_text?.trim() || null,
          diy_ideas: [],
          scan_error: failedScanError,
        };
        const { data: failedScan, error: failedInsertError } = await serverDb
          .from('scans')
          .insert([failedScanData])
          .select('id')
          .single();
        if (failedInsertError) throw failedInsertError;
        failedScanId = (failedScan as { id?: string } | null)?.id ?? null;
      } catch (failedInsertErr) {
        // The scan_error column needs the one-time SQL adding it;
        // until it is run, the insert fails (42703) and the failure
        // is reported exactly as before — no record, no second
        // error for the user. The real reason stays in the log.
        console.error('Failed scan could not be recorded in History:', failedInsertErr);
      }
      if (failedProfileError) console.error('Profile upsert error:', failedProfileError);
      return { status: 500, body: {
        success: false,
        // Surface the real reason instead of a generic failure: the
        // frontend previously showed only "Scan failed" for every 500.
        error: failedScanError,
        errors: coordinatorResult.errors,
        executionTimeMs: coordinatorResult.executionTimeMs,
        // The History row for this attempt, when one was recorded:
        // the scan page links to it so the user can retry from there.
        failedScanId,
      } };
    }

    const { imageUrl, imageUploadError } = await uploadPromise;

    // Diagnostic fields: previously a failed scan insert was only
    // logged server-side (logs are not reachable here) and the client
    // silently fell back to a temporary ID, so the real error was
    // invisible. Return it in the response instead.
    const profileErrorMsg: string | null = await profilePromise;
    let dbErrorMsg: string | null = null;

    // Save scan to database. The DIY ideas are stored with the scan,
    // so "Add DIY" later shows the same three ideas the results page
    // showed — instead of generating a fresh set every time. Some
    // columns need one-time migrations (diy_ideas, scan_source,
    // image_hash, 0016 disposal, packaging_size_band, 0020
    // disposal_input); until one exists, the insert drops only
    // that named column and retries (lib/scan-persistence.ts) —
    // unrelated fields are never dropped with it — and the
    // response exposes the degraded save instead of hiding it.
    const scanData: Record<string, unknown> = {
      user_id: userId,
      product_name: coordinatorResult.data!.product_name,
      materials: coordinatorResult.data!.detected_materials,
      carbon_footprint: researchValue(coordinatorResult.data!.carbon_footprint_kg),
      recyclability_score: researchValue(coordinatorResult.data!.recyclability_score),
      image_url: imageUrl,
      diy_ideas: coordinatorResult.data!.diy_ideas || [],
      material_condition: coordinatorResult.data!.material_condition ?? null,
      disposal_recommendation: coordinatorResult.data!.disposal?.disposal_recommendation ?? null,
      disposal_input: coordinatorResult.data!.disposal_input ?? null,
      ...(submittedSize !== 'unknown' ? { packaging_size_band: submittedSize } : {}),
      image_hash: imageHash,
      ...(coordinatorResult.data!.scan_source
        ? { scan_source: coordinatorResult.data!.scan_source }
        : {}),
    };

    let scanId: string | null = null;
    let droppedFields: string[] = [];

    try {
      const insertOutcome = await writeScanRowWithFallback(scanData, async (rowToWrite) => {
        const { data, error } = await serverDb
          .from('scans')
          .insert([rowToWrite])
          .select()
          .single();
        return { data, error };
      });
      droppedFields = insertOutcome.droppedFields;
      warnDroppedScanFields(droppedFields);
      if (insertOutcome.error) {
        dbErrorMsg = 'Scan could not be saved to History.';
        console.error('Database error:', insertOutcome.error);
      } else if (insertOutcome.data) {
        scanId = (insertOutcome.data as { id: string }).id;
      }
    } catch (dbErr) {
      dbErrorMsg = 'Scan could not be saved to History.';
      console.error('Database insert error:', dbErr);
    }

    // Log user action. The packaging type is stored here too, so
    // "Add DIY" later does not have to re-read the stored photo
    // with vision to recover it (see /api/diy-ideas). The column
    // needs the one-time SQL from Nov 12 — until it exists, the
    // insert falls back to the columns that do, same as /api/actions.
    try {
      const actionRow: Record<string, unknown> = {
        user_id: userId,
        scan_id: scanId,
        action_type: 'scanned',
        impact_score: 0,
        image_url: imageUrl,
      };
      const packagingType = coordinatorResult.data!.packaging_type;
      if (packagingType) actionRow.packaging_type = packagingType;
      const { error: actionError } = await serverDb.from('user_actions').insert([actionRow]);
      if (actionError && /packaging_type|42703/.test(
        `${(actionError as { code?: string }).code || ''} ${(actionError as { message?: string }).message || ''}`,
      )) {
        const { packaging_type: _dropped, ...fallbackRow } = actionRow;
        await serverDb.from('user_actions').insert([fallbackRow]);
      } else if (actionError) {
        console.error('Action log error:', actionError);
      }
    } catch (actionErr) {
      console.error('Action log error:', actionErr);
    }

    // Generate a fallback scanId if database insert failed
    if (!scanId) {
      scanId = `temp_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    }

    return { status: 200, body: {
      success: true,
      scanId: scanId,
      data: coordinatorResult.data,
      errors: coordinatorResult.errors.length > 0 ? coordinatorResult.errors : undefined,
      executionTimeMs: coordinatorResult.executionTimeMs,
      version: SCAN_API_VERSION,
      scanSaved: scanId !== null && !scanId.startsWith('temp_'),
      saveError: dbErrorMsg,
      // Degraded persistence is exposed, never silent: the row
      // saved, but these fields could not be stored (a migration
      // such as 0020 has not run yet).
      persistenceDegraded: droppedFields.length > 0,
      droppedFields,
      saveWarning: degradedPersistenceWarning(droppedFields),
      profileError: profileErrorMsg,
      // Signed for display: the stored URL is the unsigned proxy
      // form, and a scan photo must only render on a short-lived
      // signed link.
      imageUrl: await imageUrlForDisplay(imageUrl),
      imageUploadError,
      detailWarning,
      visionFallback,
    } };
    };

    // Stream the scan: step events as the coordinator reports
    // them, then the runScan answer as the final event. A send
    // that fails means the client left (e.g. the 55s timeout) —
    // swallow it so the scan still runs to completion server-side
    // and saves exactly as a plain request would.
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const send = (event: unknown) => {
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          } catch {
            // Client disconnected; keep running.
          }
        };
        try {
          const { status, body } = await runScan((step) => send({ step }));
          send({ done: true, status, body });
        } catch (streamError) {
          // An unexpected failure mid-stream must not leave the
          // client hanging on the spinner: answer as a 500 final
          // event, the same shape as the old JSON error.
          console.error('Scan stream error:', streamError);
          send({ done: true, status: 500, body: { success: false, error: 'Something went wrong. Please try again.' } });
        }
        try {
          controller.close();
        } catch {
          // Already closed.
        }
      },
    });
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });

  } catch (error) {
    return handleRouteError(error, 'Scan API error:');
  }
}

// Configure for longer timeout (Node.js runtime allows up to 60s on Hobby, 300s on Pro)
export const maxDuration = 60; // 60 seconds max for AI processing
