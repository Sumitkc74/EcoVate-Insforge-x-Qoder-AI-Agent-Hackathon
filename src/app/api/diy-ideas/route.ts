import { recordAiMetric } from '@/lib/alerts';
/**
 * GET /api/diy-ideas?scanId=...[&refresh=1]
 *
 * DIY ideas for a saved scan ("Add DIY" from History or the
 * dashboard, and the results page's DIY tab on first open). The
 * scan itself never generates ideas — the first open generates
 * a set and stores it on the scan row, so the user sees the same
 * recommendations every time they come back. Only an explicit
 * refresh (the "Get different ideas" button, or "Choose again"
 * after a choice was made) runs the DIY agent again and replaces
 * the stored set. A refresh may carry the results
 * page's active filters (maxMinutes, noSupplies, noCutting) — the
 * "Generate ideas that fit" action — which go into the generation
 * prompt as constraints. Scans made before the ideas were
 * stored generate a fresh set once and store it for next time.
 * The packaging type is read from the 'scanned' action the scan
 * route stored it on; only older scans fall back to reading the
 * stored photo with the free vision path. Only the scan's owner
 * can use it.
 */

import { NextRequest, NextResponse } from 'next/server';
import { serverDb, serverStorage, type DIYIdea } from '@/lib/data/supabase';
import { storageKeyFromUrl } from '@/lib/data/storage';
import { sanitizeImageBytes } from '@/lib/image-metadata';
import { runVisionAgent } from '@/lib/agents/vision-agent';
import { runDIYAgent, generatePhotoTips } from '@/lib/agents/diy-agent';
import { runResearchAgent } from '@/lib/agents/research-agent';
import { parsePackagingSizeBand } from '@/lib/emission-factors';
import { correctionFromScanRow } from '@/lib/scan-corrections';
import { NO_FILTERS, parseMaxMinutes, withEffectiveRequirements, type DiyFilters } from '@/lib/diy-filters';
import { filterFeasibleIdeas } from '@/lib/diy-feasibility';
import { acquireDiyGeneration, isStoredOnlyLookup, shouldFillPhotoTips, type DiyInFlightMap } from '@/lib/diy-inflight';
import { acquireLock } from '@/lib/inflight-lock';
import { preserveReportedExamples, preserveChosenSnapshots, chosenSnapshots, visibleStoredIdeas } from '@/lib/diy-idea-reports';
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
  diyRefreshPerScanUsed,
  unauthorizedResponse,
  handleRouteError,
} from '@/lib/auth/server-auth';

// Fill photo_tips for stored ideas that lack them, once: one short
// AI call for the whole set, counted as a DIY refresh (cap + shared
// guest pool, same as a regeneration), then stored back on the scan
// row. Returns the merged ideas, or null when the cap is hit, the
// pool is out, or the call fails — the caller then serves the
// ideas without tips and the next open retries. Ideas that already
// have tips keep them; only missing ones are filled.
async function fillMissingPhotoTips(
  userId: string,
  isGuest: boolean,
  refreshCap: number,
  scanId: string,
  storedIdeas: DIYIdea[],
  reportedExamples: DIYIdea[] = [],
): Promise<DIYIdea[] | null> {
  try {
    if (await overAttemptCap(userId, 'diy_refresh', null, null, refreshCap)) return null;
    if (isGuest && (await guestPoolUsed()) >= GUEST_DAILY_POOL) return null;
    if (await aiVelocityExceeded(userId)) return null;
    // Claim before the AI call, refund (capped) if it fails:
    // claiming after let parallel opens all burn calls first.
    const tipsClaim = await claimAttemptWithId(userId, 'diy_refresh', null, null, refreshCap, isGuest);
    if (tipsClaim.overCap) return null;
    const tips = await generatePhotoTips(
      storedIdeas.map((idea) => ({
        title: (idea as { title?: string }).title || 'Untitled Project',
        materials_needed: Array.isArray((idea as { materials_needed?: unknown }).materials_needed)
          ? ((idea as { materials_needed: unknown[] }).materials_needed as string[])
          : [],
        steps: Array.isArray((idea as { steps?: unknown }).steps)
          ? ((idea as { steps: unknown[] }).steps as string[])
          : [],
      })),
    );
    if (!tips) {
      await refundAttemptCapped(tipsClaim.attemptId, userId, 'diy_refresh', refreshCap);
      return null;
    }
    // Merge under the shared scan-ideas lock against a fresh
    // reread: a refresh or report saved while tips generated must
    // not be overwritten by this older snapshot. Tips merge only
    // into ideas that still match by title.
    const tipsByTitle = new Map<string, string[]>();
    storedIdeas.forEach((idea, idx) => {
      const title = (idea as { title?: string }).title;
      if (title && tips[idx]?.length) tipsByTitle.set(title, tips[idx]);
    });
    const releaseMerge = await acquireLock(`scan-ideas:${scanId}`);
    try {
      const { data: fresh, error: freshError } = await serverDb.from('scans').select('diy_ideas').eq('id', scanId).single();
      if (freshError || !Array.isArray((fresh as { diy_ideas?: unknown } | null)?.diy_ideas)) {
        // Reread failed: never write the old snapshot back over
        // possibly newer ideas/reports. Serve tips in memory only.
        return visibleStoredIdeas(storedIdeas.map((idea) => {
          const existing = (idea as { photo_tips?: unknown }).photo_tips;
          if (Array.isArray(existing) && existing.length > 0) return idea;
          const group = tipsByTitle.get((idea as { title?: string }).title || '');
          return group ? { ...idea, photo_tips: group } : idea;
        }));
      }
      const current = (fresh as { diy_ideas: DIYIdea[] }).diy_ideas;
      const mergedAll = current.map((idea) => {
        const existing = (idea as { photo_tips?: unknown }).photo_tips;
        if (Array.isArray(existing) && existing.length > 0) return idea;
        const group = tipsByTitle.get((idea as { title?: string }).title || '');
        return group ? { ...idea, photo_tips: group } : idea;
      });
      try {
        await serverDb.from('scans').update({ diy_ideas: mergedAll }).eq('id', scanId);
      } catch {
        // Ideas still return fine below.
      }
      return visibleStoredIdeas(mergedAll);
    } finally {
      releaseMerge();
    }
  } catch (error) {
    console.error('Photo tips backfill error:', error);
    return null;
  }
}

async function chosenTitlesForScan(scanId: string): Promise<string[]> {
  try {
    const { data } = await serverDb
      .from('user_actions')
      .select('project_title')
      .eq('scan_id', scanId)
      .eq('action_type', 'diy_selected');
    return ((data || []) as Array<{ project_title?: string | null }>)
      .map((a) => a.project_title || '')
      .filter(Boolean);
  } catch {
    return [];
  }
}

// In-flight DIY generations by scan: two simultaneous first opens
// share one provider call; the follower waits, then serves the
// stored set. Per server instance (best effort across instances).
const diyInFlight: DiyInFlightMap = new Map();
// Latest generation start per scan: a slower older refresh must
// not overwrite a newer selection's stored ideas.
const diyLatestStart = new Map<string, number>();

export async function GET(request: NextRequest) {
  try {
    // The user id comes from the validated session token, never the
    // query string. Ownership is still checked server-side against
    // the scan row below — now it means something, because the id
    // itself is authenticated.
    assertServiceKey();
    const user = await requireUser(request);
    if (!user) return unauthorizedResponse();

    const scanId = request.nextUrl.searchParams.get('scanId');
    if (!scanId) {
      return NextResponse.json({ error: 'Missing scanId' }, { status: 400 });
    }
    // Reserve the in-flight key synchronously, before any further
    // await: checking the map and only registering after quota
    // checks let two identical requests both see an empty map and
    // both generate, even on one instance. A follower waits for
    // the leader; on leader success it serves the stored set, on
    // failure it loops and becomes the leader itself.
    const refreshParam = request.nextUrl.searchParams.get('refresh') === '1';
    const inFlightKey = [
      scanId,
      refreshParam ? 'refresh' : 'first',
      refreshParam ? (parseMaxMinutes(request.nextUrl.searchParams.get('maxMinutes')) ?? '') : '',
      refreshParam && request.nextUrl.searchParams.get('noSupplies') === '1' ? 1 : 0,
      refreshParam && request.nextUrl.searchParams.get('noCutting') === '1' ? 1 : 0,
    ].join('|');
    // Read-only storedOnly lookups stay outside the generation
    // lock: they never generate, and holding the key let woken
    // first opens race when the lookup stored nothing.
    if (isStoredOnlyLookup(request.nextUrl.searchParams)) {
      return await getDiyIdeas(request, user, scanId, false, null);
    }
    const { waitedForLeader, leaderIdeas, release } = await acquireDiyGeneration(diyInFlight, inFlightKey);
    try {
      const response = await getDiyIdeas(request, user, scanId, waitedForLeader, leaderIdeas);
      // Share the leader's actual ideas with identical waiting
      // requests; the shared diy_ideas field may already hold a
      // different-filter refresh's set by the time they reread it.
      let ideas: unknown[] | undefined;
      try {
        const body = await response.clone().json() as { diyIdeas?: unknown };
        if (Array.isArray(body.diyIdeas)) ideas = body.diyIdeas;
      } catch { /* non-JSON response: followers fall back */ }
      release({ success: response.status < 400, ideas });
      return response;
    } finally {
      release({ success: false });
    }
  } catch (error) {
    return handleRouteError(error, 'DIY ideas API error:');
  }
}

async function getDiyIdeas(
  request: NextRequest,
  user: NonNullable<Awaited<ReturnType<typeof requireUser>>>,
  scanId: string,
  waitedForLeader: boolean,
  leaderIdeas: unknown[] | null,
) {
  const diyRequestStartedAt = Date.now();
  try {
    const userId = user.id;
    // refresh=1 means the user explicitly asked for different ideas
    // ("Get different ideas" / "Choose again"). Anything else shows
    // the scan's stored set.
    const refresh = request.nextUrl.searchParams.get('refresh') === '1';
    // The project page asks for stored ideas only: reopening a
    // saved project is read-only — no generation, no photo-tips
    // backfill, no vision re-read, no refresh quota claimed.
    const storedOnly = isStoredOnlyLookup(request.nextUrl.searchParams);
    // A fitted refresh carries the results page's active filters as
    // query params; they constrain the generation prompt. Validated
    // the same way validateIdeas clamps time (5–240): garbage is
    // ignored, never trusted. Only read on a refresh — a first
    // generation for an old scan is always unconstrained.
    const constraints: DiyFilters = refresh
      ? (() => {
          const maxMinutes = parseMaxMinutes(request.nextUrl.searchParams.get('maxMinutes'));
          return {
            maxMinutes,
            noExtraSupplies: request.nextUrl.searchParams.get('noSupplies') === '1',
            noCutting: request.nextUrl.searchParams.get('noCutting') === '1',
          };
        })()
      : NO_FILTERS;

    const { data: scan, error: scanError } = await serverDb
      .from('scans')
      .select('*')
      .eq('id', scanId)
      .single();
    if (scanError || !scan) {
      return NextResponse.json({ error: 'Scan not found' }, { status: 404 });
    }
    if (scan.user_id !== userId) {
      return NextResponse.json({ error: 'Not your scan' }, { status: 403 });
    }
    // A failed scan has no results to show ideas for, and its photo
    // was never analysed: ideas can only come from a retry, not
    // from generating on a failed row.
    if ((scan as { scan_error?: string | null }).scan_error) {
      return NextResponse.json(
        { error: 'Scan failed. Retry it from History first.' },
        { status: 400 },
      );
    }

    // The packaging type was already worked out when the scan ran,
    // and the scan route stores it on the 'scanned' action — so read
    // it from there instead of re-running vision on the stored photo
    // on every open. Vision on the photo is only the fallback for
    // scans made before that was stored.
    let packagingType = 'container';
    try {
      const { data: scannedAction } = await serverDb
        .from('user_actions')
        .select('packaging_type')
        .eq('scan_id', scanId)
        .eq('action_type', 'scanned')
        .order('created_at', { ascending: false })
        .limit(1)
        .single();
      const stored = (scannedAction as { packaging_type?: string } | null)?.packaging_type;
      if (stored) packagingType = stored;
    } catch {
      // No stored type — fall through to the photo below.
    }
    if (!storedOnly && packagingType === 'container' && scan.image_url) {
      // Read the stored photo straight from storage (service key),
      // never through its URL: the stored URL is now a signed proxy
      // link, and fetching it here would need the signature. The
      // key is extracted from either URL format, old or new.
      const key = storageKeyFromUrl(scan.image_url);
      try {
        const { data: blob, error: dlError } = key
          ? await serverStorage.from('user-uploads').download(key)
          : { data: null, error: new Error('No storage key') };
        if (!dlError && blob) {
          const buffer = Buffer.from(await blob.arrayBuffer());
          // Strip EXIF/metadata before the stored photo reaches
          // the vision providers, same as the scan route: photos
          // stored before upload-stripping can still carry GPS/
          // device data. Fail closed — if the bytes cannot be
          // stripped, skip the vision re-read and keep the
          // 'container' default rather than send the original.
          const sanitized = sanitizeImageBytes(buffer);
          if (!sanitized) {
            console.error('DIY ideas: stored photo could not be sanitized, using container');
          }
          const base64 = sanitized
            ? `data:${sanitized.type};base64,${Buffer.from(sanitized.bytes).toString('base64')}`
            : null;
          const { result } = base64 ? await runVisionAgent(base64) : { result: null };
          if (result?.packaging_type) {
            packagingType = result.packaging_type;
            // Store it on the 'scanned' action so the next open reads
            // it from the database instead of re-running vision on
            // the photo every time (old scans have no stored type).
            try {
              await serverDb
                .from('user_actions')
                .update({ packaging_type: packagingType })
                .eq('scan_id', scanId)
                .eq('action_type', 'scanned');
            } catch {
              // Best effort — the type still returns fine below.
            }
          }
        }
      } catch (e) {
        console.error('DIY ideas: could not read stored photo, using container:', e);
      }
    }

    // The Impact figures the results page shows (material
    // breakdown + assumed weight) are recomputed here from the
    // stored materials and packaging type, so a return trip
    // ("Pick another idea", "Continue" from History) shows the
    // same basis as the first results load. runResearchAgent is a
    // local table lookup — no AI call, no cap — and deterministic,
    // so the recomputed figures match the ones the scan computed.
    // A failed recompute just means the return trip falls back to
    // the old behaviour (empty breakdown, generic estimate note).
    const corrected = correctionFromScanRow(scan);
    const { result: research } = await runResearchAgent(scan.materials || [], packagingType, {
      corrected,
      sizeBand: parsePackagingSizeBand(
        (scan as { packaging_size_band?: unknown }).packaging_size_band,
      ),
    });
    const researchJson = research
      ? {
          carbon_footprint_kg: research.carbon_footprint_kg,
          recyclability_score: research.recyclability_score,
          material_breakdown: research.material_breakdown,
          material_breakdown_basis: research.material_breakdown_basis,
          material_breakdown_estimated: research.material_breakdown_estimated,
          material_breakdown_note: research.material_breakdown_note,
          estimated_weight_kg: research.estimated_weight_kg,
          corrected_weight_kg: corrected?.weightKg ?? null,
          corrected_material_breakdown: corrected?.breakdown ?? null,
          weight_estimate: research.weight_estimate,
          packaging_size_band: research.packaging_size_band,
        }
      : null;

    // The scan's own ideas first: the set generated on the first
    // open of the results page's DIY tab and stored on the scan
    // row. A fresh set is generated only on an explicit refresh,
    // or when the scan has no stored ideas yet — and then stored,
    // so the next open shows the same set.
    // Stored ideas are corrected and feasibility-checked on read:
    // an older set may name a required object only in a step (a
    // plant pot, box, tin, or handle) while materials_needed is
    // empty, or propose a project this packaging cannot support.
    // The effective, feasible lists are what the card, project
    // page, and filters should see; fewer ideas is fine.
    const rawStoredIdeas = Array.isArray((scan as { diy_ideas?: unknown }).diy_ideas)
      ? (((scan as { diy_ideas: unknown[] }).diy_ideas as DIYIdea[]).filter(
          (idea) => idea && typeof idea.title === 'string',
        ) as DIYIdea[])
      : [];
    // Reported ideas preserved across a refresh are regression
    // examples, not current ideas: hide them here and keep them
    // when the stored set is rewritten below.
    const reportedExamples = preserveReportedExamples(rawStoredIdeas);
    const storedIdeas = filterFeasibleIdeas(
      visibleStoredIdeas(rawStoredIdeas).map((idea) => withEffectiveRequirements(idea)),
      packagingType,
      scan.materials || [],
    );
    // The refresh cap, also spent by a photo-tips backfill below:
    // 10 for guests, 30 signed in. Stored ideas cost nothing and
    // are not counted — only generation and a backfill are. Needs
    // the one-time SQL widening the usage_attempts CHECK to include
    // 'diy_refresh'; until then the log fails silently and the cap
    // cannot be enforced.
    if (waitedForLeader && leaderIdeas && leaderIdeas.length > 0) {
      recordAiMetric('diy', 'cache_hit', {
        latencyMs: Date.now() - diyRequestStartedAt, provider: 'cache', cacheHit: true, ideas: leaderIdeas.length,
      });
      return NextResponse.json({
        success: true,
        scan,
        packagingType,
        diyIdeas: leaderIdeas,
        fromStored: true,
        research: researchJson,
      });
    }
    const refreshCap = user.isAnonymous ? 3 : 10;
    if (storedOnly && storedIdeas.length === 0) {
      return NextResponse.json({
        success: true,
        scan,
        packagingType,
        diyIdeas: chosenSnapshots(rawStoredIdeas),
        fromStored: true,
        research: researchJson,
      });
    }
    if (!refresh && storedIdeas.length > 0) {
      let ideas = storedIdeas;
      // Lazy photo-tips backfill (never on storedOnly — reopening
      // a saved project must not spend quota): ideas stored before
      // photo_tips existed have none. Fill them once, one AI call,
      // counted as a DIY refresh so it can't be farmed, and store
      // them back so the next open costs nothing. A capped or
      // failed fill just serves the ideas without tips.
      const needsTips = storedIdeas.some(
        (idea) =>
          !Array.isArray((idea as { photo_tips?: unknown }).photo_tips) ||
          ((idea as { photo_tips?: string[] }).photo_tips ?? []).length === 0,
      );
      if (shouldFillPhotoTips(request.nextUrl.searchParams, needsTips)) {
        const releaseTips = await acquireLock(`scan-tips:${scanId}`);
        try {
          const { data: fresh } = await serverDb.from('scans').select('diy_ideas').eq('id', scanId).single();
          const freshIdeas = Array.isArray((fresh as { diy_ideas?: unknown } | null)?.diy_ideas)
            ? ((fresh as { diy_ideas: DIYIdea[] }).diy_ideas)
            : [];
          const freshVisible = filterFeasibleIdeas(
            visibleStoredIdeas(freshIdeas).map((idea) => withEffectiveRequirements(idea)),
            packagingType,
            scan.materials || [],
          );
          if (freshVisible.length > 0 && freshVisible.every((idea) => Array.isArray(idea.photo_tips) && idea.photo_tips.length > 0)) {
            ideas = freshVisible;
          } else {
            const filled = await fillMissingPhotoTips(userId, user.isAnonymous, refreshCap, scanId, storedIdeas, reportedExamples);
            if (filled) ideas = filled;
          }
        } finally {
          releaseTips();
        }
      }
      // Stored set served with no generation call. storedOnly
      // lookups are read-only page loads and are not counted,
      // so the cache rate compares generation vs reuse. A
      // photo-tips backfill may have spent an AI call above,
      // so that path is not claimed as a zero-cost hit.
      if (!storedOnly && !needsTips) {
        recordAiMetric('diy', 'cache_hit', {
          latencyMs: Date.now() - diyRequestStartedAt, provider: 'cache', cacheHit: true, ideas: ideas.length,
        });
      }
      return NextResponse.json({
        success: true,
        scan,
        packagingType,
        diyIdeas: storedOnly
          ? [...ideas, ...chosenSnapshots(rawStoredIdeas).filter((s) => !ideas.some((i) => i.title === s.title))]
          : ideas,
        fromStored: true,
        research: researchJson,
      });
    }

    // Shared DIY cache: ideas depend only on packaging + materials,
    // so a set generated for an earlier scan with the same key
    // serves this scan's first open with no AI call and no refresh
    // spent. Refresh always generates fresh. Needs the one-time
    // SQL: CREATE TABLE IF NOT EXISTS public.diy_idea_cache
    // (cache_key TEXT PRIMARY KEY, ideas JSONB NOT NULL,
    // updated_at TIMESTAMPTZ DEFAULT now()); until it exists the
    // lookup fails soft and generation runs as before.
    const cacheKey = [
      packagingType.trim().toLowerCase(),
      ...(scan.materials || []).map((m: string) => m.trim().toLowerCase()).sort(),
    ].join('|');
    if (!refresh) {
      try {
        const { data: cached, error: cacheError } = await serverDb
          .from('diy_idea_cache')
          .select('ideas')
          .eq('cache_key', cacheKey)
          .maybeSingle();
        const cachedIdeas = !cacheError && Array.isArray((cached as { ideas?: unknown } | null)?.ideas)
          ? filterFeasibleIdeas(
              ((cached as { ideas: DIYIdea[] }).ideas).map((idea) => withEffectiveRequirements(idea)),
              packagingType,
              scan.materials || [],
            )
          : [];
        if (cachedIdeas.length > 0) {
          const releaseStore = await acquireLock(`scan-ideas:${scanId}`);
          try {
            const chosen = preserveChosenSnapshots(rawStoredIdeas, await chosenTitlesForScan(scanId), cachedIdeas.map((i) => i.title));
            await serverDb
              .from('scans')
              .update({ diy_ideas: [...cachedIdeas, ...reportedExamples, ...chosen] })
              .eq('id', scanId);
          } catch {
            // Store is best-effort; ideas still return.
          } finally {
            releaseStore();
          }
          recordAiMetric('diy', 'cache_hit', {
            latencyMs: Date.now() - diyRequestStartedAt, provider: 'cache', cacheHit: true, ideas: cachedIdeas.length,
          });
          return NextResponse.json({
            success: true,
            scan,
            packagingType,
            diyIdeas: cachedIdeas,
            fromStored: true,
            research: researchJson,
          });
        }
      } catch {
        // Cache is an optimization: any failure generates.
      }
    }

    // Generating ideas burns an AI call, so it is capped per day:
    // Initial idea sets never count. Refreshes: 3/day guests,
    // 10/day signed in, max 5 per project signed in.
    if (refresh && !user.isAnonymous && (await diyRefreshPerScanUsed(userId, scanId)) >= 5) {
      return NextResponse.json(
        { success: false, error: 'Idea refresh limit reached for this project (5 a day). Try another project or tomorrow.' },
        { status: 429 },
      );
    }
    if (refresh && (await overAttemptCap(userId, 'diy_refresh', null, null, refreshCap))) {
      return NextResponse.json(
        {
          success: false,
          error: user.isAnonymous
            ? 'Daily idea refresh limit reached (3 refreshes after the first set for guest accounts). Sign in with Google for 10 a day.'
            : 'Daily idea refresh limit reached (10). Try again tomorrow.',
        },
        { status: 429 },
      );
    }
    // Shared guest pool: refreshes used to be outside it, so
    // minting a fresh guest bought 10 more refreshes with no
    // aggregate limit. All guests together now share the 40/day
    // pool with scans, verifications and guesses.
    if (user.isAnonymous && (await guestPoolUsed()) >= GUEST_DAILY_POOL) {
      return NextResponse.json(
        { success: false, error: await guestPoolMessage() },
        { status: 429 },
      );
    }
    // Claim the attempt (insert-then-count) instead of the old
    // check-then-log: two requests racing the cap check above could
    // both pass and both burn an AI call.
    if (await aiVelocityExceeded(userId)) {
      return NextResponse.json({ success: false, error: AI_VELOCITY_MESSAGE }, { status: 429 });
    }
    const claim = refresh ? await claimAttemptWithId(userId, 'diy_refresh', null, null, refreshCap, user.isAnonymous, scanId, user.isAnonymous ? null : 5) : { overCap: false, attemptId: null };
    if (claim.overCap) {
      return NextResponse.json(
        {
          success: false,
          error: claim.reason === 'retry'
            ? 'Could not verify the refresh limit. Try again.'
            : claim.reason === 'project'
            ? 'Idea refresh limit reached for this project (5 a day). Try another project or tomorrow.'
            : claim.reason === 'global'
            ? GLOBAL_AI_MESSAGE
            : claim.reason === 'pool'
              ? await guestPoolMessage()
              : user.isAnonymous
                ? 'Daily idea refresh limit reached (3 refreshes after the first set for guest accounts). Sign in with Google for 10 a day.'
                : 'Daily idea refresh limit reached (10). Try again tomorrow.',
        },
        { status: claim.reason === 'retry' ? 503 : 429 },
      );
    }

    // A refresh must actually be different: previous and reported
    // titles ride along as an avoid-list.
    const avoidTitles = [
      ...storedIdeas.map((idea) => idea.title),
      ...reportedExamples.map((idea) => idea.title),
    ];
    const diyStartedAt = Date.now();
    diyLatestStart.set(scanId, diyStartedAt);
    const { ideas, error } = await runDIYAgent(packagingType, scan.materials || [], Date.now() + 50000, constraints, avoidTitles, scan.material_condition ?? null);
    recordAiMetric('diy', error ? 'error' : 'ok', {
      latencyMs: Date.now() - diyStartedAt, ideas: ideas?.length ?? 0, cacheHit: false,
    });

    // A failed generation never returns template ideas: there is
    // no fallback set anymore. On a refresh, return an error
    // instead, so the results page keeps the ideas already on
    // screen and shows a retry message (its refresh handler only
    // swaps ideas on a successful response). On a first generation
    // for an old scan with no stored ideas, the same 503 says
    // there are no ideas to show yet. The user keeps their current
    // ideas (if any) and can retry. The claimed refresh is
    // refunded: a failed generation produced nothing, so it must
    // not spend the user's allowance or a shared guest-pool slot.
    if (error) {
      await refundAttemptCapped(claim.attemptId, userId, 'diy_refresh', refreshCap);
      const noFeasible = error.message.includes('no feasible ideas');
      return NextResponse.json(
        {
          success: false,
          error: noFeasible
            ? refresh
              ? 'No new feasible idea. Current ideas unchanged.'
              : 'No feasible DIY idea for this packaging came back. Please try again.'
            : refresh
              ? 'Idea generation failed. Current ideas unchanged.'
              : 'Could not generate DIY ideas right now — the AI service failed. Please try again later.',
        },
        { status: 503 },
      );
    }

    // Best-effort store: the column may not exist yet (one-time SQL
    // pending), in which case this is a no-op and the next open
    // regenerates again. A failed store never fails the request.
    const releaseStore = await acquireLock(`scan-ideas:${scanId}`);
    try {
      if ((diyLatestStart.get(scanId) ?? 0) <= diyStartedAt) {
        // Preserve reports filed while generation ran.
        const { data: fresh } = await serverDb.from('scans').select('diy_ideas').eq('id', scanId).single();
        const freshRaw = Array.isArray((fresh as { diy_ideas?: unknown } | null)?.diy_ideas)
          ? ((fresh as { diy_ideas: DIYIdea[] }).diy_ideas)
          : rawStoredIdeas;
        const chosen = preserveChosenSnapshots(freshRaw, await chosenTitlesForScan(scanId), ideas.map((i) => i.title));
        await serverDb
          .from('scans')
          .update({ diy_ideas: [...ideas, ...preserveReportedExamples(freshRaw), ...chosen] })
          .eq('id', scanId);
      }
    } catch {
      // Column missing — ideas still return fine below.
    } finally {
      releaseStore();
    }
    // Cache unfiltered sets for the next scan with the same key.
    // Filtered refreshes are personal to those filters, not cached.
    if (!constraints.maxMinutes && !constraints.noExtraSupplies && !constraints.noCutting) {
      try {
        await serverDb.from('diy_idea_cache').upsert({
          cache_key: cacheKey,
          ideas,
          updated_at: new Date().toISOString(),
        });
      } catch {
        // Table missing — generation already succeeded.
      }
    }

    return NextResponse.json({
      success: true,
      scan,
      packagingType,
      diyIdeas: ideas,
      fromStored: false,
      research: researchJson,
    });
  } catch (error) {
    return handleRouteError(error, 'DIY ideas API error:');
  }
}

export const maxDuration = 60;
