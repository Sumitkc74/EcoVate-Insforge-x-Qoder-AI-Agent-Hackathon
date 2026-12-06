/**
 * GET /api/supplies
 * POST /api/supplies { supplies }
 *
 * Supplies the user already owns, ticked in the "What do you
 * already have?" picker on the results page. One row per user, so
 * the picks follow them across browsers. The results page keeps the
 * browser copy as the instant store and syncs here in the
 * background; a missing table (one-time SQL not run yet) just means
 * "server unavailable" — the page falls back to the browser copy,
 * never an error.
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

// Stored exactly as the picker toggles them (the chip strings from
// the ideas' materials lists): the picker matches by exact string,
// so lowercasing here would break the match. Trimmed, empties
// dropped, exact duplicates dropped, capped at 100 items.
function cleanSupplies(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of value as unknown[]) {
    if (typeof s !== 'string') continue;
    const trimmed = s.trim();
    if (!trimmed || trimmed.length > 100 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= 100) break;
  }
  return out;
}

export async function GET(request: NextRequest) {
  try {
    assertServiceKey();
    const user = await requireUser(request);
    if (!user) return unauthorizedResponse();
    const { data, error } = await serverDb
      .from('user_supplies')
      .select('supplies, updated_at')
      .eq('user_id', user.id)
      .single();
    if (error) {
      // No row yet and a missing table look the same from here:
      // either way there is nothing stored, and the page keeps its
      // browser copy. serverAvailable only distinguishes them so
      // the page knows whether a browser copy is worth pushing up.
      return NextResponse.json({
        success: true,
        supplies: [],
        serverAvailable: !isMissingTableError(error),
      });
    }
    return NextResponse.json({
      success: true,
      supplies: cleanSupplies((data as { supplies?: unknown }).supplies),
      updatedAt: (data as { updated_at?: string }).updated_at ?? null,
      serverAvailable: true,
    });
  } catch (error) {
    return handleRouteError(error, 'Supplies API error:');
  }
}

export async function POST(request: NextRequest) {
  try {
    assertServiceKey();
    const user = await requireUser(request);
    if (!user) return unauthorizedResponse();
    const body = (await request.json()) as { supplies?: unknown; baseUpdatedAt?: unknown };
    const supplies = cleanSupplies(body.supplies);
    // Stale-tab guard: a tab that loaded an older copy must not
    // overwrite newer picks from another tab.
    if (typeof body.baseUpdatedAt === 'string') {
      const { data: current } = await serverDb.from('user_supplies').select('supplies, updated_at').eq('user_id', user.id).single();
      const currentAt = (current as { updated_at?: string } | null)?.updated_at;
      if (currentAt && currentAt !== body.baseUpdatedAt) {
        return NextResponse.json({ success: false, conflict: true, supplies: cleanSupplies((current as { supplies?: unknown }).supplies), updatedAt: currentAt, serverAvailable: true }, { status: 409 });
      }
    }
    const updatedAt = new Date().toISOString();
    const { error } = await serverDb.from('user_supplies').upsert({
      user_id: user.id,
      supplies,
      updated_at: updatedAt,
    });
    if (error) {
      // Missing table (SQL not run yet): the browser copy is the
      // picks. Not an error status — the page already saved them
      // locally and just won't sync this time.
      return NextResponse.json({ success: false, serverAvailable: !isMissingTableError(error) });
    }
    return NextResponse.json({ success: true, updatedAt, serverAvailable: true });
  } catch (error) {
    return handleRouteError(error, 'Supplies API error:');
  }
}
