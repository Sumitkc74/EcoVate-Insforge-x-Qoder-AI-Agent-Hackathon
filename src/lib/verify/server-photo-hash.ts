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
 *   So a raw WebP reaching the server fails closed in points
 *   mode (and so does JPEG/PNG the server cannot decode):
 *   refused before cap/AI spend, plain message asking for
 *   JPEG/PNG. The in-app flow now normalizes points-mode
 *   photos to JPEG in the browser before upload
 *   (normalizeVerifyPhotoFile in lib/vision/image-resize.ts),
 *   where WebP decoding is built in — genuine in-app WebP
 *   photos earn points through that path, and the server
 *   hashes the JPEG bytes it actually received. The refusal
 *   therefore mainly meets direct API clients sending raw
 *   WebP. Feedback-only mode (no points, no duplicate guard)
 *   still accepts WebP. Server-side raw-WebP points would
 *   still need a dependency decision (declared sharp, or a
 *   WASM WebP decoder); webpHeaderInfo below only parses the
 *   container header for diagnostics, never for awarding.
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
export function grayscaleGrid9x8(image: DecodedImage, orientation: number | null, cropFraction = 1): number[] {
  const { data, width, height } = image;
  const { outWidth, outHeight, source } = orientationTransform(orientation, width, height);
  const grid: number[] = [];
  const insetX = Math.floor((outWidth * (1 - cropFraction)) / 2);
  const insetY = Math.floor((outHeight * (1 - cropFraction)) / 2);
  const regionW = Math.max(9, outWidth - insetX * 2);
  const regionH = Math.max(8, outHeight - insetY * 2);
  for (let row = 0; row < 8; row++) {
    const y0 = insetY + Math.floor((row * regionH) / 8);
    const y1 = Math.max(y0 + 1, insetY + Math.floor(((row + 1) * regionH) / 8));
    for (let col = 0; col < 9; col++) {
      const x0 = insetX + Math.floor((col * regionW) / 9);
      const x1 = Math.max(x0 + 1, insetX + Math.floor(((col + 1) * regionW) / 9));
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

/** Centre-80%-crop dHash: a cropped resubmission's full-frame
 *  hash matches the original's crop hash. Null like serverDhash. */
export function serverCropDhash(bytes: Uint8Array): string | null {
  if (!bytes || bytes.length === 0) return null;
  const decoded = decodeImage(bytes);
  if (!decoded || decoded.width * decoded.height > MAX_PIXELS) return null;
  if (decoded.data.length < decoded.width * decoded.height * 4) return null;
  return dhashFromGrayscale(grayscaleGrid9x8(decoded, jpegExifOrientation(bytes), 0.8));
}

export interface ServerPhotoHashAssessment {
  dhash: string | null;
  cropDhash: string | null;
  imageType: ReturnType<typeof detectImageType>;
  nearDuplicateCheck: 'available' | 'unavailable';
  /** Why the check is unavailable, for logs/messages; null when available. */
  unavailableReason: 'webp_no_server_decoder' | 'undecodable' | 'unknown_type' | null;
  /** WebP container facts when the upload was WebP (diagnostics only). */
  webp: WebpHeaderInfo | null;
}

/** serverDhash plus the reason it is null, so callers can fail closed clearly. */
export function assessServerPhotoHash(bytes: Uint8Array): ServerPhotoHashAssessment {
  const imageType = bytes && bytes.length > 0 ? detectImageType(bytes) : null;
  const dhash = serverDhash(bytes);
  if (dhash) return { dhash, cropDhash: serverCropDhash(bytes), imageType, nearDuplicateCheck: 'available', unavailableReason: null, webp: null };
  return {
    dhash: null,
    cropDhash: null,
    imageType,
    webp: imageType === 'image/webp' ? webpHeaderInfo(bytes) : null,
    nearDuplicateCheck: 'unavailable',
    unavailableReason:
      imageType === 'image/webp'
        ? 'webp_no_server_decoder'
        : imageType === null
          ? 'unknown_type'
          : 'undecodable',
  };
}

export interface WebpHeaderInfo {
  /** 'VP8' lossy, 'VP8L' lossless, 'VP8X' extended container. */
  format: 'VP8' | 'VP8L' | 'VP8X';
  width: number | null;
  height: number | null;
  animated: boolean;
  hasAlpha: boolean;
}

/**
 * Parse a WebP container header (pure, no pixel decode):
 * format, canvas dimensions, animation/alpha flags. Used for
 * refusal diagnostics/logging only — a header proves nothing
 * about the pixels, so this never makes a WebP points-eligible.
 * Returns null for non-WebP or truncated headers.
 */
export function webpHeaderInfo(bytes: Uint8Array): WebpHeaderInfo | null {
  if (!bytes || bytes.length < 21 || detectImageType(bytes) !== 'image/webp') return null;
  const fourcc = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  const u24le = (at: number) => bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16);
  if (fourcc === 'VP8X') {
    // Flags byte at 20: animation 0x02, alpha 0x10; canvas
    // size-1 as 24-bit LE at 24 (width) and 27 (height).
    if (bytes.length < 30) return null;
    return {
      format: 'VP8X',
      width: u24le(24) + 1,
      height: u24le(27) + 1,
      animated: (bytes[20] & 0x02) !== 0,
      hasAlpha: (bytes[20] & 0x10) !== 0,
    };
  }
  if (fourcc === 'VP8L') {
    // 0x2f signature at 20, then 14-bit width-1 / height-1,
    // alpha flag, 3-bit version packed LSB-first from byte 21.
    if (bytes.length < 25 || bytes[20] !== 0x2f) return null;
    const bits = bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
    return {
      format: 'VP8L',
      width: (bits & 0x3fff) + 1,
      height: ((bits >> 14) & 0x3fff) + 1,
      animated: false,
      hasAlpha: ((bits >> 28) & 1) !== 0,
    };
  }
  if (fourcc === 'VP8 ') {
    // Lossy keyframe: 3-byte frame tag at 20, start code
    // 9d 01 2a at 23, 14-bit dimensions (scale bits masked)
    // at 26/28. Non-keyframes carry no dimensions here.
    if (bytes.length < 30) return null;
    const keyframe = (bytes[20] & 1) === 0
      && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a;
    return {
      format: 'VP8',
      width: keyframe ? (bytes[26] | (bytes[27] << 8)) & 0x3fff : null,
      height: keyframe ? (bytes[28] | (bytes[29] << 8)) & 0x3fff : null,
      animated: false,
      hasAlpha: false,
    };
  }
  return null;
}

/** Async assessment: declared sharp decodes WebP server-side. */
export async function assessServerPhotoHashAsync(bytes: Uint8Array): Promise<ServerPhotoHashAssessment> {
  const sync = assessServerPhotoHash(bytes);
  if (sync.dhash || sync.imageType !== 'image/webp') return sync;
  const info = webpHeaderInfo(bytes);
  if (!info || info.animated || !info.width || !info.height || info.width * info.height > MAX_PIXELS) return sync;
  try {
    const sharp = (await import('sharp')).default;
    const { data, info: out } = await sharp(Buffer.from(bytes), { limitInputPixels: MAX_PIXELS, animated: false })
      .rotate().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    if (out.channels !== 4 || data.length < out.width * out.height * 4) return sync;
    const img = { data: new Uint8Array(data), width: out.width, height: out.height };
    const dhash = dhashFromGrayscale(grayscaleGrid9x8(img, null));
    const cropDhash = dhashFromGrayscale(grayscaleGrid9x8(img, null, 0.8));
    return { dhash, cropDhash, imageType: 'image/webp', nearDuplicateCheck: 'available', unavailableReason: null, webp: info };
  } catch { return sync; }
}
