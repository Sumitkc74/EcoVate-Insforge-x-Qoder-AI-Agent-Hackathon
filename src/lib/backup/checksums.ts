/**
 * Content checksums for GET /api/backup (review18 item 13).
 *
 * Counts alone cannot detect a backup whose rows were edited,
 * reordered within a table, or silently altered between export
 * and restore. Each table therefore carries a SHA-256 over a
 * canonical JSON encoding of its rows (object keys sorted
 * recursively, arrays in export order — pages are ordered by
 * primary key, so order is deterministic), plus an overall
 * checksum over the per-table checksums and counts. The offline
 * validator (scripts/backup-restore-test.mjs) recomputes both
 * with the identical canonicalisation and refuses a mismatch;
 * tests/review18-ops.test.mjs cross-checks the two
 * implementations hash-for-hash so they cannot drift apart.
 *
 * This is integrity against accidental corruption/editing, not
 * authenticity: anyone who can edit the file can recompute the
 * checksums. Authenticity comes from the age encryption and
 * keeping the decrypted copy local (docs/backup-restore.md).
 *
 * Snapshot honesty: tables are exported sequentially, not in
 * one database transaction, so the file is not a transactional
 * snapshot — a write landing mid-export can appear in a later
 * table but not an earlier one (or vice versa). The route
 * records export_window {started_at, finished_at} so the seam
 * is visible, per-page exact counts fail the export if a table
 * changes size mid-pagination, and the validator's relationship
 * checks catch cross-table orphans at the seam. A true
 * point-in-time snapshot needs a database-level backup
 * (Supabase PITR / pg_dump in a REPEATABLE READ transaction),
 * which this JSON export does not replace — see
 * docs/backup-restore.md.
 */

export const BACKUP_CHECKSUM_ALGORITHM = 'sha256-canonical-json-v1';

/** Canonical JSON: sorted object keys, JSON scalar encoding. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    // JSON.stringify(undefined) is undefined, not a string;
    // rows from PostgREST never contain undefined, but keep the
    // encoding total so a stray value cannot crash an export.
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
    .join(',')}}`;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export interface BackupChecksums {
  algorithm: typeof BACKUP_CHECKSUM_ALGORITHM;
  tables: Record<string, string>;
  overall: string;
}

export async function backupChecksums(
  tables: Record<string, unknown[]>,
): Promise<BackupChecksums> {
  const perTable: Record<string, string> = {};
  for (const name of Object.keys(tables).sort()) {
    perTable[name] = await sha256Hex(canonicalJson(tables[name]));
  }
  const overall = await sha256Hex(
    canonicalJson(
      Object.keys(perTable)
        .sort()
        .map((name) => ({
          table: name,
          rows: tables[name].length,
          sha256: perTable[name],
        })),
    ),
  );
  return { algorithm: BACKUP_CHECKSUM_ALGORITHM, tables: perTable, overall };
}
