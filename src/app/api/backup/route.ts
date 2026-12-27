/**
 * GET /api/backup
 *
 * Owner-only full-database export as a dated JSON download:
 * users, scans, user_actions, usage_attempts — every column of
 * every row, plus the raw storage key next to each photo URL so
 * a later storage export can be matched to its row.
 *
 * Auth is a single shared secret, not a user session: EcoVate
 * has no admin role, so the X-Backup-Token header must equal
 * the BACKUP_TOKEN env var. If the env var is unset, token auth
 * is off and every request is refused. The weekly unattended
 * download uses this token; there is no browser UI for it.
 *
 * The dump covers the database rows only. The photo files
 * themselves live in the private user-uploads bucket and are
 * exported by the companion route GET /api/backup/photos.
 */

import { NextRequest, NextResponse } from 'next/server';
import { serverDb } from '@/lib/data/supabase';
import { assertServiceKey, handleRouteError } from '@/lib/auth/server-auth';
import { backupTokenMatches } from '@/lib/backup/backup-auth';
import { storageKeyFromUrl } from '@/lib/data/storage';

export const runtime = 'edge';

// All user-owned tables. Supabase auth identities are NOT in
// here (auth schema is not exportable via PostgREST) — account
// recovery is re-signup + email relink, docs/backup-restore.md.
const TABLES = ['users', 'scans', 'user_actions', 'usage_attempts',
  'project_checklists', 'user_supplies', 'diy_idea_cache'] as const;

export async function GET(request: NextRequest) {
  try {
    assertServiceKey();
    if (!backupTokenMatches(request.headers.get('x-backup-token'))) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const tables: Record<string, unknown[]> = {};
    for (const table of TABLES) {
      const { data, error } = await serverDb.from(table).select('*');
      if (error) throw error;
      tables[table] = (data ?? []).map((row) => {
        const r = row as Record<string, unknown>;
        if (typeof r.image_url === 'string') {
          r.storage_key = storageKeyFromUrl(r.image_url);
        }
        if (typeof r.avatar_url === 'string') {
          r.avatar_storage_key = storageKeyFromUrl(r.avatar_url);
        }
        return r;
      });
    }

    const date = new Date().toISOString().slice(0, 10);
    const body = {
      exported_at: new Date().toISOString(),
      counts: Object.fromEntries(
        Object.entries(tables).map(([name, rows]) => [name, rows.length]),
      ),
      tables,
    };
    return new NextResponse(JSON.stringify(body, null, 2), {
      headers: {
        'Content-Type': 'application/json',
        'Content-Disposition': `attachment; filename="ecovate-backup-${date}.json"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    return handleRouteError(error, 'Backup API error:');
  }
}
