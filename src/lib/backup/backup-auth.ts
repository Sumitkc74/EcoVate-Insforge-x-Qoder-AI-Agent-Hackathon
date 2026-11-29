/**
 * Shared auth for the owner-only backup exports (GET /api/backup
 * and GET /api/backup/photos).
 *
 * EcoVate has no admin role, so both exports share one secret:
 * the X-Backup-Token header must equal the BACKUP_TOKEN env var.
 * If the env var is unset, token auth is off and every request
 * is refused. The weekly unattended downloads use this token;
 * there is no browser UI for either export.
 *
 * Edge-safe: uses only charCodeAt, no node:crypto, so the edge
 * backup route can import it too.
 */

// Constant-time compare so the timing does not reveal how many
// leading characters matched.
export function backupTokenMatches(provided: string | null): boolean {
  const expected = process.env.BACKUP_TOKEN;
  if (!expected || !provided) return false;
  let diff = provided.length ^ expected.length;
  const len = Math.max(provided.length, expected.length);
  for (let i = 0; i < len; i++) {
    diff |= (provided.charCodeAt(i) || 0) ^ (expected.charCodeAt(i) || 0);
  }
  return diff === 0;
}
