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
 * Every table is exported paginated with an exact count
 * verified per page (src/lib/backup/paginated-export.ts): a
 * bare select('*') would silently truncate at the PostgREST
 * row cap, and a truncated backup must fail loudly instead.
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
import {
  BACKUP_PAGE_SIZE,
  fetchAllRowsVerified,
} from '@/lib/backup/paginated-export';
import { backupChecksums } from '@/lib/backup/checksums';
import { exportWithSecondPassCheck } from '@/lib/backup/snapshot-consistency';

export const runtime = 'edge';

// All user-owned tables, each with the stable primary-key
// columns pages are ordered by (ordering by a non-unique or
// absent key would let pages overlap/skip rows). Supabase auth
// identities are NOT in here (auth schema is not exportable via
// PostgREST) — account recovery is re-signup + email relink,
// docs/backup-restore.md. Operational tables (alert_events,
// ai_metrics, rate_limit_buckets) are deliberately excluded:
// they are prunable telemetry, not user data to restore.
const TABLES = [
  { name: 'users', orderBy: ['id'] },
  { name: 'scans', orderBy: ['id'] },
  { name: 'user_actions', orderBy: ['id'] },
  { name: 'usage_attempts', orderBy: ['id'] },
  { name: 'project_checklists', orderBy: ['user_id', 'scan_id', 'project_title'] },
  { name: 'user_supplies', orderBy: ['user_id'] },
  { name: 'diy_idea_cache', orderBy: ['cache_key'] },
] as const;

export async function GET(request: NextRequest) {
  try {
    assertServiceKey();
    if (!backupTokenMatches(request.headers.get('x-backup-token'))) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Sequential per-table export, NOT one transaction: the
    // window below makes the cross-table seam visible instead
    // of implying a point-in-time snapshot (checksums.ts).
    // Second-pass recheck (snapshot-consistency.ts): every table
    // is exported twice and per-table checksums must match, with
    // one whole-export retry; still changing = fail, no backup
    // file that straddles a write. export_window covers all
    // passes, so its width is the honest seam width.
    const exportStartedAt = new Date().toISOString();
    const exportOnce = async () => {
      const tables: Record<string, unknown[]> = {};
      for (const { name: table, orderBy } of TABLES) {
        const exported = await fetchAllRowsVerified<Record<string, unknown>>(
          table,
          async (from, to) => {
            let query = serverDb.from(table).select('*', { count: 'exact' });
            for (const column of orderBy) query = query.order(column, { ascending: true });
            const { data, count, error } = await query.range(from, to);
            return {
              data: (data ?? null) as Record<string, unknown>[] | null,
              count,
              error,
          };
        },
        (row) => orderBy.map((column) => String(row[column] ?? '')).join('\u0000'),
      );
      tables[table] = exported.map((row) => {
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
    return { tables, checksums: await backupChecksums(tables) };
    };
    const { tables, checksums, consistency } =
      await exportWithSecondPassCheck(exportOnce);

    const exportedAt = new Date().toISOString();
    const date = exportedAt.slice(0, 10);
    const body = {
      exported_at: exportedAt,
      export_window: { started_at: exportStartedAt, finished_at: exportedAt },
      // Per-table + overall SHA-256 over canonical JSON; the
      // offline validator recomputes and refuses a mismatch.
      checksums,
      // Second-pass checksum recheck result; absence on older
      // backups = sequential export with no recheck (validator
      // flags it as the weaker guarantee).
      snapshot_consistency: consistency,
      counts: Object.fromEntries(
        Object.entries(tables).map(([name, rows]) => [name, rows.length]),
      ),
      // Counts above were verified against the exact PostgREST
      // count on every page; a mismatch fails the export (500)
      // instead of producing a silently truncated backup.
      pagination: { page_size: BACKUP_PAGE_SIZE, counts_verified: true },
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
