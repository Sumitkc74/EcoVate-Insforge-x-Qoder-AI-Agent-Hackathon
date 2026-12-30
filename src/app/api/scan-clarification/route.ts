/**
 * POST /api/scan-clarification
 *
 * Persist disposal-clarification answers for one scan and
 * recalculate every dependent metric from the corrected
 * observations. Answering a question on the results page only
 * updates the recommendation temporarily in the browser; this
 * route is the explicit "Save corrected details" action.
 *
 * The client sends answers, never a built disposal input: the
 * server replays them over the stored canonical input
 * (lib/scan-clarification.ts), each answer required to match
 * the question the deterministic rules ask at that step. A
 * user-confirmed single material replaces the materials list,
 * and research (footprint, score, breakdown) is recomputed on
 * the corrected basis — a saved correction's weight is kept,
 * its shares re-based to the confirmed material. The write is
 * atomic for the critical columns (disposal_input,
 * material_condition, corrected basis): if the database lacks
 * one, nothing lands and the answer says so, instead of a
 * partial save reported as failure.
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
  assessCanonicalDisposal,
  parseCanonicalDisposalInput,
  parseMaterialConditionValue,
} from '@/lib/disposal';
import {
  confirmedSingleMaterial,
  replayClarificationAnswers,
} from '@/lib/scan-clarification';
import { correctionFromScanRow } from '@/lib/scan-corrections';
import { derivePrimaryMaterial } from '@/lib/primary-material';
import { parsePackagingSizeBand } from '@/lib/emission-factors';
import { runResearchAgent } from '@/lib/agents/research-agent';
import {
  degradedPersistenceWarning,
  writeScanRowWithFallback,
} from '@/lib/scan-persistence';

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
    const row = scan as Record<string, unknown>;
    if (row.user_id !== user.id) {
      return NextResponse.json({ error: 'Not your scan' }, { status: 403 });
    }
    if (row.scan_error) {
      return NextResponse.json(
        { error: 'Scan failed. Retry it from History first.' },
        { status: 400 },
      );
    }

    const storedMaterials = Array.isArray(row.materials)
      ? (row.materials as string[])
      : [];
    // Packaging from server rows, as everywhere else.
    let packagingType = typeof row.packaging_type === 'string'
      ? row.packaging_type
      : null;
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
        (scannedAction as { packaging_type?: string } | null)?.packaging_type || null;
    }

    const storedInput = parseCanonicalDisposalInput(row.disposal_input) ?? {
      physical_material: derivePrimaryMaterial(storedMaterials, packagingType),
      contamination: parseMaterialConditionValue(row.material_condition),
      item: typeof row.product_name === 'string' ? row.product_name : null,
      packaging_type: packagingType,
    };
    const replay = replayClarificationAnswers(storedInput, body.answers);
    if (!replay.ok) {
      return NextResponse.json({ error: replay.error }, { status: 400 });
    }
    const input = replay.input;
    const disposal = assessCanonicalDisposal(input);

    // A confirmed single material is the corrected observation
    // the environmental figures must price: replace the list.
    // Otherwise (condition/size/preparation/separability) the
    // detected list stands.
    const confirmed = confirmedSingleMaterial(input);
    const materials = confirmed ? [confirmed] : storedMaterials;

    // Keep a saved correction's weight; re-base its shares to
    // the confirmed material when they named the old one. A
    // correction whose shares no longer validate against the
    // materials is dropped whole, never half-applied.
    const priorCorrection = correctionFromScanRow({
      materials: storedMaterials,
      corrected_weight_kg: row.corrected_weight_kg as number | null,
      corrected_material_breakdown: row.corrected_material_breakdown,
    });
    let corrected = priorCorrection;
    if (priorCorrection && confirmed) {
      corrected = {
        weightKg: priorCorrection.weightKg,
        breakdown: [{ material: confirmed, percentage: 100 }],
      };
    } else if (priorCorrection) {
      corrected = correctionFromScanRow({
        materials,
        corrected_weight_kg: priorCorrection.weightKg,
        corrected_material_breakdown: priorCorrection.breakdown,
      });
    }

    const sizeBand = parsePackagingSizeBand(row.packaging_size_band);
    const { result: research } = await runResearchAgent(
      materials, packagingType || 'unknown', { corrected, sizeBand },
    );

    const update: Record<string, unknown> = {
      materials,
      material_condition: input.contamination,
      disposal_recommendation: disposal.disposal_recommendation,
      disposal_input: input,
      carbon_footprint: research?.carbon_footprint_kg ?? null,
      recyclability_score: research?.recyclability_score ?? null,
      corrected_weight_kg: corrected?.weightKg ?? null,
      corrected_material_breakdown: corrected?.breakdown ?? null,
    };
    const outcome = await writeScanRowWithFallback(update, async (rowToWrite) => {
      const { data, error } = await serverDb
        .from('scans').update(rowToWrite)
        .eq('id', scanId).eq('user_id', user.id)
        .select('id');
      return { data, error };
    }, {
      // The observations themselves are critical: without them
      // the recalculated figures would split from stored state.
      criticalColumns: [
        'disposal_input', 'material_condition',
        'corrected_weight_kg', 'corrected_material_breakdown',
      ],
    });
    if (outcome.error) {
      return NextResponse.json({
        success: false,
        error: 'Your corrected details could not be saved. Please try again.',
        persisted: false,
        persistenceDegraded: true,
        droppedFields: outcome.droppedFields,
        saveWarning: degradedPersistenceWarning(outcome.droppedFields),
      }, { status: 503 });
    }

    return NextResponse.json({
      success: true,
      persisted: true,
      disposal,
      disposalInput: input,
      materials,
      materialCondition: input.contamination,
      carbonFootprintKg: research?.carbon_footprint_kg ?? null,
      recyclabilityScore: research?.recyclability_score ?? null,
      estimatedWeightKg: research?.estimated_weight_kg ?? null,
      weightEstimate: research?.weight_estimate ?? null,
      materialBreakdown: research?.material_breakdown ?? [],
      materialBreakdownBasis: research?.material_breakdown_basis ?? 'unknown',
      materialBreakdownEstimated: research?.material_breakdown_estimated ?? false,
      materialBreakdownNote: research?.material_breakdown_note ?? null,
      correctedWeightKg: corrected?.weightKg ?? null,
      correctedMaterialBreakdown: corrected?.breakdown ?? null,
      persistenceDegraded: outcome.persistenceDegraded,
      droppedFields: outcome.droppedFields,
      saveWarning: degradedPersistenceWarning(outcome.droppedFields),
    });
  } catch (error) {
    return handleRouteError(error, 'Scan clarification API error:');
  }
}

export const runtime = 'edge';
