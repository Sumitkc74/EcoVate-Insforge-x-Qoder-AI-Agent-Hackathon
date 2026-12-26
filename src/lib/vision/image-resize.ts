/**
 * Downscale a photo before it is sent anywhere.
 *
 * Phone photos are often 3000–4000px on a side, several megabytes —
 * sent as base64 they approach Vercel's 4.5MB function limit and
 * make every vision call slower. A 1024px longest side is plenty
 * for label reading, shape detection and the AI vision calls, and
 * shrinks a typical photo to a few hundred kilobytes.
 *
 * Returns the original file unchanged when it is already small
 * enough or cannot be decoded (e.g. an unsupported format) — the
 * caller never has to handle a failure here.
 *
 * normalizeVerifyPhotoFile is the points-mode variant: the
 * server can only compute its duplicate-photo dHash from JPEG
 * or PNG bytes (no declared pure-JS WebP decoder — see
 * lib/verify/server-photo-hash.ts), so a small WebP that the
 * plain downscaler would pass through unchanged is re-encoded
 * to JPEG here, where the browser CAN decode it. The server
 * then hashes the exact bytes it received; no client hash is
 * trusted. If the browser cannot decode/re-encode either, the
 * original file goes up and the server fails closed with its
 * plain JPEG/PNG message — never a silent pass.
 */

export const MAX_PHOTO_DIMENSION = 1024;

/** Formats the server can decode itself for the duplicate check. */
export function serverDecodableType(type: string): boolean {
  return type === 'image/jpeg' || type === 'image/png';
}

/**
 * Pure decision behind normalizeVerifyPhotoFile: re-encode to
 * JPEG when the photo is oversize OR its format is not
 * server-decodable (WebP/HEIC/whatever the browser opened).
 * A small JPEG/PNG passes through byte-for-byte, so its
 * EXIF-orientation handling stays exactly as before.
 */
export function needsJpegNormalization(
  type: string,
  longestSide: number,
  maxDimension = MAX_PHOTO_DIMENSION,
): boolean {
  return longestSide > maxDimension || !serverDecodableType(type);
}

async function reencodeToJpeg(
  file: File,
  maxDimension: number,
  always: boolean,
): Promise<File> {
  try {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('Could not decode image'));
        image.src = url;
      });
      const { naturalWidth: w, naturalHeight: h } = img;
      const longest = Math.max(w, h);
      const needed = always
        ? needsJpegNormalization(file.type, longest, maxDimension)
        : longest > maxDimension;
      if (!needed || w <= 0 || h <= 0) return file;
      const scale = Math.min(1, maxDimension / longest);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return file;
      // JPEG has no alpha: paint white first so a transparent
      // WebP/PNG does not turn black where it was clear.
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', 0.85),
      );
      if (!blob) return file;
      return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', {
        type: 'image/jpeg',
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return file;
  }
}

/**
 * Points-mode verify photo: downscale AND normalize format to
 * JPEG when the server could not decode the original (WebP).
 * Feedback-only photos keep using downscaleImageFile — they
 * earn no points and need no duplicate check.
 */
export async function normalizeVerifyPhotoFile(
  file: File,
  maxDimension = MAX_PHOTO_DIMENSION,
): Promise<File> {
  return reencodeToJpeg(file, maxDimension, true);
}

export async function downscaleImageFile(file: File, maxDimension = MAX_PHOTO_DIMENSION): Promise<File> {
  return reencodeToJpeg(file, maxDimension, false);
}
