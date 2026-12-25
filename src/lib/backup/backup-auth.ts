/**
 * Shared auth for the owner-only backup exports (GET /api/backup
 * and GET /api/backup/photos).
 *
 * EcoVate has no admin role, so owner-only routes share this
 * token check, but each scope can carry its own secret so one
 * leaked token does not unlock everything:
 *   backup    -> BACKUP_TOKEN    (exports, alert test)
 *   metrics   -> METRICS_TOKEN   (GET /api/metrics)
 *   benchmark -> BENCHMARK_TOKEN (POST /api/benchmark/material)
 * A scope whose own env var is unset falls back to BACKUP_TOKEN,
 * so existing deployments keep working with one secret; once
 * METRICS_TOKEN / BENCHMARK_TOKEN is set, BACKUP_TOKEN no longer
 * opens that scope. If no applicable env var is set, token auth
 * is off and every request is refused. The weekly unattended
 * downloads use the backup token; there is no browser UI.
 *
 * Edge-safe: uses only charCodeAt, no node:crypto, so the edge
 * backup route can import it too.
 */

export type OwnerTokenScope = 'backup' | 'metrics' | 'benchmark';

const SCOPE_ENV: Record<OwnerTokenScope, string> = {
  backup: 'BACKUP_TOKEN',
  metrics: 'METRICS_TOKEN',
  benchmark: 'BENCHMARK_TOKEN',
};

// The secret a scope checks against: its own env var when set,
// else BACKUP_TOKEN (the pre-separation single secret). Exported
// for tests/docs; never log or return the value itself.
export function ownerTokenEnvName(scope: OwnerTokenScope): string {
  return process.env[SCOPE_ENV[scope]] ? SCOPE_ENV[scope] : 'BACKUP_TOKEN';
}

// Constant-time compare so the timing does not reveal how many
// leading characters matched.
export function ownerTokenMatches(scope: OwnerTokenScope, provided: string | null): boolean {
  const expected = process.env[SCOPE_ENV[scope]] || process.env.BACKUP_TOKEN;
  if (!expected || !provided) return false;
  let diff = provided.length ^ expected.length;
  const len = Math.max(provided.length, expected.length);
  for (let i = 0; i < len; i++) {
    diff |= (provided.charCodeAt(i) || 0) ^ (expected.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export function backupTokenMatches(provided: string | null): boolean {
  return ownerTokenMatches('backup', provided);
}
