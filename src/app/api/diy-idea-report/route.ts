/**
 * POST /api/diy-idea-report { scanId, ideaTitle, reason, details? }
 *
 * Records a user's problem with one generated DIY idea: Missing
 * supply, Doesn't fit my packaging, or Unclear step. The report is
 * stored on the idea inside the scan's diy_ideas JSONB (see
 * diy-idea-reports.ts), so the weekly backup carries the concrete
 * example with its packaging context. Only the scan's owner can
 * report on its ideas, and the idea snapshot comes from the stored
 * scan — never from the request body.
 */

import { NextRequest, NextResponse } from 'next/server';
import { serverDb, type DIYIdea } from '@/lib/data/supabase';
import {
  assertServiceKey,
  requireUser,
  unauthorizedResponse,
  handleRouteError,
} from '@/lib/auth/server-auth';
import {
  applyIdeaReport,
  cleanReportDetails,
  isReportReason,
  reportReasonLabel,
} from '@/lib/diy-idea-reports';
import { withEffectiveRequirements } from '@/lib/diy-filters';

export async function POST(request: NextRequest) {
  try {
    assertServiceKey();
    const user = await requireUser(request);
    if (!user) return unauthorizedResponse();

    const body = (await request.json()) as {
      scanId?: unknown;
      ideaTitle?: unknown;
      reason?: unknown;
      details?: unknown;
    };
    const scanId = typeof body.scanId === 'string' ? body.scanId.trim() : '';
    const ideaTitle = typeof body.ideaTitle === 'string' ? body.ideaTitle.trim() : '';
    if (!scanId || !ideaTitle) {
      return NextResponse.json({ error: 'Missing scanId or ideaTitle' }, { status: 400 });
    }
    if (!isReportReason(body.reason)) {
      return NextResponse.json({ error: 'Choose a report reason' }, { status: 400 });
    }
    const details = cleanReportDetails(body.details);

    const { data: scan, error: scanError } = await serverDb
      .from('scans')
      .select('id, user_id, diy_ideas, scan_error')
      .eq('id', scanId)
      .eq('user_id', user.id)
      .single();
    if (scanError || !scan) {
      return NextResponse.json({ error: 'Not your scan' }, { status: 403 });
    }
    if ((scan as { scan_error?: string | null }).scan_error) {
      return NextResponse.json(
        { error: 'This scan has no DIY ideas to report on yet' },
        { status: 400 },
      );
    }

    const storedIdeas = Array.isArray((scan as { diy_ideas?: unknown }).diy_ideas)
      ? (((scan as { diy_ideas: unknown[] }).diy_ideas as DIYIdea[]).filter(
          (idea) => idea && typeof idea.title === 'string',
        ) as DIYIdea[])
      : [];
    // Snapshot the effective requirements the user actually saw,
    // so a step-only supply is part of the regression example.
    const effectiveIdeas = storedIdeas.map((idea) =>
      idea.reported_example ? idea : withEffectiveRequirements(idea),
    );
    const { ideas, found } = applyIdeaReport(
      effectiveIdeas,
      ideaTitle,
      body.reason,
      details,
      new Date().toISOString(),
    );
    if (!found) {
      return NextResponse.json(
        { error: "That idea is no longer in this scan's saved ideas" },
        { status: 404 },
      );
    }

    const { error: updateError } = await serverDb
      .from('scans')
      .update({ diy_ideas: ideas })
      .eq('id', scanId)
      .eq('user_id', user.id);
    if (updateError) {
      console.error('DIY idea report update error:', updateError);
      return NextResponse.json(
        { error: 'Could not save your report right now. Please try again.' },
        { status: 503 },
      );
    }

    return NextResponse.json({
      success: true,
      reason: body.reason,
      reasonLabel: reportReasonLabel(body.reason),
    });
  } catch (error) {
    return handleRouteError(error, 'DIY idea report API error:');
  }
}
