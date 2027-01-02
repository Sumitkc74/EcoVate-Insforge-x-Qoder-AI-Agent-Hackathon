import { recordAiMetric, recordDbFailureAlert } from '@/lib/alerts';
/**
 * POST /api/verify
 *
 * DIY verification, two modes.
 *
 * Points mode (default): the photo must show the challenge code
 * — issued by
 * /api/verify/challenge, written on paper beside the finished
 * project. The server decides the award from three separate
 * results: the project match, the visible evidence (the code),
 * and strong positive evidence of a real physical scene — each
 * with a strictly valid 0–1 confidence (see verify-outcome.ts).
 * A visual match alone earns nothing. Points are
 * factor-based (scan materials + assumed weight x published
 * avoided-vs-landfill factors, base 10 + 20/kg capped at 1 kg);
 * the AI idea's own CO2 estimate never drives them.
 *
 * Feedback mode (feedbackOnly=true): a gallery upload shows whether
 * a photo matches the selected project. No points, no History row,
 * and no points-verification attempt spent — but it still burns AI
 * quota, so it claims its own capped attempt kind
 * ('verify_feedback': 30/day signed in, 10/day guests, plus the
 * shared guest pool, global budget and velocity limit).
 *
 * A failed or pending project can always be retried: each attempt
 * requests a fresh code. Only an awarded project is locked (409).
 *
 * The server cannot tell a camera photo from a gallery upload, so
 * no capture-source claim is made: the handwritten one-time code
 * in the photo is the fresh-evidence check. The submitted project
 * title is only a selector — it must match an idea stored on the
 * scan or the saved diy_selected choice (lib/verify/
 * project-choice.ts), and packaging type comes from server rows,
 * never the form.
 */

import { NextRequest, NextResponse } from 'next/server';
import { serverDb, serverStorage } from '@/lib/data/supabase';
import { verifyChallengeWithGroq, verifyMatchWithGroq } from '@/lib/vision/groq-vision';
import {
  parseChallengeVerdict,
  parseMatchVerdict,
  type ChallengeVerdict,
  type MatchVerdict,
} from '@/lib/verify/parse-verdict';
import { matchAsk, physicalSceneAsk } from '@/lib/verify/verify-prompts';
import { uploadImage, storageKeyFromUrl, imageUrlForDisplay } from '@/lib/data/storage';
import {
  assertServiceKey,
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
  handleRouteError,
} from '@/lib/auth/server-auth';
import { validateChallengeToken, normalizeCode } from '@/lib/verify/verify-challenge';
import { resolveVerifyProjectTitle, storedIdeaTitles } from '@/lib/verify/project-choice';
import { isGeminiBackedOff, noteGeminiQuotaHit, clearGeminiBackoff } from '@/lib/vision/gemini-backoff';
import { GEMINI_MODEL } from '@/lib/gemini-model';
import { acquireLock } from '@/lib/inflight-lock';
import { classifyMatchOnly, classifyVerifyOutcome, isValidConfidence } from '@/lib/verify/verify-outcome';
import { withVerifyOutcome } from '@/lib/verify/outcome-store';
import { duplicateLookupFilter, formatPhotoHashes, isDuplicatePhoto, parsePhotoHashes, resolvePhotoHashes } from '@/lib/verify/photo-hash';
import { assessServerPhotoHashAsync } from '@/lib/verify/server-photo-hash';
import { verifyAwardFields, verifySaveError } from '@/lib/verify/verify-response';
import { sanitizeImageBytes, sanitizeImageDataUrl } from '@/lib/image-metadata';
import { environmentalImpactMetrics, parsePackagingSizeBand } from '@/lib/emission-factors';
import { correctionFromScanRow } from '@/lib/scan-corrections';
import { createHash } from 'node:crypto';
import { isMissingObjectError, warnMissingMigration } from '@/lib/migration-status';
import { invalidateLeaderboardCache } from '@/lib/leaderboard-cache';

async function downloadScanPhoto(scanImageUrl: string | null): Promise<string | null> {
  const key = storageKeyFromUrl(scanImageUrl ?? null);
  if (!key) return null;
  try {
    const { data: blob, error: dlError } = await serverStorage.from('user-uploads').download(key);
    if (dlError || !blob) return null;
    const contentType = blob.type || 'image/jpeg';
    // Stored scan photos were stripped at upload, but legacy
    // rows may predate that: sanitize before the AI sees it,
    // and drop the comparison photo entirely if it cannot be
    // stripped (the check is optional; leaking EXIF is not).
    return sanitizeImageDataUrl(
      `data:${contentType};base64,${Buffer.from(await blob.arrayBuffer()).toString('base64')}`,
    );
  } catch (err) {
    console.error('Scan photo download failed, skipping scan-match check:', err);
    return null;
  }
}

export async function POST(request: NextRequest) {
  try {
    assertServiceKey();
    const user = await requireUser(request);
    if (!user) return unauthorizedResponse();
    const formData = await request.formData();
    // Serialize verify per scan: recheck-then-insert was not
    // atomic, so concurrent submissions could double-award.
    const scanIdForLock = formData.get('scanId');
    const releaseUser = await acquireLock(`user-work:${user.id}`);
    const release = typeof scanIdForLock === 'string' && scanIdForLock
      ? await acquireLock(`verify:${user.id}:${scanIdForLock}`)
      : null;
    try {
      return await handleVerify(user.id, user.isAnonymous, formData);
    } finally {
      release?.();
      releaseUser();
    }
  } catch (error) {
    return handleRouteError(error, 'Verification API error:');
  }
}

async function handleVerify(userId: string, isAnonymous: boolean, formData: FormData) {
  const verifyStartedAt = Date.now();
  try {
    const imageFile = formData.get('image') as File;
    const scanId = formData.get('scanId') as string;
    // Selector only, validated against server rows below. The
    // form's packagingType is deliberately not read: packaging
    // comes from the scan/action rows the server wrote.
    const submittedProjectTitle = formData.get('projectTitle') as string;
    const feedbackOnly = formData.get('feedbackOnly') === 'true';
    const challengeToken = formData.get('challengeToken') as string | null;

    // Check each field individually for better error messages
    const missingFields: string[] = [];
    if (!imageFile) missingFields.push('image');
    if (!scanId) missingFields.push('scanId');
    if (!submittedProjectTitle) missingFields.push('projectTitle');
    if (!feedbackOnly && !challengeToken) missingFields.push('challengeToken');

    if (missingFields.length > 0) {
      return NextResponse.json({
        error: `Missing required fields: ${missingFields.join(', ')}`,
        received: { scanId, projectTitle: submittedProjectTitle }
      }, { status: 400 });
    }

    // Server-side size guard: the client downscales to 1024px first,
    // so a legitimate photo is well under this. 4 MB, not 5: the
    // platform rejects bodies over 4.5 MB before the route runs, so
    // a 5 MB limit here could never fire — 4 MB keeps the friendly
    // error in reach instead of Vercel's generic error page.
    const MAX_VERIFY_IMAGE_BYTES = 4 * 1024 * 1024;
    if (imageFile.size > MAX_VERIFY_IMAGE_BYTES) {
      return NextResponse.json(
        { error: 'Photo too large (max 4 MB). Use a smaller photo.' },
        { status: 413 },
      );
    }

    // A temp id is a scan that was never saved — there is nothing to
    // verify against, and the action insert below would fail (or
    // dangle) on the unsaved id. Reject it here, before the cap
    // check, so it burns no verification attempt and no AI calls.
    // /api/actions already refuses temp ids the same way.
    if (typeof scanId === 'string' && scanId.startsWith('temp_')) {
      return NextResponse.json(
        { error: 'Scan not saved. Scan again.' },
        { status: 400 },
      );
    }

    // The scan must exist and belong to the caller. A made-up id
    // used to sail through (no row, so no 403) and an action was
    // inserted with a dangling scan_id, so points needed no real
    // scan at all. /api/actions already 404s on a missing scan.
    const { data: scan } = await serverDb
      .from('scans')
      .select('*')
      .eq('id', scanId)
      .single();
    if (!scan) {
      return NextResponse.json(
        { error: 'Scan not found. Please scan again.' },
        { status: 404 },
      );
    }
    if ((scan as { user_id: string }).user_id !== userId) {
      return NextResponse.json({ error: 'Not your scan' }, { status: 403 });
    }
    // A failed scan was never analysed, so there is no packaging
    // to match a project against and no points to award from it:
    // retry the scan first. ('*' above, not a column list, so
    // this stays safe before the scan_error column exists — the
    // field is simply undefined and the check is skipped.)
    if ((scan as { scan_error?: string | null }).scan_error) {
      return NextResponse.json(
        { error: 'Scan failed. Retry it from History first.' },
        { status: 400 },
      );
    }

    // Convert image to base64 for AI processing, stripped of
    // EXIF/metadata first: GPS/device data must not reach
    // Gemini/Groq. Fail closed — an image that cannot be
    // stripped (unsupported type, corrupt container) is
    // rejected rather than sent unstripped. The exact-bytes
    // SHA-256 below stays on the submitted bytes. Caveat: the
    // EXIF orientation survives as a minimal orientation-only
    // block (see lib/image-metadata.ts); the dHash below reads
    // orientation from the original bytes either way.
    const bytes = await imageFile.arrayBuffer();
    const sanitized = sanitizeImageBytes(new Uint8Array(bytes));
    if (!sanitized) {
      return NextResponse.json(
        { error: 'Photo could not be read. Use a JPEG, PNG or WebP photo.' },
        { status: 400 },
      );
    }
    const base64Image = `data:${sanitized.type};base64,${Buffer.from(sanitized.bytes).toString('base64')}`;

    // The original scan photo, for the match check: the model sees
    // both the finished project and the packaging it was supposedly
    // made from. Read straight from storage (service key), never
    // through the stored URL — it is a signed proxy link now.
    // Points mode requires this evidence: without the original
    // packaging photo the project cannot be tied to the scan, so
    // verification is inconclusive before any cap claim or AI
    // call (no attempt spent, no row, no points). Feedback-only
    // checks may still run without it — they award nothing.
    const scanPhoto = await downloadScanPhoto((scan as { image_url?: string | null }).image_url ?? null);
    if (!feedbackOnly && !scanPhoto) {
      return NextResponse.json({
        success: true,
        verified: false,
        approved: false,
        confidence: null,
        outcome: 'inconclusive',
        inconclusive: true,
        reasonCode: 'original_photo_missing',
        failureReason: 'Inconclusive — the original scan photo could not be loaded, so the project could not be compared with your packaging.',
        retryGuidance: 'No points yet, and this is not a failure. Reopen the scan so its photo loads, then verify again with a fresh code.',
        feedback: 'The original scan photo could not be loaded, so no comparison was made.',
        impactScore: 0,
        originalPhotoMissing: true,
      });
    }

    // Resolve the project and packaging from server rows, for
    // both modes. The saved choice (diy_selected) and the ideas
    // stored on the scan are the only titles the AI may be asked
    // about; packaging is scan row, then 'scanned' action, then
    // the saved choice — never the form.
    let { data: selectedAction } = await serverDb
      .from('user_actions')
      .select('id, packaging_type, project_title')
      .eq('user_id', userId)
      .eq('scan_id', scanId)
      .eq('action_type', 'diy_selected')
      .order('created_at', { ascending: false })
      .limit(1)
      .single();
    if (!selectedAction) {
      // packaging_type may not exist yet (one-time SQL): retry
      // without it before concluding there is no saved choice.
      ({ data: selectedAction } = await serverDb
        .from('user_actions')
        .select('id, project_title')
        .eq('user_id', userId)
        .eq('scan_id', scanId)
        .eq('action_type', 'diy_selected')
        .order('created_at', { ascending: false })
        .limit(1)
        .single());
    }
    const selectedRow = selectedAction as
      | { id: string; packaging_type?: string | null; project_title?: string | null }
      | null;
    const resolution = resolveVerifyProjectTitle({
      submitted: submittedProjectTitle,
      ideaTitles: storedIdeaTitles((scan as { diy_ideas?: unknown }).diy_ideas),
      selectedTitle: selectedRow?.project_title ?? null,
      hasSelectedChoice: Boolean(selectedRow),
      requireSelected: !feedbackOnly,
    });
    if (!resolution.ok) {
      return NextResponse.json({ error: resolution.error }, { status: 400 });
    }
    const projectTitle = resolution.title;
    let serverPackagingType = (scan as { packaging_type?: string | null }).packaging_type || null;
    if (!serverPackagingType) {
      const { data: scannedAction } = await serverDb
        .from('user_actions')
        .select('packaging_type')
        .eq('user_id', userId)
        .eq('scan_id', scanId)
        .eq('action_type', 'scanned')
        .order('created_at', { ascending: false })
        .limit(1)
        .single();
      serverPackagingType =
        (scannedAction as { packaging_type?: string | null } | null)?.packaging_type || null;
    }
    if (!serverPackagingType) {
      serverPackagingType = selectedRow?.packaging_type || null;
    }
    const packagingType = serverPackagingType || 'unknown packaging';

    // --- Feedback mode: match check only. No points, no History
    // row, no code needed — but the AI call is quota-claimed
    // under its own kind, so feedback cannot be scripted into
    // unlimited Gemini/Groq calls and never spends a
    // points-verification attempt. ---
    if (feedbackOnly) {
      const feedbackCap = isAnonymous ? 10 : 30;
      const feedbackCapMessage = isAnonymous
        ? 'Daily feedback-check limit reached (10 for guest accounts). Sign in with Google for 30 a day.'
        : 'Daily feedback-check limit reached (30). Try again tomorrow.';
      if (await overAttemptCap(userId, 'verify_feedback', null, null, feedbackCap)) {
        return NextResponse.json({ success: false, error: feedbackCapMessage }, { status: 429 });
      }
      if (isAnonymous && (await guestPoolUsed()) >= GUEST_DAILY_POOL) {
        return NextResponse.json(
          { success: false, error: await guestPoolMessage() },
          { status: 429 },
        );
      }
      if (await aiVelocityExceeded(userId)) {
        return NextResponse.json({ success: false, error: AI_VELOCITY_MESSAGE }, { status: 429 });
      }
      const feedbackClaim = await claimAttemptWithId(
        userId, 'verify_feedback', null, null, feedbackCap, isAnonymous,
      );
      if (feedbackClaim.overCap) {
        return NextResponse.json(
          {
            success: false,
            error: feedbackClaim.reason === 'global'
              ? GLOBAL_AI_MESSAGE
              : feedbackClaim.reason === 'pool'
                ? await guestPoolMessage()
                : feedbackClaim.reason === 'velocity'
                  ? AI_VELOCITY_MESSAGE
                  : feedbackCapMessage,
          },
          { status: 429 },
        );
      }
      const verdict = await runMatchCheck(base64Image, packagingType, projectTitle, scanPhoto);
      if (!verdict) {
        return NextResponse.json({
          success: true,
          feedbackOnly: true,
          verified: false,
          confidence: 0,
          feedback: 'Checking unavailable. Try later.',
          verificationUnavailable: true,
        });
      }
      const matchOutcome = classifyMatchOnly(verdict.verified, verdict.confidence);
      return NextResponse.json({
        success: true,
        feedbackOnly: true,
        verified: verdict.verified,
        // A malformed confidence is shown as no number at all,
        // never as a clamped or invented percentage.
        confidence: isValidConfidence(verdict.confidence) ? verdict.confidence : null,
        feedback: verdict.feedback,
        outcome: matchOutcome.outcome,
        inconclusive: matchOutcome.outcome === 'inconclusive',
        failureReason: matchOutcome.failureReason,
        retryGuidance: matchOutcome.retryGuidance,
      });
    }

    // --- Points mode below. ---

    // A completed project cannot be verified again for more points:
    // every approved re-verify used to insert another diy_completed
    // row worth up to 110 pts. Checked before the cap and the AI
    // work, so a repeat costs no attempt.
    const { data: completedAction } = await serverDb
      .from('user_actions')
      .select('id')
      .eq('user_id', userId)
      .eq('scan_id', scanId)
      .eq('action_type', 'diy_completed')
      .limit(1)
      .single();
    if (completedAction) {
      return NextResponse.json(
        { error: 'Already verified. Points awarded.' },
        { status: 409 },
      );
    }

    // The challenge token is validated before any cap or AI work, so
    // a bad code burns no verification attempt. A retry always
    // requests a fresh code.
    const challenge = await validateChallengeToken(challengeToken as string, scanId);
    if (!challenge.ok) {
      return NextResponse.json(
        { error: 'Invalid code. Get a fresh code and retry.' },
        { status: 400 },
      );
    }
    const issuedCode = challenge.code;

    // Points are factor-based, never the AI idea's estimate and
    // never the client: the saving term is recomputed here from
    // the scan's stored materials, the assumed weight for its
    // packaging type, and the published avoided-vs-landfill
    // factors (lib/emission-factors.ts) — the same basis as the
    // Impact tab's recycling potential. The AI number used to
    // drive points (10 + CO2 x 20, up to 110 pts), so the model
    // that invented the idea also set its reward. A saved choice
    // is still required: the results page saves it before
    // navigating here, and History resumes from the saved row.
    // Its stored estimated_co2_saved is display only now and is
    // not read here, so old rows carrying an AI number earn
    // exactly what the factors say.
    // Saved choice, canonical title and packaging were resolved
    // from server rows above (points mode required the choice).
    // No factor or no weight basis: saving is null and an
    // approved project earns the base 10 points only. Points
    // already awarded under the old AI basis are untouched —
    // this only prices new approvals.
    const metrics = environmentalImpactMetrics({
      materials: (scan as { materials?: string[] | null }).materials,
      packagingType: serverPackagingType,
      corrected: correctionFromScanRow(scan as Parameters<typeof correctionFromScanRow>[0]),
      sizeBand: parsePackagingSizeBand(
        (scan as { packaging_size_band?: unknown }).packaging_size_band,
      ),
    });
    const factorBasis = { saving: metrics.upcycle, points: metrics.pointsIfVerified };

    // Duplicate-photo guard: one awarded photo cannot earn
    // points again on another scan. Exact bytes are hashed
    // server-side, and so is the perceptual dHash (pure-JS
    // JPEG/PNG decode — see lib/verify/server-photo-hash.ts).
    // The browser-computed hash is never trusted or stored:
    // when the server cannot decode the photo itself (WebP has
    // no declared pure-JS decoder), points mode fails closed
    // below instead of relying on a client claim a modified
    // client could invent. Feedback mode returned earlier and
    // still accepts WebP. Only
    // diy_completed rows are compared, so retrying the same
    // project after a failed or inconclusive attempt is never
    // blocked. Checked before the cap and AI work, like the
    // already-verified 409 above, so it burns no attempt. The
    // lookup is indexed (migrations 0012 + 0022): generated
    // full/crop dHash band columns + SHA-256 column return
    // only rows that could possibly match (see
    // duplicateLookupFilter), paged 500 at a time with an
    // early exit — the check no longer reads every awarded
    // row as a user's history grows. Until 0012/0022 run, the
    // indexed query errors with a missing-object
    // error and the check falls back to paging every awarded
    // row (the old newest-200 window let a photo older than
    // 200 awards earn points again), with a migration warning
    // logged (not silent); until verify_photo_hash itself
    // exists that fallback also errors and the check is
    // skipped, again warned. Concurrent submissions are
    // backstopped in the DB: the exact-hash unique indexes
    // (0006 whole-string, 0013 exact-SHA) plus the trigger, which
    // serializes awarded inserts per user and raises 23505 on
    // a near-duplicate — answered 409 at insert below. Any
    // OTHER error fails closed (503
    // before any attempt is claimed or AI runs): treating a DB
    // hiccup as "not a duplicate" would let the same photo earn
    // points again.
    const serverHash = await assessServerPhotoHashAsync(new Uint8Array(bytes));
    const resolvedHashes = resolvePhotoHashes({
      serverDhash: serverHash.dhash,
      serverCropDhash: serverHash.cropDhash,
      clientDhash: formData.get('photoHash'),
      sha256: createHash('sha256').update(Buffer.from(bytes)).digest('hex'),
    });
    if (!resolvedHashes.pointsEligible) {
      // Near-duplicate check unavailable: exact-bytes SHA-256
      // alone cannot stop a re-encoded reuse, so no points
      // attempt is spent and no AI quota is burned.
      console.warn('Verify refused: near-duplicate check unavailable', {
        imageType: serverHash.imageType,
        reason: serverHash.unavailableReason,
        webp: serverHash.webp,
        clientDhashIgnored: resolvedHashes.clientDhashIgnored,
      });
      return NextResponse.json(
        { error: 'This photo format cannot be checked for reuse, so points cannot be awarded for it. Please submit the photo as JPEG or PNG.' },
        { status: 400 },
      );
    }
    const photoHashes = resolvedHashes.hashes;
    const DUPLICATE_PAGE = 500;
    let duplicate = false;
    // Indexed candidate lookup first (migration 0012). A
    // missing-object error means the band columns do not exist
    // yet: warn and fall through to the full paged scan below.
    // Any other error fails closed, exactly like the scan.
    const lookupFilter = duplicateLookupFilter(photoHashes);
    let indexedLookupDone = false;
    if (lookupFilter) {
      for (let from = 0; !duplicate; from += DUPLICATE_PAGE) {
        const { data: candidateRows, error: candidateError } = await serverDb
          .from('user_actions')
          .select('verify_photo_hash')
          .eq('user_id', userId)
          .eq('action_type', 'diy_completed')
          .or(lookupFilter)
          .order('id', { ascending: true })
          .range(from, from + DUPLICATE_PAGE - 1);
        if (candidateError || !Array.isArray(candidateRows)) {
          if (candidateError && isMissingObjectError(candidateError)) {
            warnMissingMigration(
              'user_actions.verify_photo_hash_bands',
              `duplicate-photo check fell back to full scan (${candidateError.message}); run supabase/migrations/0012_duplicate_photo_bands.sql and supabase/migrations/0022_duplicate_photo_crop_bands.sql`,
            );
            break;
          }
          console.error('Duplicate-photo check failed (fail-closed):', candidateError);
          recordDbFailureAlert('verify-duplicate-check');
          return NextResponse.json(
            { error: 'We could not check this photo right now. Please try again in a minute.' },
            { status: 503 },
          );
        }
        indexedLookupDone = true;
        duplicate = candidateRows.some((row) =>
          isDuplicatePhoto(photoHashes, parsePhotoHashes((row as { verify_photo_hash?: unknown }).verify_photo_hash)),
        );
        if (candidateRows.length < DUPLICATE_PAGE) break;
      }
    }
    // Full-scan fallback, only until migrations 0012/0022 run.
    for (let from = 0; !indexedLookupDone && !duplicate; from += DUPLICATE_PAGE) {
      const { data: awardedRows, error: awardedError } = await serverDb
        .from('user_actions')
        .select('verify_photo_hash')
        .eq('user_id', userId)
        .eq('action_type', 'diy_completed')
        .not('verify_photo_hash', 'is', null)
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(from, from + DUPLICATE_PAGE - 1);
      if (awardedError || !Array.isArray(awardedRows)) {
        if (awardedError && !isMissingObjectError(awardedError)) {
          console.error('Duplicate-photo check failed (fail-closed):', awardedError);
          recordDbFailureAlert('verify-duplicate-check');
          return NextResponse.json(
            { error: 'We could not check this photo right now. Please try again in a minute.' },
            { status: 503 },
          );
        }
        warnMissingMigration(
          'user_actions.verify_photo_hash',
          `duplicate-photo check skipped (${awardedError?.message || 'no rows returned'}); run docs/security-privacy.sql`,
        );
        break;
      }
      duplicate = awardedRows.some((row) =>
        isDuplicatePhoto(photoHashes, parsePhotoHashes((row as { verify_photo_hash?: unknown }).verify_photo_hash)),
      );
      if (awardedRows.length < DUPLICATE_PAGE) break;
    }
    if (duplicate) {
      return NextResponse.json(
        { error: 'This photo looks like a project you already earned points for. Photograph a new project with its fresh code.' },
        { status: 409 },
      );
    }

    // Debug logging
    console.log('Verify request:', {
      hasImage: !!imageFile,
      scanId,
      projectTitle,
      packagingType,
      factorSavingKg: factorBasis.saving?.central ?? null,
      pointsIfApproved: factorBasis.points,
    });

    // Daily cap on verifications: 30/day signed in, 2/day anonymous.
    // Each attempt burns AI quota, so an account cannot script
    // unlimited verifications. The cap counts attempts, not
    // surviving result rows — deleting a project used to refund it.
    const verifyCap = isAnonymous ? 2 : 30;
    if (await overAttemptCap(userId, 'verify', 'user_actions', ['diy_completed', 'diy_pending', 'diy_failed'], verifyCap)) {
      return NextResponse.json(
        {
          success: false,
          error: isAnonymous
            ? 'Daily verification limit reached (2 for guest accounts). Sign in with Google for 30 a day.'
            : 'Daily verification limit reached (30). Try again tomorrow.',
        },
        { status: 429 },
      );
    }

    // Shared guest pool: all guests together get 40 scans +
    // verifications a day. Once it is used up, guest verifications
    // stop for the day; signed-in users are unaffected.
    if (isAnonymous && (await guestPoolUsed()) >= GUEST_DAILY_POOL) {
      return NextResponse.json(
        { success: false, error: await guestPoolMessage() },
        { status: 429 },
      );
    }

    // Claim the attempt now that both caps passed: the verification
    // burns AI quota whether it later succeeds or its row is
    // deleted, so the cap counts attempts. Until the one-time SQL
    // creates usage_attempts the claim falls back to counting result
    // rows. The claim inserts first and counts second, so two
    // requests racing the cap check above can no longer both pass
    // and both burn quota.
  if (await aiVelocityExceeded(userId)) {
    return NextResponse.json({ success: false, error: AI_VELOCITY_MESSAGE }, { status: 429 });
  }
    const claim = await claimAttemptWithId(userId, 'verify', 'user_actions', ['diy_completed', 'diy_pending', 'diy_failed'], verifyCap, isAnonymous);
    if (claim.overCap) {
      return NextResponse.json(
        {
          success: false,
          error: claim.reason === 'global'
            ? GLOBAL_AI_MESSAGE
            : claim.reason === 'pool'
              ? await guestPoolMessage()
              : isAnonymous
                ? 'Daily verification limit reached (2 for guest accounts). Sign in with Google for 30 a day.'
                : 'Daily verification limit reached (30). Try again tomorrow.',
        },
        { status: 429 },
      );
    }

    // Upload the photo in parallel with the AI calls below (same as
    // the scan route): the upload needs only the file, not the AI
    // result, so it used to sit on the verification's critical path
    // for no reason. It is awaited after the AI result is known,
    // before the action insert that stores its URL. A failed upload
    // is non-fatal — the verification still saves, just without a
    // photo — as before.
    const uploadPromise = uploadImage(imageFile, `verifications/${userId}`);

    // Two free attempts: Gemini, then Groq. If both fail, the
    // submission still succeeds as pending below — it never errors
    // on a verification AI failure, and it is stored as pending,
    // not failed.
    let verdict: ChallengeVerdict | null = null;
    let verificationUnavailable = false;
    verdict = await runChallengeCheck(base64Image, packagingType, projectTitle, scanPhoto);
    if (!verdict) {
      // Both free models failed: this is an outage, not a verdict.
      // It used to be stored as diy_failed with 0% confidence shown
      // as "the AI is 0% confident this photo does not show a
      // completed project" — while the feedback text promised the
      // project was "saved as pending". Store it as pending, and
      // tell the page so it shows Pending, not a 0% verdict.
      verificationUnavailable = true;
      verdict = {
        projectMatch: false,
        projectMatchConfidence: 0,
        codeSeen: null,
        codeVisible: false,
        physicalScene: true,
        physicalSceneConfidence: 0,
        feedback: 'Verification unavailable. Project saved as pending.',
      };
    }

    // The upload started before the AI calls; collect it now.
    const { url: imageUrl, error: uploadError } = await uploadPromise;

    if (uploadError) {
      console.error('Image upload error:', uploadError);
    }

    // Determine the award. Three separate results, all required:
    // the project match, the visible evidence — the code read
    // from the photo must be the code issued for this attempt —
    // and strong positive evidence of a real physical scene. A
    // visual match alone earns nothing.
    const codeOk = verdict.codeVisible
      && verdict.codeSeen !== null
      && normalizeCode(verdict.codeSeen) === normalizeCode(issuedCode);
    // One classifier decides approved / inconclusive / failed /
    // unavailable (see lib/verify/verify-outcome.ts): strong
    // match, code read back, scene true at 0.85+, and strictly
    // valid 0–1 confidences — anything else earns no points,
    // with uncertain evidence an explicit inconclusive outcome
    // (retry guidance, stored diy_pending) instead of being
    // split between pending and failed by the code result.
    const classification = classifyVerifyOutcome({
      projectMatch: verdict.projectMatch,
      projectMatchConfidence: verdict.projectMatchConfidence,
      codeVisible: verdict.codeVisible,
      codeOk,
      physicalScene: verdict.physicalScene,
      physicalSceneConfidence: verdict.physicalSceneConfidence,
      verificationUnavailable,
      // Defense in depth: the early return above already
      // stops points mode without the original photo; the
      // classifier refuses approval on its own too.
      originalPhotoPresent: Boolean(scanPhoto),
    });
    const isApproved = classification.isApproved;
    // Stored/shown match confidence: the model's number only
    // when it was a valid 0–1 confidence. A malformed value
    // (85, NaN, missing) is stored and shown as null — no
    // clamped or invented percentage in History or on screen.
    const displayConfidence = isValidConfidence(verdict.projectMatchConfidence)
      ? verdict.projectMatchConfidence
      : null;
    // The stored/shown feedback leads with the plain reason and
    // keeps the model's own explanation after it, so History
    // shows both why it did not pass and what the model saw.
    const feedback = verificationUnavailable || classification.outcome === 'approved'
      ? verdict.feedback
      : classification.failureReason
        ? `${classification.failureReason} ${verdict.feedback}`
        : verdict.feedback;
    const actionType = classification.actionType;

    // Impact score (0 for pending / failed): base 10 plus
    // 20 per kg of factor-based central saving, saving counted
    // up to the 1 kg cap — see diyPointsForFactorSaving.
    const impactScore = isApproved ? factorBasis.points : 0;

    // Log the verdict numbers server-side, and save them on the row
    // when the columns exist, so a later review can answer what the
    // model actually said instead of guessing from the feedback text.
    console.log('Verify verdict:', {
      scanId,
      projectMatch: verdict.projectMatch,
      projectMatchConfidence: verdict.projectMatchConfidence,
      codeSeen: verdict.codeSeen,
      codeVisible: verdict.codeVisible,
      codeOk,
      isApproved,
      impactScore,
    });

    // Always save the verification attempt — and report the result
    // honestly. Previously a failed insert was only logged server-side
    // while the page still claimed "saved as pending", so a pending
    // project could silently never appear in History. (Known cause:
    // the imported user_actions CHECK constraint only allows
    // 'scanned', 'diy_selected' and 'diy_completed', so 'diy_pending'
    // and 'diy_failed' inserts are rejected until the constraint is
    // widened to include both — see the SQL note in the verify page.
    // The page now shows this error instead of claiming success.)
    // Lost-response / double-submit guard: recheck completion
    // right before awarding. A retry after the server finished
    // (browser never saw the response) hits the early 409; two
    // concurrent submissions are narrowed to this final check.
    if (isApproved) {
      const { data: alreadyCompleted } = await serverDb
        .from('user_actions')
        .select('id')
        .eq('user_id', userId)
        .eq('scan_id', scanId)
        .eq('action_type', 'diy_completed')
        .limit(1)
        .single();
      if (alreadyCompleted) {
        return NextResponse.json(
          { error: 'Already verified. Points awarded.' },
          { status: 409 },
        );
      }
    }
    // No cache on this route; token counts do not reach the
    // caller, so the row is explicitly uncosted_no_tokens.
    recordAiMetric('verify', actionType, { unavailable: verificationUnavailable, cacheHit: false, latencyMs: Date.now() - verifyStartedAt });
    let duplicateRace = false;
    let saved = true;
    let saveError: string | null = null;
    try {
      // Save the AI's reason (feedback) and the project title too, so
      // History can show what was uploaded and why it failed instead
      // of only "DIY Project" and a generic status line. These columns
      // need the one-time SQL: ALTER TABLE public.user_actions ADD
      // COLUMN IF NOT EXISTS feedback TEXT, ADD COLUMN IF NOT EXISTS
      // project_title TEXT. Until that SQL is run, fall back to saving
      // without them so the project still lands in History (just
      // without the reason/title); the reason is then only visible on
      // the verify result page itself. The verdict columns
      // (verify_match_confidence, verify_code_seen, verify_code_ok)
      // fall back the same way.
      const baseAction = {
        user_id: userId,
        scan_id: scanId,
        action_type: actionType,
        impact_score: impactScore,
        image_url: imageUrl,
      };
      const withFeedback = {
        ...baseAction,
        feedback,
        project_title: projectTitle,
      };
      const withVerdict = {
        ...withFeedback,
        verify_match_confidence: displayConfidence,
        verify_code_seen: verdict.codeSeen,
        verify_code_ok: codeOk,
      };
      // The photo hashes ride the top tier only: until the
      // verify_photo_hash column exists (see photo-hash.ts) that
      // insert fails on the missing column and the tiers below
      // save exactly as before.
      const withPhotoHash = {
        ...withVerdict,
        verify_photo_hash: formatPhotoHashes(photoHashes),
        // The factor-based central saving the points came from,
        // so History can show the basis. Top tier only: if the
        // column is missing the tiers below save as before, and
        // impact_score remains the record of the award.
        ...(factorBasis.saving
          ? { estimated_co2_saved: Math.round(factorBasis.saving.central * 10000) / 10000 }
          : {}),
      };
      // Precise outcome + reason (approved/inconclusive/failed/
      // unavailable) ride a new top tier: until verify_outcome /
      // verify_reason exist (docs/ops-persistence.sql) that insert
      // fails on the missing column and withPhotoHash saves as
      // before. action_type alone cannot tell inconclusive from
      // unavailable — both are diy_pending.
      const withOutcome = withVerifyOutcome(withPhotoHash, classification);
      const attempts: Array<Record<string, unknown>> = [withOutcome, withPhotoHash, withVerdict, withFeedback, baseAction];
      let insertError: { message?: string; code?: string } | null = null;
      for (const row of attempts) {
        insertError = (await serverDb.from('user_actions').insert([row])).error;
        if (!insertError) break;
        // A unique-index hit (one completed row per user+scan, or
        // one awarded row per user+photo-hash once
        // docs/security-privacy.sql runs) means a concurrent or
        // repeated submission already awarded this — answer 409
        // below instead of a generic save failure. Never fall
        // through to a lower tier: that would insert the very
        // duplicate the index just refused.
        if (insertError.code === '23505' || /duplicate key|unique constraint/i.test(insertError.message || '')) {
          duplicateRace = true;
          break;
        }
        // Only fall back a tier when the failure is a missing
        // column; any other error (constraint, RLS, network) stops
        // here so a real problem is reported, not hidden. A
        // missing-column tier drop is a missing migration: warn.
        if (!/column/i.test(insertError.message || '')) break;
        warnMissingMigration(
          'user_actions.verify_columns',
          `verify insert fell back a tier (${insertError.message}); run docs/ops-persistence.sql and docs/security-privacy.sql`,
        );
      }
      if (insertError) {
        saved = false;
        saveError = verifySaveError(insertError);
        console.error('Failed to save action:', insertError);
      }
    } catch (dbErr) {
      saved = false;
      saveError = 'Your project could not be saved to History. Please try again.';
      console.error('Failed to save action:', dbErr);
    }

    if (duplicateRace) {
      // A concurrent submission won: either this scan was
      // already awarded, or this photo already earned points
      // on another scan (exact-hash index / 0012 trigger).
      return NextResponse.json(
        { error: 'Already verified. Points were already awarded for this project or photo.' },
        { status: 409 },
      );
    }

    // No score column is updated here: scores are derived from the
    // action just saved, so the points appear on every display as
    // soon as the row exists. The old code also wrote
    // users.sustainability_score, a column nothing reads anymore.
    // The cached board is dropped so a points change is not
    // TTL-stale on this instance (other instances still bound
    // points freshness by the 60s TTL — see leaderboard-cache).
    // Only on a saved row: a failed insert changed no points,
    // and the duplicate-race 409 above already returned.
    if (saved) invalidateLeaderboardCache('points changed (verify)');

    return NextResponse.json({
      ...verifyAwardFields({ aiApproved: isApproved, saved, impactScore }),
      saveError,
      // `verified` is the project-match verdict (drives the
      // Pending/Not-verified wording); `approved` is the award
      // (match + code) and is what earns points.
      verified: verdict.projectMatch,
      confidence: displayConfidence,
      outcome: classification.outcome,
      inconclusive: classification.outcome === 'inconclusive',
      failureReason: classification.failureReason,
      retryGuidance: classification.retryGuidance,
      codeOk,
      codeSeen: verdict.codeSeen,
      feedback,
      verificationUnavailable,
      impactScore: saved && isApproved ? impactScore : 0,
      // The points basis, so the result page shows the
      // factor-derived saving (range) instead of the AI idea's
      // estimate. Null range = no published factor covered the
      // scan; an approval then earned the base 10 only.
      factorSavingKg: factorBasis.saving?.central ?? null,
      factorSavingRange: factorBasis.saving
        ? {
            low: factorBasis.saving.low,
            central: factorBasis.saving.central,
            high: factorBasis.saving.high,
          }
        : null,
      // Sign the photo URL for the response: uploadImage returns the
      // unsigned proxy URL, which the proxy 404s even for the owner.
      // The row above keeps the unsigned URL — History signs it at
      // read time — so only the response is signed here.
      imageUrl: await imageUrlForDisplay(imageUrl),
    });
  } catch (error) {
    return handleRouteError(error, 'Verification API error:');
  }
}

// Points-path AI check: Gemini first, Groq second. The prompt asks
// for the two separate judgements the award needs — project match
// and the code read from the photo.
async function runChallengeCheck(
  base64Image: string,
  packagingType: string,
  projectTitle: string,
  scanPhoto: string | null,
): Promise<ChallengeVerdict | null> {
  const geminiKey = process.env.GEMINI_API_KEY;
  // Gemini's quota is backed off: skip the dead attempt and let
  // Groq answer first instead of second.
  if (geminiKey && !isGeminiBackedOff()) {
    try {
      const mimeMatch = base64Image.match(/^data:([^;]+);base64,/);
      const mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
      const rawBase64 = base64Image.replace(/^data:[^;]+;base64,/, '');
      // The model judges the finished project against the original
      // scan photo too, when it could be downloaded: a generated
      // image almost never reproduces the exact item from the scan.
      // The match question is the shared one (see verify-prompts.ts)
      // so the points and feedback-only verdicts cannot drift apart.
      const verifyPrompt = `You are evaluating a DIY upcycling project verification photo. ${matchAsk(packagingType, projectTitle, scanPhoto)} Second, there should be a short code handwritten on a piece of paper in the photo, next to the project. Read exactly what the code says and report it character for character. Do not guess: if the code is missing, blurry or unreadable, say so.${physicalSceneAsk} Respond ONLY with a JSON object: {"projectMatch": true or false, "projectMatchConfidence": number between 0 and 1, "codeSeen": "the code exactly as you read it, or null if it cannot be read", "codeVisible": true or false, "physicalScene": true or false, "physicalSceneConfidence": number between 0 and 1, "feedback": "brief explanation"}.`;
      const scanMimeMatch = scanPhoto?.match(/^data:([^;]+);base64,/);
      const verifyParts = [
        { text: verifyPrompt },
        { inlineData: { mimeType, data: rawBase64 } },
        ...(scanPhoto
          ? [{ inlineData: { mimeType: scanMimeMatch ? scanMimeMatch[1] : 'image/jpeg', data: scanPhoto.replace(/^data:[^;]+;base64,/, '') } }]
          : []),
      ];
      const geminiResponse = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
          signal: AbortSignal.timeout(25000),
          body: JSON.stringify({
            // Temperature 0: the same evidence should give the same
            // verdict — the points and feedback-only paths must not
            // disagree by sampling luck.
            generationConfig: { temperature: 0, maxOutputTokens: 512 },
            contents: [{
              parts: verifyParts,
            }],
          }),
        },
      );
      if (geminiResponse.ok) {
        // An answer at all proves the quota is back: clear the
        // backoff so the next call tries Gemini first again.
        clearGeminiBackoff();
        const geminiJson = await geminiResponse.json();
        const content = geminiJson?.candidates?.[0]?.content?.parts?.map((part: { text?: string }) => part.text || '').join('') || '';
        const jsonMatch = content.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          return parseChallengeVerdict(JSON.parse(jsonMatch[0]) as Record<string, unknown>);
        }
      } else if (geminiResponse.status === 429) {
        noteGeminiQuotaHit();
      }
    } catch (err) {
      console.error('Gemini verification unavailable, falling back to Groq:', err);
    }
  }
  // Second free attempt: Groq, before falling back to pending.
  return verifyChallengeWithGroq(base64Image, packagingType, projectTitle, scanPhoto);
}

// Feedback-only match check: Gemini first, Groq second. Same match
// question, no code involved.
async function runMatchCheck(
  base64Image: string,
  packagingType: string,
  projectTitle: string,
  scanPhoto: string | null,
): Promise<MatchVerdict | null> {
  const geminiKey = process.env.GEMINI_API_KEY;
  // Gemini's quota is backed off: skip the dead attempt and let
  // Groq answer first instead of second.
  if (geminiKey && !isGeminiBackedOff()) {
    try {
      const mimeMatch = base64Image.match(/^data:([^;]+);base64,/);
      const mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
      const rawBase64 = base64Image.replace(/^data:[^;]+;base64,/, '');
      const matchPrompt = `You are evaluating a DIY upcycling project photo. ${matchAsk(packagingType, projectTitle, scanPhoto)} Respond ONLY with a JSON object: {"verified": true or false, "confidence": number between 0 and 1, "feedback": "brief explanation"}.`;
      const scanMimeMatch = scanPhoto?.match(/^data:([^;]+);base64,/);
      const matchParts = [
        { text: matchPrompt },
        { inlineData: { mimeType, data: rawBase64 } },
        ...(scanPhoto
          ? [{ inlineData: { mimeType: scanMimeMatch ? scanMimeMatch[1] : 'image/jpeg', data: scanPhoto.replace(/^data:[^;]+;base64,/, '') } }]
          : []),
      ];
      const geminiResponse = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
          signal: AbortSignal.timeout(25000),
          body: JSON.stringify({
            // Temperature 0, as in the points path above.
            generationConfig: { temperature: 0, maxOutputTokens: 512 },
            contents: [{
              parts: matchParts,
            }],
          }),
        },
      );
      if (geminiResponse.ok) {
        // An answer at all proves the quota is back: clear the
        // backoff so the next call tries Gemini first again.
        clearGeminiBackoff();
        const geminiJson = await geminiResponse.json();
        const content = geminiJson?.candidates?.[0]?.content?.parts?.map((part: { text?: string }) => part.text || '').join('') || '';
        const jsonMatch = content.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          return parseMatchVerdict(JSON.parse(jsonMatch[0]) as Record<string, unknown>);
        }
      } else if (geminiResponse.status === 429) {
        noteGeminiQuotaHit();
      }
    } catch (err) {
      console.error('Gemini match check unavailable, falling back to Groq:', err);
    }
  }
  return verifyMatchWithGroq(base64Image, packagingType, projectTitle, scanPhoto);
}
