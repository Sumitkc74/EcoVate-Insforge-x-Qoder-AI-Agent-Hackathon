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
 *   computed server-side from the uploaded bytes (pure-JS
 *   jpeg-js/pngjs decoders; see server-photo-hash.ts). The
 *   browser-canvas hash the verify page still sends is NEVER
 *   trusted or stored: a modified client can send a made-up
 *   hash, so relying on it for formats the server cannot
 *   decode (WebP) would let a reused photo walk past the
 *   near-duplicate check by claiming any hash. Points-mode
 *   verification therefore fails closed when the server
 *   cannot compute a dHash itself (see resolvePhotoHashes):
 *   the submission is refused before any cap or AI spend with
 *   a plain request for a JPEG/PNG photo. Exact-bytes SHA-256
 *   alone is not enough to award points, because re-encoding
 *   the same photo changes the bytes. The challenge code
 *   remains the actual fraud defence; this only stops one
 *   awarded photo earning points again on another scan.
 *   Stored strings carry the dHash provenance ("src:server");
 *   legacy rows without it hold client hashes from before
 *   server decoding and are still compared against (the
 *   candidate side is always server-computed now, so an old
 *   honest hash can still catch reuse; an old forged one
 *   simply never matches, as before).
 *
 * Storage needs one column (the insert falls back gracefully
 * without it, and the duplicate check then simply finds no
 * hashes): ALTER TABLE public.user_actions ADD COLUMN IF NOT
 * EXISTS verify_photo_hash text;
 */

export type DhashSource = 'server' | 'client';

export interface PhotoHashes {
  dhash: string | null;
  /** Server dHash of the centre 80% crop; catches cropped reuse. */
  cropDhash?: string | null;
  sha256: string | null;
  /** Where dhash came from; null = legacy stored row, unknown. */
  dhashSource?: DhashSource | null;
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

/**
 * Indexed near-duplicate lookup bands. The duplicate check used
 * to page through every awarded row of the user (500 at a time)
 * and compare hashes in JS — fine for dozens of awards, linear
 * forever after. Splitting the 64-bit dHash into 6 bands makes
 * it an indexed lookup instead: two hashes within the
 * near-duplicate distance (<=5 differing bits) can touch at
 * most 5 of the 6 bands, so at least one band is identical
 * (pigeonhole). Querying rows that share any band (plus exact
 * SHA-256 matches) therefore returns every possible duplicate
 * and only a handful of false candidates, which
 * isDuplicatePhoto then decides exactly as before.
 *
 * Bands are hex-character slices (3/3/3/3/2/2 chars) so the
 * database can derive them from the stored string with plain
 * substr() in generated columns — see
 * supabase/migrations/0012_duplicate_photo_bands.sql, whose
 * band boundaries must match these.
 */
export const DHASH_BAND_RANGES: readonly (readonly [number, number])[] = [
  [0, 3], [3, 6], [6, 9], [9, 12], [12, 14], [14, 16],
];

export function dhashBands(dhash: string): string[] | null {
  if (!isValidDhash(dhash)) return null;
  return DHASH_BAND_RANGES.map(([from, to]) => dhash.slice(from, to));
}

/**
 * PostgREST or-filter for the indexed candidate lookup, or
 * null when the candidate has neither hash (points mode
 * refuses earlier, so this is only a guard). Values are
 * validated hex, so interpolating them is safe.
 */
export function duplicateLookupFilter(hashes: PhotoHashes): string | null {
  const parts: string[] = [];
  // isDuplicatePhoto cross-compares candidate full/crop against
  // prior full/crop, so each candidate hash must query BOTH
  // band-column families (0012 full bands, 0022 crop bands):
  // candidate-full vs prior-crop is how a cropped resubmission
  // matches, and candidate-crop vs prior-full the reverse.
  // Until 0022 runs, PostgREST errors on the unknown crop
  // columns and the verify route falls back to the full paged
  // scan, which still cross-compares exactly in JS.
  const bandHashes = [hashes.dhash, hashes.cropDhash].filter(isValidDhash);
  for (const hash of bandHashes) {
    dhashBands(hash)?.forEach((band, i) => {
      parts.push(`verify_photo_dhash_band${i + 1}.eq.${band}`);
      parts.push(`verify_photo_crop_dhash_band${i + 1}.eq.${band}`);
    });
  }
  if (hashes.sha256 && SHA256_RE.test(hashes.sha256)) {
    parts.push(`verify_photo_sha256.eq.${hashes.sha256}`);
  }
  return parts.length > 0 ? [...new Set(parts)].join(',') : null;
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
  // A client-supplied dHash is never stored: storing it would
  // poison future comparisons with an unverifiable value.
  if (hashes.dhash && isValidDhash(hashes.dhash) && hashes.dhashSource !== 'client') {
    parts.push(`dhash:${hashes.dhash}`);
    if (hashes.dhashSource === 'server') parts.push('src:server');
    if (hashes.cropDhash && isValidDhash(hashes.cropDhash)) parts.push(`crop:${hashes.cropDhash}`);
  }
  if (hashes.sha256 && SHA256_RE.test(hashes.sha256)) parts.push(`sha256:${hashes.sha256}`);
  return parts.length > 0 ? parts.join(';') : null;
}

export function parsePhotoHashes(stored: unknown): PhotoHashes {
  const result: PhotoHashes = { dhash: null, cropDhash: null, sha256: null, dhashSource: null };
  if (typeof stored !== 'string') return result;
  for (const part of stored.split(';')) {
    const [kind, value] = part.split(':');
    if (kind === 'dhash' && isValidDhash(value)) result.dhash = value;
    if (kind === 'crop' && isValidDhash(value)) result.cropDhash = value;
    if (kind === 'sha256' && SHA256_RE.test(value ?? '')) result.sha256 = value;
    if (kind === 'src' && (value === 'server' || value === 'client')) result.dhashSource = value;
  }
  return result;
}

export interface ResolvedPhotoHashes {
  hashes: PhotoHashes;
  /** 'available' only when the server computed the dHash itself. */
  nearDuplicateCheck: 'available' | 'unavailable';
  /** True when a client dHash was supplied and deliberately ignored. */
  clientDhashIgnored: boolean;
  /**
   * Points may be awarded only when both the exact-bytes hash
   * and a server-computed near-duplicate hash exist. WebP (no
   * server decoder) and undecodable JPEG/PNG are therefore
   * refused in points mode rather than waved through on a
   * client claim; feedback-only mode needs neither.
   */
  pointsEligible: boolean;
}

/**
 * The one place candidate hashes are assembled, so no caller
 * can accidentally fall back to the client hash again.
 */
export function resolvePhotoHashes(input: {
  serverDhash: string | null;
  serverCropDhash?: string | null;
  clientDhash?: unknown;
  sha256: string | null;
}): ResolvedPhotoHashes {
  const serverDhash = isValidDhash(input.serverDhash) ? input.serverDhash : null;
  const sha256 = input.sha256 && SHA256_RE.test(input.sha256) ? input.sha256 : null;
  return {
    hashes: { dhash: serverDhash, cropDhash: isValidDhash(input.serverCropDhash) ? input.serverCropDhash : null, sha256, dhashSource: serverDhash ? 'server' : null },
    nearDuplicateCheck: serverDhash ? 'available' : 'unavailable',
    clientDhashIgnored: isValidDhash(input.clientDhash),
    pointsEligible: Boolean(serverDhash && sha256),
  };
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
  // A client-sourced candidate dHash proves nothing (it can be
  // invented to miss every previous photo), so it is ignored
  // even if a caller passes one through.
  if (candidate.dhashSource === 'client') return false;
  const candidateHashes = [candidate.dhash, candidate.cropDhash].filter(isValidDhash);
  const previousHashes = [previous.dhash, previous.cropDhash].filter(isValidDhash);
  for (const a of candidateHashes) for (const b of previousHashes) {
    const distance = hammingDistance(a, b);
    if (distance !== null && distance <= DUPLICATE_DHASH_MAX_DISTANCE) return true;
  }
  return false;
}
