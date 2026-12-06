/**
 * GET /api/project-checklist?scanId=...&projectTitle=...
 * POST /api/project-checklist { scanId, projectTitle, checkedSteps }
 *
 * A chosen project's step checklist, stored per user so it follows
 * them across browsers. The project page keeps the browser copy as
 * the instant store and syncs here in the background; a missing
 * table (one-time SQL not run yet) just means "server unavailable"
 * — the page falls back to the browser copy, never an error.
 * Only the scan's owner can read or write its checklists.
 */

import { NextRequest, NextResponse } from 'next/server';
import { serverDb } from '@/lib/data/supabase';
import {
  assertServiceKey,
  requireUser,
  unauthorizedResponse,
  handleRouteError,
  isMissingTableError,
} from '@/lib/auth/server-auth';

function cleanSteps(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(
    (value as unknown[])
      .filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < 100),
  )].sort((a, b) => a - b);
}

async function ownScan(userId: string, scanId: string): Promise<boolean> {
  const { data, error } = await serverDb
    .from('scans')
    .select('id')
    .eq('id', scanId)
    .eq('user_id', userId)
    .single();
  return !error && !!data;
}

export async function GET(request: NextRequest) {
  try {
    assertServiceKey();
    const user = await requireUser(request);
    if (!user) return unauthorizedResponse();
    const scanId = request.nextUrl.searchParams.get('scanId');
    const projectTitle = request.nextUrl.searchParams.get('projectTitle');
    if (!scanId || !projectTitle) {
      return NextResponse.json({ error: 'Missing scanId or projectTitle' }, { status: 400 });
    }
    if (!(await ownScan(user.id, scanId))) {
      return NextResponse.json({ error: 'Not your scan' }, { status: 403 });
    }
    const { data, error } = await serverDb
      .from('project_checklists')
      .select('checked_steps, updated_at')
      .eq('user_id', user.id)
      .eq('scan_id', scanId)
      .eq('project_title', projectTitle)
      .single();
    if (error) {
      // No row yet and a missing table look the same from here:
      // either way there is nothing stored, and the page keeps its
      // browser copy. serverAvailable only distinguishes them so
      // the page knows whether a browser copy is worth pushing up.
      return NextResponse.json({
        success: true,
        checkedSteps: [],
        serverAvailable: !isMissingTableError(error),
      });
    }
    return NextResponse.json({
      success: true,
      checkedSteps: cleanSteps((data as { checked_steps?: unknown }).checked_steps),
      updatedAt: (data as { updated_at?: string }).updated_at ?? null,
      serverAvailable: true,
    });
  } catch (error) {
    return handleRouteError(error, 'Project checklist API error:');
  }
}

export async function POST(request: NextRequest) {
  try {
    assertServiceKey();
    const user = await requireUser(request);
    if (!user) return unauthorizedResponse();
    const body = (await request.json()) as {
      scanId?: unknown;
      projectTitle?: unknown;
      checkedSteps?: unknown;
      baseUpdatedAt?: unknown;
    };
    const scanId = typeof body.scanId === 'string' ? body.scanId : '';
    const projectTitle = typeof body.projectTitle === 'string' ? body.projectTitle : '';
    if (!scanId || !projectTitle) {
      return NextResponse.json({ error: 'Missing scanId or projectTitle' }, { status: 400 });
    }
    if (!(await ownScan(user.id, scanId))) {
      return NextResponse.json({ error: 'Not your scan' }, { status: 403 });
    }
    const checkedSteps = cleanSteps(body.checkedSteps);
    if (typeof body.baseUpdatedAt === 'string') {
      const { data: current } = await serverDb.from('project_checklists').select('checked_steps, updated_at').eq('user_id', user.id).eq('scan_id', scanId).eq('project_title', projectTitle).single();
      const currentAt = (current as { updated_at?: string } | null)?.updated_at;
      if (currentAt && currentAt !== body.baseUpdatedAt) {
        return NextResponse.json({ success: false, conflict: true, checkedSteps: cleanSteps((current as { checked_steps?: unknown }).checked_steps), updatedAt: currentAt, serverAvailable: true }, { status: 409 });
      }
    }
    const updatedAt = new Date().toISOString();
    const { error } = await serverDb.from('project_checklists').upsert({
      user_id: user.id,
      scan_id: scanId,
      project_title: projectTitle,
      checked_steps: checkedSteps,
      updated_at: updatedAt,
    });
    if (error) {
      // Missing table (SQL not run yet): the browser copy is the
      // checklist. Not an error status — the page already saved it
      // locally and just won't sync this time.
      return NextResponse.json({ success: false, serverAvailable: !isMissingTableError(error) });
    }
    return NextResponse.json({ success: true, updatedAt, serverAvailable: true });
  } catch (error) {
    return handleRouteError(error, 'Project checklist API error:');
  }
}
