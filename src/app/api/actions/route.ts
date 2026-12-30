/**
 * POST /api/actions
 *
 * Log a chosen DIY idea (diy_selected) for the signed-in user, so it
 * can be resumed later from the dashboard or History. The caller is
 * authenticated by session token (see lib/server-auth); the user id
 * comes from the validated token, never the body. Only the chosen-idea
 * action is accepted here — points are only ever awarded by
 * /api/verify after the AI approves the photo.
 */

import { NextRequest, NextResponse } from 'next/server';
import { serverDb } from '@/lib/data/supabase';
import {
  requireUser,
  unauthorizedResponse,
  handleRouteError,
} from '@/lib/auth/server-auth';
import { environmentalImpactMetrics, parsePackagingSizeBand } from '@/lib/emission-factors';
import { correctionFromScanRow } from '@/lib/scan-corrections';
import { matchStoredProjectTitle, storedIdeaTitles } from '@/lib/verify/project-choice';

export async function POST(request: NextRequest) {
  try {
    const user = await requireUser(request);
    if (!user) return unauthorizedResponse();
    const userId = user.id;

    const body = await request.json();
    // estimatedCo2Saved may still arrive from older clients; it
    // is the AI idea's number and is deliberately not read —
    // points are factor-based (see below), so nothing the
    // client sends can set the saving a project earns from.
    // packagingType in the body is deliberately not read: the
    // stored packaging comes from server rows (below), so a
    // client cannot price its own project with a heavier type.
    const { scanId, actionType, projectTitle: submittedProjectTitle } = body;

    if (!scanId || actionType !== 'diy_selected') {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }

    // Temp ids are scans that were never saved — nothing can be
    // logged against them — and the scan must belong to the caller.
    if (typeof scanId === 'string' && scanId.startsWith('temp_')) {
      return NextResponse.json({ error: 'Scan was not saved' }, { status: 400 });
    }
    const { data: scan } = await serverDb
      .from('scans')
      .select('*')
      .eq('id', scanId)
      .single();
    if (!scan) {
      return NextResponse.json({ error: 'Scan not found' }, { status: 404 });
    }
    if ((scan as { user_id: string }).user_id !== userId) {
      return NextResponse.json({ error: 'Not your scan' }, { status: 403 });
    }
    // No DIY choice on a scan that was never analysed: choosing
    // one would strand a project on a failed scan that verify
    // refuses. (See /api/verify for why '*' is safe before the
    // scan_error column exists.)
    if ((scan as { scan_error?: string | null }).scan_error) {
      return NextResponse.json(
        { error: 'Scan failed. Retry it from History first.' },
        { status: 400 },
      );
    }

    // The chosen title must be an idea the server stored on this
    // scan. Without this, a client could save a trivial invented
    // "project" as its choice and later verify a photo of the
    // untouched packaging against it. Ideas are generated and
    // stored by /api/diy-ideas before the UI offers a choice, so
    // a genuine pick always matches; the canonical stored
    // spelling is what gets recorded.
    const projectTitle = matchStoredProjectTitle(
      submittedProjectTitle,
      storedIdeaTitles((scan as { diy_ideas?: unknown }).diy_ideas),
    );
    if (!projectTitle) {
      return NextResponse.json(
        { error: 'Open the DIY ideas for this scan and choose one of them.' },
        { status: 400 },
      );
    }

    // A diy_selected row records the chosen idea so it can be resumed
    // later from the dashboard or History (project_title already has
    // a column; packaging_type / estimated_co2_saved need the one-time
    // SQL below — until it is run, the insert falls back to the
    // columns that exist and resume uses generic defaults).
    const insertRow: Record<string, unknown> = {
      user_id: userId,
      scan_id: scanId,
      action_type: actionType,
      impact_score: 0,
    };
    insertRow.project_title = projectTitle;
    // The stored saving is factor-derived, never the client's
    // AI-idea number: scan materials + assumed weight for the
    // packaging type x the published avoided-vs-landfill
    // factor (lib/emission-factors.ts). The packaging type
    // comes from server rows only — the scan row, then the
    // 'scanned' action the scan route wrote — and only then
    // never the client's.
    // /api/verify recomputes this itself at award time; the
    // stored central value is what resume screens display.
    // No factor (unknown material, no packaging type): store
    // nothing rather than an AI guess — verify awards the
    // base 10 points for such a project.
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
    if (serverPackagingType) insertRow.packaging_type = serverPackagingType;
    // Upcycle basis (not recycling): a validated stored
    // correction overrides the assumed weight/split.
    const metrics = environmentalImpactMetrics({
      materials: (scan as { materials?: string[] | null }).materials,
      packagingType: serverPackagingType,
      corrected: correctionFromScanRow(scan as Parameters<typeof correctionFromScanRow>[0]),
      sizeBand: parsePackagingSizeBand(
        (scan as { packaging_size_band?: unknown }).packaging_size_band,
      ),
    });
    const factorBasis = { saving: metrics.upcycle, points: metrics.pointsIfVerified };
    if (factorBasis.saving) {
      insertRow.estimated_co2_saved = Math.round(factorBasis.saving.central * 10000) / 10000;
    }

    // Double-count guard: re-selecting the same project for
    // the same scan while that choice is still live returns
    // the existing row instead of stacking another
    // diy_selected (each carrying an estimated saving) that a
    // total could count twice. A newer completion/failure for
    // the scan ends the live choice, so re-choosing after one
    // inserts normally.
    {
      const { data: prior } = await serverDb
        .from('user_actions')
        .select('*')
        .eq('user_id', userId)
        .eq('scan_id', scanId)
        .in('action_type', ['diy_selected', 'diy_completed', 'diy_pending', 'diy_failed'])
        .order('created_at', { ascending: false })
        .limit(1)
        .single();
      const priorRow = prior as { action_type?: string; project_title?: string | null } | null;
      if (
        priorRow?.action_type === 'diy_selected' &&
        priorRow.project_title === projectTitle
      ) {
        return NextResponse.json({
          success: true,
          action: prior,
          duplicate: true,
          factorSavingKg: factorBasis.saving?.central ?? null,
          pointsIfVerified: factorBasis.points,
        });
      }
    }

    let { data, error } = await serverDb.from('user_actions').insert([insertRow]).select().single();

    if (error && /packaging_type|estimated_co2_saved|42703/.test(
      `${(error as { code?: string }).code || ''} ${(error as { message?: string }).message || ''}`,
    )) {
      // New columns not added yet: retry with only the columns that exist.
      const fallbackRow: Record<string, unknown> = {
        user_id: userId,
        scan_id: scanId,
        action_type: actionType,
        impact_score: 0,
      };
      if (insertRow.project_title) fallbackRow.project_title = insertRow.project_title;
      ({ data, error } = await serverDb.from('user_actions').insert([fallbackRow]).select().single());
    }

    if (error) {
      throw error;
    }

    return NextResponse.json({
      success: true,
      action: data,
      // What finishing this project would earn, on the factor
      // basis verify will recompute: central saving (null when
      // no factor covers the scan) and the points it maps to.
      factorSavingKg: factorBasis.saving?.central ?? null,
      pointsIfVerified: factorBasis.points,
    });

  } catch (error) {
    return handleRouteError(error, 'Actions API error:');
  }
}

export const runtime = 'edge';
