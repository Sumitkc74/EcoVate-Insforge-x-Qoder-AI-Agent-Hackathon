/**
 * Server-side perceptual dHash for verification photos.
 *
 * The dHash used to be computed only in the browser (canvas),
 * so a modified client could send a made-up hash and walk past
 * the duplicate-photo guard. Now the server decodes the
 * uploaded bytes itself with pure-JS decoders declared in
 * package.json — jpeg-js for JPEG, pngjs for PNG (sharp is
 * still only a transitive optional dependency of Next.js and
 * is not imported) — box-averages the pixels to the same 9x8
 * grayscale grid the client uses, and hashes that. The verify
 * route uses this hash or none — there is no client fallback
 * (see resolvePhotoHashes in photo-hash.ts):
 *
 * - WebP has no pure-JS decoder in the declared dependencies
 *   (jpeg-js/pngjs only; sharp is present in node_modules
 *   only as Next's transitive optional dependency and is not
 *   imported — relying on an undeclared package would break
 *   on any install that prunes it). Writing a decoder is not
 *   a feasible subset either: real-world WebP is mostly lossy
 *   VP8 (a full video codec: DCT, probability tables, loop
 *   filter) and lossless VP8L adds Huffman + LZ77 + colour/
 *   predictor transforms, plus extended/animated containers —
 *   a partial VP8L-only decoder would still refuse most
 *   genuine WebP photos while adding a large attack surface.
 *   So points-mode verification fails closed for WebP (and
 *   for JPEG/PNG the server cannot decode): refused before
 *   cap/AI spend, plain message asking for JPEG/PNG. The
 *   in-app flow downscales large photos to JPEG already;
 *   only a small (<=1024px) WebP passes through unchanged, so
 *   the refusal mainly meets direct API clients. Feedback-only
 *   mode (no points, no duplicate guard) still accepts WebP.
 *   Closing this properly needs a dependency decision
 *   (declared sharp, or a WASM WebP decoder).
 * - Corrupt/truncated images, and images over the pixel cap
 *   below, return null rather than throwing into the verify
 *   flow; the upload/storage validation rejects truly broken
 *   files on its own path.
 *
 * EXIF orientation is applied to the decoded pixels before
 * hashing, matching the browser canvas (createImageBitmap
 * honours orientation), so a rotated phone photo hashes the
 * same here as it did client-side. Note the stored hashes from
 * before this change are client hashes: for JPEG/PNG they were
 * computed on the same oriented pixels, so they remain
 * comparable within the near-duplicate distance, though the
 * client's bilinear downscale vs this box average can differ
 * by a bit or two on busy images.
 */

import { decode as decodeJpeg } from 'jpeg-js';
import { PNG } from 'pngjs';
import { detectImageType, jpegExifOrientation } from '../image-metadata';
import { dhashFromGrayscale } from './photo-hash';

// Decompression-bomb guard: a small PNG can expand to hundreds
// of megapixels. Legitimate verify photos are downscaled to
// <=1024px by the client; 25 MP is generous headroom.
const MAX_PIXELS = 25_000_000;

interface DecodedImage {
  /** RGBA, row-major, width*height*4 bytes. */
  data: Uint8Array;
  width: number;
  height: number;
}

function decodeImage(bytes: Uint8Array): DecodedImage | null {
  const type = detectImageType(bytes);
  try {
    if (type === 'image/jpeg') {
      const decoded = decodeJpeg(bytes, { useTArray: true, maxResolutionInMP: MAX_PIXELS / 1_000_000 });
      return { data: decoded.data, width: decoded.width, height: decoded.height };
    }
    if (type === 'image/png') {
      // IHDR width/height sit at bytes 16-24: enforce the
      // pixel cap before pngjs allocates the expanded bitmap.
      if (bytes.length < 24) return null;
      const ihdrWidth = (bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19];
      const ihdrHeight = (bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23];
      if (ihdrWidth <= 0 || ihdrHeight <= 0 || ihdrWidth * ihdrHeight > MAX_PIXELS) return null;
      const decoded = PNG.sync.read(Buffer.from(bytes));
      return { data: decoded.data, width: decoded.width, height: decoded.height };
    }
  } catch {
    return null;
  }
  return null; // WebP / unknown: no server decoder (see header)
}

/**
 * Map oriented output coordinates back to stored-pixel
 * coordinates for EXIF orientations 1-8. Returns the oriented
 * dimensions plus a lookup; orientation 1 (or absent) is the
 * identity.
 */
function orientationTransform(
  orientation: number | null,
  width: number,
  height: number,
): { outWidth: number; outHeight: number; source: (x: number, y: number) => [number, number] } {
  switch (orientation) {
    case 2: // mirrored horizontally
      return { outWidth: width, outHeight: height, source: (x, y) => [width - 1 - x, y] };
    case 3: // rotated 180
      return { outWidth: width, outHeight: height, source: (x, y) => [width - 1 - x, height - 1 - y] };
    case 4: // mirrored vertically
      return { outWidth: width, outHeight: height, source: (x, y) => [x, height - 1 - y] };
    case 5: // transposed (mirror + rotate 270 CW)
      return { outWidth: height, outHeight: width, source: (x, y) => [y, x] };
    case 6: // rotate 90 CW to display
      return { outWidth: height, outHeight: width, source: (x, y) => [y, height - 1 - x] };
    case 7: // transverse (mirror + rotate 90 CW)
      return { outWidth: height, outHeight: width, source: (x, y) => [width - 1 - y, height - 1 - x] };
    case 8: // rotate 270 CW to display
      return { outWidth: height, outHeight: width, source: (x, y) => [width - 1 - y, x] };
    default:
      return { outWidth: width, outHeight: height, source: (x, y) => [x, y] };
  }
}

/**
 * 9x8 grayscale grid by box-averaging the (oriented) source
 * pixels each cell covers. Luminance weights match the verify
 * page's canvas computation (0.299/0.587/0.114); alpha is
 * ignored, as canvas getImageData reports the drawn RGB.
 */
export function grayscaleGrid9x8(image: DecodedImage, orientation: number | null): number[] {
  const { data, width, height } = image;
  const { outWidth, outHeight, source } = orientationTransform(orientation, width, height);
  const grid: number[] = [];
  for (let row = 0; row < 8; row++) {
    const y0 = Math.floor((row * outHeight) / 8);
    const y1 = Math.max(y0 + 1, Math.floor(((row + 1) * outHeight) / 8));
    for (let col = 0; col < 9; col++) {
      const x0 = Math.floor((col * outWidth) / 9);
      const x1 = Math.max(x0 + 1, Math.floor(((col + 1) * outWidth) / 9));
      let sum = 0;
      let count = 0;
      for (let y = y0; y < Math.min(y1, outHeight); y++) {
        for (let x = x0; x < Math.min(x1, outWidth); x++) {
          const [sx, sy] = source(x, y);
          const offset = (sy * width + sx) * 4;
          sum += 0.299 * data[offset] + 0.587 * data[offset + 1] + 0.114 * data[offset + 2];
          count += 1;
        }
      }
      grid.push(count > 0 ? sum / count : 0);
    }
  }
  return grid;
}

/**
 * dHash (16 hex chars) computed server-side from the uploaded
 * bytes, or null when the server cannot decode them (WebP,
 * corrupt, over the pixel cap). Null means the near-duplicate
 * check is unavailable and points mode must refuse — never
 * substitute the client-supplied hash.
 */
export function serverDhash(bytes: Uint8Array): string | null {
  if (!bytes || bytes.length === 0) return null;
  const decoded = decodeImage(bytes);
  if (!decoded) return null;
  const { width, height } = decoded;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  if (width * height > MAX_PIXELS) return null;
  if (decoded.data.length < width * height * 4) return null;
  const orientation = jpegExifOrientation(bytes);
  return dhashFromGrayscale(grayscaleGrid9x8(decoded, orientation));
}

export interface ServerPhotoHashAssessment {
  dhash: string | null;
  imageType: ReturnType<typeof detectImageType>;
  nearDuplicateCheck: 'available' | 'unavailable';
  /** Why the check is unavailable, for logs/messages; null when available. */
  unavailableReason: 'webp_no_server_decoder' | 'undecodable' | 'unknown_type' | null;
}

/** serverDhash plus the reason it is null, so callers can fail closed clearly. */
export function assessServerPhotoHash(bytes: Uint8Array): ServerPhotoHashAssessment {
  const imageType = bytes && bytes.length > 0 ? detectImageType(bytes) : null;
  const dhash = serverDhash(bytes);
  if (dhash) return { dhash, imageType, nearDuplicateCheck: 'available', unavailableReason: null };
  return {
    dhash: null,
    imageType,
    nearDuplicateCheck: 'unavailable',
    unavailableReason:
      imageType === 'image/webp'
        ? 'webp_no_server_decoder'
        : imageType === null
          ? 'unknown_type'
          : 'undecodable',
  };
}
