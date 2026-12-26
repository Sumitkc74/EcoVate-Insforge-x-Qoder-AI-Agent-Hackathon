#!/usr/bin/env node
/**
 * Historical duplicate awarded-photo audit — DRY RUN, always.
 *
 *   node scripts/duplicate-photo-audit.mjs [backup.json]
 *   node scripts/duplicate-photo-audit.mjs backup.json --out plan.json
 *   node scripts/duplicate-photo-audit.mjs backup.json --emit-sql
 *
 * Reads a decrypted /api/backup export (tables.user_actions)
 * and finds awarded (diy_completed) rows of the same user
 * whose verify_photo_hash duplicates an earlier awarded row:
 * exact SHA-256 (same bytes, whatever the stored dHash) or
 * dHash Hamming distance <= 5 (re-encoded copy). These are
 * the rows that block migration 0013's exact-SHA unique index
 * and that earned points twice for one photo.
 *
 * Resolution plan: keep the earliest awarded row of each
 * duplicate cluster, list the later rows (with their points)
 * for the owner to review. Nothing is deleted here and there
 * is no --apply: --emit-sql only PRINTS a transaction the
 * owner can read, adjust, and run by hand in the Supabase SQL
 * editor (deleting a diy_completed row removes its points,
 * since scores are summed from actions). Re-run migration
 * 0013 after resolving so the unique index can be created.
 *
 * Candidate pairs come from the same 6-band pigeonhole as the
 * live lookup (plus exact SHA), so this is not an all-pairs
 * scan of a large history. With no argument a built-in sample
 * exercises exact, near, and cross-user (not a duplicate)
 * cases. No network, no Supabase connection.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DUPLICATE_DHASH_MAX_DISTANCE = 5;
const BAND_RANGES = [[0, 3], [3, 6], [6, 9], [9, 12], [12, 14], [14, 16]];

export function parseStoredHashes(stored) {
  const result = { dhash: null, sha256: null };
  if (typeof stored !== 'string') return result;
  for (const part of stored.split(';')) {
    const [kind, value] = part.split(':');
    if (kind === 'dhash' && /^[0-9a-f]{16}$/.test(value || '')) result.dhash = value;
    if (kind === 'sha256' && /^[0-9a-f]{64}$/.test(value || '')) result.sha256 = value;
  }
  return result;
}

export function hammingDistance(a, b) {
  let distance = 0;
  for (let i = 0; i < 16; i += 1) {
    let xor = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (xor) { distance += xor & 1; xor >>= 1; }
  }
  return distance;
}

/**
 * Audit awarded rows. Pure: returns clusters (earliest row
 * kept, later duplicates listed), exact-SHA groups blocking
 * the 0013 index, and counts. Rows without a parseable hash
 * are counted as unhashable, never guessed at.
 */
export function auditDuplicatePhotos(actions) {
  const awarded = (Array.isArray(actions) ? actions : [])
    .filter((r) => r && r.action_type === 'diy_completed')
    .map((r) => ({ row: r, ...parseStoredHashes(r.verify_photo_hash) }))
    .sort((a, b) =>
      String(a.row.created_at || '').localeCompare(String(b.row.created_at || ''))
      || String(a.row.id).localeCompare(String(b.row.id)));
  const unhashable = awarded.filter((a) => !a.dhash && !a.sha256).length;

  // Union-find over candidate pairs only: same user + shared
  // band, or same user + same SHA-256.
  const parent = awarded.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const union = (a, b) => { parent[find(a)] = find(b); };
  const buckets = new Map();
  awarded.forEach((entry, i) => {
    const keys = [];
    if (entry.sha256) keys.push(`${entry.row.user_id}|sha|${entry.sha256}`);
    if (entry.dhash) {
      BAND_RANGES.forEach(([from, to], band) => {
        keys.push(`${entry.row.user_id}|band${band + 1}|${entry.dhash.slice(from, to)}`);
      });
    }
    for (const key of keys) {
      const bucket = buckets.get(key) || [];
      for (const j of bucket) {
        const other = awarded[j];
        const exact = entry.sha256 && other.sha256 && entry.sha256 === other.sha256;
        const near = entry.dhash && other.dhash
          && hammingDistance(entry.dhash, other.dhash) <= DUPLICATE_DHASH_MAX_DISTANCE;
        if (exact || near) union(i, j);
      }
      bucket.push(i);
      buckets.set(key, bucket);
    }
  });

  const byRoot = new Map();
  awarded.forEach((entry, i) => {
    const root = find(i);
    if (!byRoot.has(root)) byRoot.set(root, []);
    byRoot.get(root).push(entry);
  });
  const clusters = [...byRoot.values()]
    .filter((group) => group.length > 1)
    .map((group) => ({
      user_id: group[0].row.user_id,
      keep: { id: group[0].row.id, created_at: group[0].row.created_at ?? null },
      duplicates: group.slice(1).map((entry) => ({
        id: entry.row.id,
        created_at: entry.row.created_at ?? null,
        impact_score: entry.row.impact_score ?? null,
        exact_sha256: Boolean(entry.sha256 && entry.sha256 === group[0].sha256),
      })),
      points_to_remove: group.slice(1)
        .reduce((sum, entry) => sum + (Number(entry.row.impact_score) || 0), 0),
    }));

  // Exact-SHA groups are what block the 0013 unique index.
  const shaGroups = new Map();
  for (const entry of awarded) {
    if (!entry.sha256) continue;
    const key = `${entry.row.user_id}|${entry.sha256}`;
    shaGroups.set(key, (shaGroups.get(key) || 0) + 1);
  }
  const exactShaBlockingGroups = [...shaGroups.values()].filter((n) => n > 1).length;

  return {
    awardedRows: awarded.length,
    unhashable,
    clusters,
    duplicateRows: clusters.reduce((n, c) => n + c.duplicates.length, 0),
    pointsToRemove: clusters.reduce((n, c) => n + c.points_to_remove, 0),
    exactShaBlockingGroups,
  };
}

/** Review-first SQL for the owner to run by hand; never executed here. */
export function resolutionSql(plan) {
  const ids = plan.clusters.flatMap((c) => c.duplicates.map((d) => d.id));
  if (ids.length === 0) return '-- No duplicate awarded rows: nothing to resolve.\n';
  const quoted = ids.map((id) => `'${String(id).replace(/'/g, "''")}'`).join(', ');
  return [
    '-- Duplicate awarded-photo resolution (review before running).',
    '-- Keeps the earliest awarded row per cluster; deleting the',
    '-- later rows removes their points (scores sum from actions).',
    'BEGIN;',
    `DELETE FROM public.user_actions WHERE id IN (${quoted}) AND action_type = 'diy_completed';`,
    '-- Check the deleted count matches the audit plan, then:',
    'COMMIT;',
    '-- Then re-run supabase/migrations/0013_duplicate_photo_exact_sha.sql',
    '-- so the exact-SHA unique index can be created.',
    '',
  ].join('\n');
}

export const AUDIT_SAMPLE = {
  tables: {
    user_actions: [
      { id: 'a1', user_id: 'u1', action_type: 'diy_completed', impact_score: 12, created_at: '2026-01-01T00:00:00Z', verify_photo_hash: `dhash:0123456789abcdef;src:server;sha256:${'a'.repeat(64)}` },
      // Exact bytes again, legacy client dHash: same SHA, other string.
      { id: 'a2', user_id: 'u1', action_type: 'diy_completed', impact_score: 12, created_at: '2026-01-02T00:00:00Z', verify_photo_hash: `dhash:fedcba9876543210;sha256:${'a'.repeat(64)}` },
      // Re-encoded copy: dHash 2 bits away, different bytes.
      { id: 'a3', user_id: 'u1', action_type: 'diy_completed', impact_score: 10, created_at: '2026-01-03T00:00:00Z', verify_photo_hash: `dhash:0123456789abcdec;src:server;sha256:${'b'.repeat(64)}` },
      // Same photo, different user: not a duplicate.
      { id: 'a4', user_id: 'u2', action_type: 'diy_completed', impact_score: 12, created_at: '2026-01-04T00:00:00Z', verify_photo_hash: `dhash:0123456789abcdef;src:server;sha256:${'a'.repeat(64)}` },
      { id: 'a5', user_id: 'u1', action_type: 'diy_failed', impact_score: 0, created_at: '2026-01-05T00:00:00Z', verify_photo_hash: `dhash:0123456789abcdef;sha256:${'a'.repeat(64)}` },
    ],
  },
};

function main(argv) {
  const args = argv.slice(2);
  const emitSql = args.includes('--emit-sql');
  const outIndex = args.indexOf('--out');
  const out = outIndex >= 0 ? args[outIndex + 1] : null;
  const file = args.find((a) => !a.startsWith('--') && a !== out);
  const backup = file ? JSON.parse(readFileSync(file, 'utf8')) : AUDIT_SAMPLE;
  const plan = auditDuplicatePhotos(backup?.tables?.user_actions);
  console.log(`Awarded rows: ${plan.awardedRows} (unhashable: ${plan.unhashable})`);
  console.log(`Duplicate clusters: ${plan.clusters.length}; duplicate rows: ${plan.duplicateRows}; points on duplicate rows: ${plan.pointsToRemove}`);
  console.log(`Exact-SHA groups blocking migration 0013's index: ${plan.exactShaBlockingGroups}`);
  for (const cluster of plan.clusters) {
    console.log(`- user ${cluster.user_id}: keep ${cluster.keep.id}, duplicates ${cluster.duplicates.map((d) => d.id).join(', ')}`);
  }
  if (out) {
    writeFileSync(out, `${JSON.stringify(plan, null, 2)}\n`);
    console.log(`Plan written to ${out} (dry run; nothing deleted).`);
  }
  if (emitSql) console.log(`\n${resolutionSql(plan)}`);
  if (!out && !emitSql) console.log('Dry run only. Use --out plan.json and/or --emit-sql for the resolution plan.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv);
}
