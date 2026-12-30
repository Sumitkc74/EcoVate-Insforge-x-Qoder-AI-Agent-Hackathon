/**
 * POST /api/scan-corrections
 *
 * Persist the owner's corrected weight / material proportions
 * for one scan, and return the recalculated Impact figures and
 * DIY points basis on that corrected basis.
 *
 * Ownership + validation are server-side (lib/scan-corrections):
 * only the scan's own detected materials, weight 1 g–5 kg,
 * shares normalised to 100. The stored correction then feeds
 * /api/diy-ideas research figures, same-photo dedupe, the
 * /api/actions points preview, and the /api/verify award —
 * all through environmentalImpactMetrics (via correctionImpact
 * here), so preview, saved figures, and the award price one
 * basis one way, reward cap included.
 *
 * Graceful before docs/analytics.sql runs: the update fails on
 * the missing columns, nothing is stored, and the response is
 * persisted:false with the recalculated figures, so the page
 * can label the correction preview-only.
 */

import { NextRequest, NextResponse } from 'next/server';
import { serverDb } from '@/lib/data/supabase';
import {
  assertServiceKey,
  requireUser,
  unauthorizedResponse,
  handleRouteError,
} from '@/lib/auth/server-auth';
import {
  correctionImpact,
  isMissingCorrectionColumnError,
  validateScanCorrection,
} from '@/lib/scan-corrections';
import { materialCompositionNote } from '@/lib/primary-material';
import { parsePackagingSizeBand } from '@/lib/emission-factors';
import { runResearchAgent } from '@/lib/agents/research-agent';

export async function POST(request: NextRequest) {
  try {
    assertServiceKey();
    const user = await requireUser(request);
    if (!user) return unauthorizedResponse();

    const body = await request.json().catch(() => ({}));
    const scanId = typeof body.scanId === 'string' ? body.scanId : '';
    if (!scanId || scanId.startsWith('temp_')) {
      return NextResponse.json({ error: 'Scan was not saved' }, { status: 400 });
    }

    const { data: scan, error: scanError } = await serverDb
      .from('scans')
      .select('*')
      .eq('id', scanId)
      .single();
    if (scanError || !scan) {
      return NextResponse.json({ error: 'Scan not found' }, { status: 404 });
    }
    if ((scan as { user_id: string }).user_id !== user.id) {
      return NextResponse.json({ error: 'Not your scan' }, { status: 403 });
    }
    if ((scan as { scan_error?: string | null }).scan_error) {
      return NextResponse.json(
        { error: 'Scan failed. Retry it from History first.' },
        { status: 400 },
      );
    }

    const validation = validateScanCorrection(
      { weightGrams: body.weightGrams, shares: body.shares },
      (scan as { materials?: string[] | null }).materials,
    );
    if (!validation.ok) {
      return NextResponse.json({ error: validation.error }, { status: 400 });
    }
    const { basis } = validation;
    const materials = (scan as { materials?: string[] | null }).materials ?? [];
    // Packaging type from server rows (scan row, then the
    // 'scanned' action), same resolution as /api/actions and
    // /api/verify: the reward cap prices a corrected weight
    // against this packaging's assumed range, so the saved
    // points preview needs the same context the award uses.
    let packagingType = (scan as { packaging_type?: string | null }).packaging_type || null;
    if (!packagingType) {
      const { data: scannedAction } = await serverDb
        .from('user_actions')
        .select('packaging_type')
        .eq('user_id', user.id)
        .eq('scan_id', scanId)
        .eq('action_type', 'scanned')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      packagingType =
        (scannedAction as { packaging_type?: string | null } | null)?.packaging_type || null;
    }
    const sizeBand = parsePackagingSizeBand(
      (scan as { packaging_size_band?: unknown }).packaging_size_band,
    );
    const impact = correctionImpact(basis, { materials, packagingType, sizeBand });
    // Refresh every derived metric, not just the footprint:
    // a share change moves the recyclability score and the
    // breakdown's carbon intensities too. Research is the
    // same local calculation dedupe/diy-ideas run on the
    // corrected basis.
    const { result: research } = await runResearchAgent(
      materials, packagingType || 'unknown', { corrected: basis, sizeBand },
    );

    // Store the correction and the recalculated metrics
    // together, so History/dashboard read the corrected
    // figures without recomputing.
    const { error: updateError } = await serverDb
      .from('scans')
      .update({
        corrected_weight_kg: basis.weightKg,
        corrected_material_breakdown: basis.breakdown,
        carbon_footprint: impact.carbonFootprintKg,
        recyclability_score: research?.recyclability_score ?? null,
      })
      .eq('id', scanId)
      .eq('user_id', user.id);

    if (updateError && !isMissingCorrectionColumnError(updateError)) {
      throw updateError;
    }
    const persisted = !updateError;

    return NextResponse.json({
      success: true,
      persisted,
      serverAvailable: persisted,
      correctedWeightKg: basis.weightKg,
      correctedMaterialBreakdown: basis.breakdown,
      materialBreakdownBasis: 'user_corrected',
      materialBreakdownEstimated: false,
      materialBreakdownNote: materialCompositionNote('user_corrected', basis.breakdown.length),
      carbonFootprintKg: impact.carbonFootprintKg,
      productionPotential: impact.production,
      recyclingPotential: impact.recycling,
      upcyclePotential: impact.upcycle,
      pointsIfVerified: impact.pointsIfVerified,
      recyclabilityScore: research?.recyclability_score ?? null,
      materialBreakdown: research?.material_breakdown ?? basis.breakdown,
      carbonFootprintKnownSharePercent:
        research?.carbon_footprint_known_share_percent ?? null,
      carbonFootprintUnknownMaterials:
        research?.carbon_footprint_unknown_materials ?? [],
      // /api/verify re-reads the stored correction and prices
      // it through the same metrics function as this response.
      verifyUsesCorrection: true,
    });
  } catch (error) {
    return handleRouteError(error, 'Scan corrections API error:');
  }
}

export const runtime = 'edge';
