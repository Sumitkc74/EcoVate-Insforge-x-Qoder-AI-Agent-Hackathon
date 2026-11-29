/**
 * POST /api/backup/fix-flat-photos
 *
 * One-time repair for the Nov 23-24 migration quirk: some photo
 * files landed in the private bucket at flattened keys
 * (scans/<file>, verifications/<file>) while their database rows
 * reference user-prefixed keys (scans/<userId>/<file>). The files
 * exist, the rows point at the wrong path, so those History photos
 * don't render. This moves each flat file to the key its row
 * references. Files with no row, and rows whose file is gone
 * entirely, are left alone and reported, not guessed at.
 *
 * The move list is computed at runtime from the live rows and the
 * live bucket, not hardcoded: a flat file moves only when exactly
 * one row key shares its (prefix, basename) and the destination
 * does not already exist. Re-running after a successful fix is a
 * no-op (moved: []). Rollback, if ever needed, is the encrypted
 * photos backup, which holds the flat files as they were.
 *
 * Auth is the same X-Backup-Token as the backup exports (see
 * lib/backup-auth.ts). Node runtime, maxDuration 60 (Hobby cap).
 * Remove this route once the fix is verified live.
 */

import { NextRequest, NextResponse } from 'next/server';
import { serverDb, serverStorage } from '@/lib/supabase';
import { assertServiceKey, handleRouteError } from '@/lib/server-auth';
import { backupTokenMatches } from '@/lib/backup-auth';
import { storageKeyFromUrl } from '@/lib/storage';

export const runtime = 'nodejs';
export const maxDuration = 60;

const BUCKET = 'user-uploads';
const PREFIXES = ['scans', 'verifications'];

// File entries directly under a prefix (id null = folder).
async function listFlatFiles(prefix: string): Promise<string[]> {
  const { data, error } = await serverStorage.from(BUCKET).list(prefix, { limit: 1000 });
  if (error) throw error;
  return (data ?? [])
    .filter((entry) => entry.id !== null && entry.metadata !== null)
    .map((entry) => `${prefix}/${entry.name}`);
}

async function folderHasFile(folder: string, name: string): Promise<boolean> {
  const { data, error } = await serverStorage.from(BUCKET).list(folder, { limit: 1000 });
  if (error) throw error;
  return (data ?? []).some((entry) => entry.name === name && entry.id !== null);
}

export async function POST(request: NextRequest) {
  try {
    assertServiceKey();
    if (!backupTokenMatches(request.headers.get('x-backup-token'))) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Distinct storage keys referenced by database rows.
    const rowKeys = new Map<string, number>();
    for (const table of ['scans', 'user_actions'] as const) {
      const { data, error } = await serverDb.from(table).select('image_url');
      if (error) throw error;
      for (const row of data ?? []) {
        const key = storageKeyFromUrl((row as { image_url?: string }).image_url ?? null);
        if (key) rowKeys.set(key, (rowKeys.get(key) ?? 0) + 1);
      }
    }

    // Flat files, keyed by their own "prefix/basename".
    const flatKeys = new Set<string>();
    for (const prefix of PREFIXES) {
      for (const flatKey of await listFlatFiles(prefix)) {
        flatKeys.add(flatKey);
      }
    }

    // Candidates: a row key with three segments whose flat twin
    // exists. Group by flat key to catch ambiguity.
    const candidates = new Map<string, string[]>();
    for (const key of rowKeys.keys()) {
      const parts = key.split('/');
      if (parts.length !== 3) continue;
      const [prefix, , base] = parts;
      if (!PREFIXES.includes(prefix)) continue;
      const flatKey = `${prefix}/${base}`;
      if (flatKey === key || !flatKeys.has(flatKey)) continue;
      const list = candidates.get(flatKey) ?? [];
      list.push(key);
      candidates.set(flatKey, list);
    }

    const moved: { from: string; to: string; rows: number }[] = [];
    const skipped: { from: string; to: string; reason: string }[] = [];
    const errors: { from: string; to: string; error: string }[] = [];

    for (const [flatKey, destinations] of candidates) {
      if (destinations.length !== 1) {
        for (const to of destinations) {
          skipped.push({ from: flatKey, to, reason: 'ambiguous: multiple rows share this file' });
        }
        continue;
      }
      const to = destinations[0];
      const [prefix, userId, base] = to.split('/');
      if (await folderHasFile(`${prefix}/${userId}`, base)) {
        skipped.push({ from: flatKey, to, reason: 'destination already exists' });
        continue;
      }
      const { error } = await serverStorage.from(BUCKET).move(flatKey, to);
      if (error) {
        errors.push({ from: flatKey, to, error: error.message });
      } else {
        moved.push({ from: flatKey, to, rows: rowKeys.get(to) ?? 0 });
      }
    }

    return NextResponse.json({
      moved,
      skipped,
      errors,
      counts: { moved: moved.length, skipped: skipped.length, errors: errors.length },
    });
  } catch (error) {
    return handleRouteError(error, 'Fix flat photos API error:');
  }
}
