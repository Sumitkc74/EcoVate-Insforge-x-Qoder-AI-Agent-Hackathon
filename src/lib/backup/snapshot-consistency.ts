/**
 * Second-pass consistency recheck for GET /api/backup.
 *
 * Tables export sequentially over PostgREST, not in one database
 * transaction, so a write landing mid-export can appear in a
 * later table but not an earlier one (checksums.ts). A true
 * point-in-time snapshot needs a database-level backup (Supabase
 * PITR / pg_dump in a REPEATABLE READ transaction), which this
 * JSON export does not replace.
 *
 * Feasible substitute implemented here: export every table, then
 * export every table AGAIN and compare the per-table SHA-256
 * checksums. Equality means no table changed between its two
 * reads, so a cross-table write (new user + their scan, a delete
 * cascading to children, an in-place update) cannot be half-in:
 * wherever it landed relative to the two passes, at least one
 * table's checksum differs — unless it landed entirely before
 * the first pass (fully in) or after the second pass read both
 * tables (fully out). On a diff the whole export retries once;
 * if it is still changing, the export fails loudly instead of
 * handing out a backup known to straddle a write. The weekly
 * job can simply run again when writes settle.
 *
 * Honest limits, do not overclaim:
 * - Not a transaction. ABA changes (write then revert to the
 *   exact prior bytes between the two reads of a table) are
 *   invisible — harmless for restore, since the bytes match.
 * - The photos ZIP is a separate request; the JSON/ZIP pair
 *   seam remains (docs/backup-restore.md pair-date check).
 * - Cost is ~2x export reads (4x on the retry path). Tables are
 *   small; correctness of the only backup beats read cost.
 */

import type { BackupChecksums } from './checksums';

export const SNAPSHOT_CONSISTENCY_METHOD =
  'second-pass-checksum-recheck-v1';
export const SNAPSHOT_MAX_ATTEMPTS = 2;

export interface SnapshotConsistency {
  method: typeof SNAPSHOT_CONSISTENCY_METHOD;
  /** True only when pass 1 and pass 2 checksums matched. */
  second_pass_verified: true;
  /** 1 = matched first try, 2 = matched after one retry. */
  attempts: number;
  /** Tables that changed on the failed attempt ([] if none). */
  changed_tables_on_retry: string[];
}

export class SnapshotChangedError extends Error {
  readonly changedTables: string[];
  constructor(changedTables: string[]) {
    super(
      `backup export: tables changed during export ` +
      `(${changedTables.join(', ')}); refusing a backup that ` +
      'straddles a write — retry the backup',
    );
    this.name = 'SnapshotChangedError';
    this.changedTables = changedTables;
  }
}

/** Sorted names of tables whose checksum differs (or is absent). */
export function diffTableChecksums(
  first: BackupChecksums,
  second: BackupChecksums,
): string[] {
  const names = new Set([
    ...Object.keys(first.tables),
    ...Object.keys(second.tables),
  ]);
  return [...names]
    .filter((name) => first.tables[name] !== second.tables[name])
    .sort();
}

export interface ExportPass<Tables> {
  tables: Tables;
  checksums: BackupChecksums;
}

/**
 * Run `exportOnce` twice per attempt and require identical
 * per-table checksums. Returns the FIRST pass's tables (the
 * second pass is a recheck, discarded) so export_window and row
 * order describe one coherent read set. Throws
 * SnapshotChangedError after `maxAttempts` changing attempts;
 * any error from exportOnce itself propagates immediately
 * (a failed read is not a consistency diff to retry blindly —
 * the paginated exporter already fails loudly on its own).
 */
export async function exportWithSecondPassCheck<Tables>(
  exportOnce: () => Promise<ExportPass<Tables>>,
  maxAttempts: number = SNAPSHOT_MAX_ATTEMPTS,
): Promise<{
  tables: Tables;
  checksums: BackupChecksums;
  consistency: SnapshotConsistency;
}> {
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error('snapshot export: maxAttempts must be a positive integer');
  }
  let changedOnRetry: string[] = [];
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const first = await exportOnce();
    const second = await exportOnce();
    const changed = diffTableChecksums(first.checksums, second.checksums);
    if (changed.length === 0) {
      return {
        tables: first.tables,
        checksums: first.checksums,
        consistency: {
          method: SNAPSHOT_CONSISTENCY_METHOD,
          second_pass_verified: true,
          attempts: attempt,
          changed_tables_on_retry: changedOnRetry,
        },
      };
    }
    changedOnRetry = changed;
  }
  throw new SnapshotChangedError(changedOnRetry);
}
