/**
 * Duplicate-photo detection for verification.
 *
 * Two hashes travel together in one stored string
 * ("dhash:<16 hex>;sha256:<64 hex>"):
 *
 * - sha256 of the exact uploaded bytes, computed server-side.
 *   Catches the identical file resubmitted, whatever the client
 *   sends.
 * - a 64-bit difference hash (dHash) of the decoded image,
 *   computed in the browser with canvas (see the verify page)
 *   because the server has no declared image-decoding
 *   dependency: sharp is present only as a transitive optional
 *   dependency of Next.js, not in package.json, so importing it
 *   server-side would rely on an undeclared package. The
 *   client-computed hash is therefore advisory — it catches
 *   honest reuse and near-identical re-photographs of an
 *   already-awarded project, but a modified client can send a
 *   made-up hash. The challenge code remains the actual fraud
 *   defence; this only stops one awarded photo earning points
 *   again on another scan.
 *
 * Storage needs one column (the insert falls back gracefully
 * without it, and the duplicate check then simply finds no
 * hashes): ALTER TABLE public.user_actions ADD COLUMN IF NOT
 * EXISTS verify_photo_hash text;
 */

export interface PhotoHashes {
  dhash: string | null;
  sha256: string | null;
}

const DHASH_RE = /^[0-9a-f]{16}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

/** Hamming distance at or below this (of 64 bits) counts as the same photo. */
export const DUPLICATE_DHASH_MAX_DISTANCE = 5;

export function isValidDhash(value: unknown): value is string {
  return typeof value === 'string' && DHASH_RE.test(value);
}

/**
 * dHash from a 9-wide x 8-tall grayscale grid (row-major, values
 * 0–255): each bit says whether a pixel is brighter than its
 * right neighbour. Robust to resizing and mild re-encoding,
 * which is exactly how a reused photo would come back.
 */
export function dhashFromGrayscale(pixels: ArrayLike<number>): string {
  if (pixels.length !== 9 * 8) {
    throw new Error(`dHash needs 72 grayscale pixels, got ${pixels.length}`);
  }
  let hex = '';
  for (let row = 0; row < 8; row += 1) {
    let byte = 0;
    for (let col = 0; col < 8; col += 1) {
      const left = pixels[row * 9 + col];
      const right = pixels[row * 9 + col + 1];
      byte = (byte << 1) | (left > right ? 1 : 0);
    }
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

export function hammingDistance(a: string, b: string): number | null {
  if (!isValidDhash(a) || !isValidDhash(b)) return null;
  let distance = 0;
  for (let i = 0; i < 16; i += 1) {
    let xor = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (xor) {
      distance += xor & 1;
      xor >>= 1;
    }
  }
  return distance;
}

export function formatPhotoHashes(hashes: PhotoHashes): string | null {
  const parts: string[] = [];
  if (hashes.dhash && isValidDhash(hashes.dhash)) parts.push(`dhash:${hashes.dhash}`);
  if (hashes.sha256 && SHA256_RE.test(hashes.sha256)) parts.push(`sha256:${hashes.sha256}`);
  return parts.length > 0 ? parts.join(';') : null;
}

export function parsePhotoHashes(stored: unknown): PhotoHashes {
  const result: PhotoHashes = { dhash: null, sha256: null };
  if (typeof stored !== 'string') return result;
  for (const part of stored.split(';')) {
    const [kind, value] = part.split(':');
    if (kind === 'dhash' && isValidDhash(value)) result.dhash = value;
    if (kind === 'sha256' && SHA256_RE.test(value ?? '')) result.sha256 = value;
  }
  return result;
}

/**
 * Same photo as a previously awarded one: exact bytes, or a
 * dHash within the near-duplicate distance. Only compared
 * against diy_completed rows by the caller, so an honest retry
 * of the same project after a failed/inconclusive attempt —
 * same scene, fresh code — is never blocked.
 */
export function isDuplicatePhoto(candidate: PhotoHashes, previous: PhotoHashes): boolean {
  if (candidate.sha256 && previous.sha256 && candidate.sha256 === previous.sha256) return true;
  if (candidate.dhash && previous.dhash) {
    const distance = hammingDistance(candidate.dhash, previous.dhash);
    if (distance !== null && distance <= DUPLICATE_DHASH_MAX_DISTANCE) return true;
  }
  return false;
}
