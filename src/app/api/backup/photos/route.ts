/**
 * GET /api/backup/photos
 *
 * Owner-only export of every file in the private user-uploads
 * bucket as a single streamed ZIP — the file half of the backup.
 * GET /api/backup dumps the database rows (with each photo's
 * storage key); without this, a restore would have rows pointing
 * at photos that no longer exist.
 *
 * Auth is the same X-Backup-Token as /api/backup (see
 * lib/backup-auth.ts). The weekly unattended download uses it;
 * there is no browser UI for this export.
 *
 * The bucket is walked directly instead of trusting the database
 * rows, so orphaned files (uploaded but never attached to a row)
 * are included too. A manifest.json entry lists every archived
 * key first, so the ZIP can be matched back to the JSON dump.
 *
 * The archive streams (ReadableStream) so the whole ZIP is never
 * buffered in memory; files download one at a time from storage
 * (each at most 5 MB by the upload cap) and are written as stored
 * (uncompressed) ZIP entries — photos barely compress anyway.
 * The file list is built before streaming starts, so a listing
 * failure still answers a clean 500; a download that fails
 * mid-stream aborts the stream instead — the weekly job verifies
 * the ZIP afterwards, so a truncated archive is caught, never
 * silently kept.
 *
 * Node runtime, maxDuration 60 (Hobby cap): listing + downloads
 * must finish inside one invocation. At the current bucket size
 * (~50 files) that takes seconds; if the bucket ever grows past
 * what fits in 60s the job will report the failure rather than
 * return a partial archive.
 */

import { NextRequest, NextResponse } from 'next/server';
import { serverStorage } from '@/lib/data/supabase';
import { assertServiceKey, handleRouteError } from '@/lib/auth/server-auth';
import { backupTokenMatches } from '@/lib/backup/backup-auth';
import { zipArchive, type ZipEntryInput } from '@/lib/backup/zip-stream';

export const runtime = 'nodejs';
export const maxDuration = 60;

const BUCKET = 'user-uploads';
const LIST_PAGE = 1000;
const MAX_DEPTH = 5;
const MAX_FILES = 5000;

// Recursive walk of the bucket. In the list() response a folder is
// the entry with id and metadata both null; files carry both.
async function listAllKeys(prefix: string, depth: number, out: string[]): Promise<void> {
  if (depth > MAX_DEPTH) {
    throw new Error(`Storage walk too deep at ${prefix || '(root)'}`);
  }
  let offset = 0;
  for (;;) {
    const { data, error } = await serverStorage.from(BUCKET).list(prefix || undefined, {
      limit: LIST_PAGE,
      offset,
      sortBy: { column: 'name', order: 'asc' },
    });
    if (error) throw error;
    const entries = data ?? [];
    for (const entry of entries) {
      const key = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.id === null || entry.metadata === null) {
        await listAllKeys(key, depth + 1, out);
      } else {
        out.push(key);
        if (out.length > MAX_FILES) {
          throw new Error('Too many files in the storage bucket');
        }
      }
    }
    if (entries.length < LIST_PAGE) break;
    offset += LIST_PAGE;
  }
}

async function* photoEntries(
  keys: string[],
  manifest: Uint8Array,
): AsyncGenerator<ZipEntryInput, void, void> {
  yield { name: 'manifest.json', data: manifest };
  for (const key of keys) {
    const { data, error } = await serverStorage.from(BUCKET).download(key);
    if (error) throw error;
    if (!data) throw new Error(`Download returned no data for ${key}`);
    yield { name: key, data: new Uint8Array(await data.arrayBuffer()) };
  }
}

export async function GET(request: NextRequest) {
  try {
    assertServiceKey();
    if (!backupTokenMatches(request.headers.get('x-backup-token'))) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const keys: string[] = [];
    await listAllKeys('', 0, keys);

    const date = new Date().toISOString().slice(0, 10);
    const manifest = new TextEncoder().encode(
      JSON.stringify(
        {
          exported_at: new Date().toISOString(),
          bucket: BUCKET,
          count: keys.length,
          files: keys,
        },
        null,
        2,
      ),
    );

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for await (const chunk of zipArchive(photoEntries(keys, manifest))) {
            controller.enqueue(chunk);
          }
          controller.close();
        } catch (error) {
          // Mid-stream failures cannot change the response status
          // any more, so log them here; the weekly job's ZIP
          // verification is what catches the truncated archive.
          console.error('Photos backup stream error:', error);
          controller.error(error);
        }
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="ecovate-photos-${date}.zip"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    return handleRouteError(error, 'Photos backup API error:');
  }
}
