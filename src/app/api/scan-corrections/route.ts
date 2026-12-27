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
 * /api/diy-ideas research figures and /api/actions points
 * preview. NOTE: /api/verify recomputes its award from
 * materials + packaging type today, so until it also reads the
 * correction, the final award can differ from this preview —
 * the response says so (verifyUsesCorrection: false) and the
 * results page labels it, rather than promising the preview.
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
    const impact = correctionImpact(basis);

    // Store the correction and the recalculated production
    // footprint together, so History/dashboard read the
    // corrected figure without recomputing.
    const { error: updateError } = await serverDb
      .from('scans')
      .update({
        corrected_weight_kg: basis.weightKg,
        corrected_material_breakdown: basis.breakdown,
        carbon_footprint: impact.carbonFootprintKg,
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
      recyclingPotential: impact.recycling,
      upcyclePotential: impact.upcycle,
      pointsIfVerified: impact.pointsIfVerified,
      // Honest label until /api/verify reads the correction.
      verifyUsesCorrection: false,
    });
  } catch (error) {
    return handleRouteError(error, 'Scan corrections API error:');
  }
}

export const runtime = 'edge';
