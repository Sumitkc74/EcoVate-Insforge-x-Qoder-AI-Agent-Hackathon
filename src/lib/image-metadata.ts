/**
 * Image content validation, metadata stripping, and
 * sanitize-before-AI helpers (pure, unit-testable; no storage
 * or Supabase imports, so routes and tests can use them
 * without pulling in the server client).
 *
 * Extracted from src/lib/data/storage.ts, which re-exports
 * these names for its existing callers. Storage strips before
 * upload; the scan, verify, material-guess and diy-ideas
 * (stored-photo vision re-read) routes strip before any AI
 * provider sees the photo, so EXIF GPS/device data reaches
 * neither storage nor Gemini/Groq.
 */

// ---------------------------------------------------------------------
// Content validation + metadata stripping (pure, unit-testable).
//
// The declared MIME type is client-supplied, so it proves nothing:
// a renamed file (or a polyglot) would be stored and later served
// from /api/image with an image Content-Type. The magic bytes are
// checked against the declared type and a mismatch is rejected.
//
// Metadata is stripped before storage: EXIF can carry GPS
// coordinates, device serials and timestamps, and none of it is
// needed to display the photo. sharp is NOT a direct dependency
// (it only arrives transitively as Next's optional image
// optimizer), so importing it here would rely on an undeclared
// package; instead the container formats are rewritten in pure TS:
// JPEG APP1/APP13/COM segments dropped, PNG ancillary chunks
// dropped, WebP EXIF/XMP chunks dropped. Pixel data is copied
// byte-for-byte — no re-encode, no quality loss. The one piece
// of EXIF kept is the orientation tag, rewritten as a minimal
// orientation-only EXIF block (see below): a small photo that
// relied on it (the client downscaler returns photos already
// <=1024px unchanged, EXIF and all) still displays upright,
// while GPS/device/timestamp tags are dropped with the rest.
// ---------------------------------------------------------------------

export type DetectedImageType = 'image/jpeg' | 'image/png' | 'image/webp';

// Sniff the real type from the leading bytes, or null when the
// bytes are none of the accepted formats (including empty input).
export function detectImageType(bytes: Uint8Array): DetectedImageType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  const pngSig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length >= pngSig.length && pngSig.every((b, i) => bytes[i] === b)) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && // RIFF
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50 // WEBP
  ) {
    return 'image/webp';
  }
  return null;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

// Minimal orientation-only EXIF: a TIFF block whose IFD0 holds
// exactly one entry, Orientation (0x0112). Everything else the
// original EXIF carried (GPS, device serials, timestamps,
// thumbnails) is gone. Keeping just this tag means sanitized
// photos still display upright without a decode/re-encode.
export function minimalExifTiff(orientation: number): Uint8Array {
  const tiff = new Uint8Array(26);
  const view = new DataView(tiff.buffer);
  tiff[0] = 0x49; tiff[1] = 0x49; // "II" little-endian
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true); // IFD0 at offset 8
  view.setUint16(8, 1, true); // one entry
  view.setUint16(10, 0x0112, true); // Orientation
  view.setUint16(12, 3, true); // SHORT
  view.setUint32(14, 1, true); // count 1
  view.setUint16(18, orientation, true); // value
  view.setUint32(22, 0, true); // no next IFD
  return tiff;
}

function minimalExifApp1(orientation: number): Uint8Array {
  const tiff = minimalExifTiff(orientation);
  const payloadLength = 6 + tiff.length; // "Exif\0\0" + TIFF
  const segment = new Uint8Array(4 + payloadLength);
  segment[0] = 0xff; segment[1] = 0xe1;
  const segLength = payloadLength + 2; // includes its own 2 bytes
  segment[2] = (segLength >> 8) & 0xff; segment[3] = segLength & 0xff;
  segment.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 4);
  segment.set(tiff, 10);
  return segment;
}

// Orientation from a raw EXIF payload (TIFF, optionally prefixed
// with "Exif\0\0" as in JPEG APP1 / some WebP EXIF chunks).
export function exifOrientationFromPayload(payload: Uint8Array): number | null {
  const hasHeader = payload.length >= 6 &&
    payload[0] === 0x45 && payload[1] === 0x78 && payload[2] === 0x69 &&
    payload[3] === 0x66 && payload[4] === 0 && payload[5] === 0;
  return parseTiffOrientation(hasHeader ? payload.subarray(6) : payload);
}

// JPEG: walk the marker segments up to SOS (start of scan); the
// entropy-coded data after SOS is copied verbatim. APP1 carries
// EXIF and XMP, APP13 carries Photoshop IRB (which can embed
// EXIF/IPTC), COM is a free-text comment — all three are dropped,
// except that an EXIF APP1 with an orientation tag is replaced
// in place by a minimal orientation-only APP1 (first one wins).
// Everything else (quantization/Huffman tables, frame headers,
// JFIF APP0, restart markers) is kept as-is.
export function stripJpegMetadata(bytes: Uint8Array): Uint8Array {
  if (detectImageType(bytes) !== 'image/jpeg') throw new Error('Not a JPEG photo');
  const parts: Uint8Array[] = [bytes.subarray(0, 2)]; // SOI
  let orientationKept = false;
  let i = 2;
  while (i < bytes.length) {
    if (bytes[i] !== 0xff) throw new Error('Corrupt JPEG photo');
    // Skip 0xFF padding bytes before the marker code.
    let j = i + 1;
    while (j < bytes.length && bytes[j] === 0xff) j++;
    if (j >= bytes.length) throw new Error('Corrupt JPEG photo');
    const marker = bytes[j];
    if (marker === 0xda) {
      // SOS: header + entropy data, copied untouched — but only up
      // to EOI. In entropy data a 0xFF is always stuffed (FF00) or
      // a restart marker, so the first FFD9 really is the end;
      // anything after it is trailing junk (a polyglot payload)
      // and is dropped. No EOI (truncated file): keep the rest.
      if (j + 3 > bytes.length) throw new Error('Corrupt JPEG photo');
      const sosHeaderEnd = j + 1 + ((bytes[j + 1] << 8) | bytes[j + 2]);
      let end = bytes.length;
      for (let k = sosHeaderEnd; k + 1 < bytes.length; k++) {
        if (bytes[k] === 0xff && bytes[k + 1] === 0xd9) {
          end = k + 2;
          break;
        }
      }
      parts.push(bytes.subarray(i, end));
      return concatBytes(parts);
    }
    if (marker === 0xd9) {
      // EOI with no scan data — keep it and stop.
      parts.push(bytes.subarray(i, j + 1));
      return concatBytes(parts);
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      // Standalone markers carry no length field.
      parts.push(bytes.subarray(i, j + 1));
      i = j + 1;
      continue;
    }
    if (j + 3 > bytes.length) throw new Error('Corrupt JPEG photo');
    const segLength = (bytes[j + 1] << 8) | bytes[j + 2]; // includes its own 2 bytes
    if (segLength < 2 || j + 1 + segLength > bytes.length) {
      throw new Error('Corrupt JPEG photo');
    }
    const isMetadata = marker === 0xe1 || marker === 0xed || marker === 0xfe;
    if (!isMetadata) {
      parts.push(bytes.subarray(i, j + 1 + segLength));
    } else if (marker === 0xe1 && !orientationKept) {
      // EXIF APP1: keep only the orientation, as a fresh minimal
      // block — never copy any original EXIF bytes through. An
      // XMP APP1 has no EXIF header and yields no orientation.
      const orientation = exifOrientationFromPayload(bytes.subarray(j + 3, j + 1 + segLength));
      if (orientation !== null && orientation !== 1) {
        parts.push(minimalExifApp1(orientation));
        orientationKept = true;
      }
    }
    i = j + 1 + segLength;
  }
  throw new Error('Corrupt JPEG photo'); // no SOS/EOI found
}

// PNG: keep only the chunks needed to render — IHDR, PLTE, tRNS,
// IDAT, IEND. Everything else (tEXt/iTXt/zTXt, tIME, iCCP, gAMA,
// ...) is ancillary metadata and is dropped. An eXIf chunk is
// replaced by a minimal orientation-only eXIf (fresh CRC) when
// it carries a non-default orientation. Other kept chunks are
// copied byte-for-byte, so their CRCs stay valid.
const PNG_KEEP_CHUNKS = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND']);

// PNG chunk CRC-32 (type + data), needed for the rewritten eXIf.
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();
function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let k = 0; k < 4; k++) out[4 + k] = type.charCodeAt(k);
  out.set(data, 8);
  let crc = 0xffffffff;
  for (let k = 4; k < 8 + data.length; k++) {
    crc = CRC_TABLE[(crc ^ out[k]) & 0xff] ^ (crc >>> 8);
  }
  view.setUint32(8 + data.length, (crc ^ 0xffffffff) >>> 0);
  return out;
}
export function stripPngMetadata(bytes: Uint8Array): Uint8Array {
  if (detectImageType(bytes) !== 'image/png') throw new Error('Not a PNG photo');
  const parts: Uint8Array[] = [bytes.subarray(0, 8)];
  let i = 8;
  let sawIend = false;
  let orientationKept = false;
  while (i < bytes.length) {
    if (i + 8 > bytes.length) throw new Error('Corrupt PNG photo');
    const length =
      bytes[i] * 0x1000000 + (bytes[i + 1] << 16) + (bytes[i + 2] << 8) + bytes[i + 3];
    const type = String.fromCharCode(bytes[i + 4], bytes[i + 5], bytes[i + 6], bytes[i + 7]);
    const chunkEnd = i + 8 + length + 4; // length + type + data + CRC
    if (chunkEnd > bytes.length) throw new Error('Corrupt PNG photo');
    if (PNG_KEEP_CHUNKS.has(type)) {
      parts.push(bytes.subarray(i, chunkEnd));
    } else if (type === 'eXIf' && !orientationKept) {
      const orientation = exifOrientationFromPayload(bytes.subarray(i + 8, i + 8 + length));
      if (orientation !== null && orientation !== 1) {
        parts.push(pngChunk('eXIf', minimalExifTiff(orientation)));
        orientationKept = true;
      }
    }
    i = chunkEnd;
    if (type === 'IEND') {
      sawIend = true;
      break; // anything after IEND is trailing junk, not image data
    }
  }
  if (!sawIend) throw new Error('Corrupt PNG photo');
  return concatBytes(parts);
}

// WebP: RIFF container of FourCC chunks (padded to even sizes).
// Drop the XMP chunk and replace EXIF with a minimal
// orientation-only EXIF chunk (or drop it when there is no
// non-default orientation), clear the VP8X feature flags for
// whichever chunks are gone, and rewrite the RIFF size. ICCP is
// kept (colour profile, not personal metadata).
export function stripWebpMetadata(bytes: Uint8Array): Uint8Array {
  if (detectImageType(bytes) !== 'image/webp') throw new Error('Not a WebP photo');
  const parts: Uint8Array[] = [];
  let orientationKept = false;
  let i = 12;
  while (i < bytes.length) {
    if (i + 8 > bytes.length) throw new Error('Corrupt WebP photo');
    const type = String.fromCharCode(bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]);
    const length =
      bytes[i + 4] + (bytes[i + 5] << 8) + (bytes[i + 6] << 16) + bytes[i + 7] * 0x1000000;
    const chunkEnd = i + 8 + length + (length % 2);
    if (chunkEnd > bytes.length) throw new Error('Corrupt WebP photo');
    if (type === 'EXIF' && !orientationKept) {
      const orientation = exifOrientationFromPayload(bytes.subarray(i + 8, i + 8 + length));
      if (orientation !== null && orientation !== 1) {
        const tiff = minimalExifTiff(orientation);
        const chunk = new Uint8Array(8 + tiff.length + (tiff.length % 2));
        chunk.set([0x45, 0x58, 0x49, 0x46], 0); // "EXIF"
        new DataView(chunk.buffer).setUint32(4, tiff.length, true);
        chunk.set(tiff, 8);
        parts.push(chunk);
        orientationKept = true;
      }
    } else if (type !== 'EXIF' && type !== 'XMP ') {
      const chunk = bytes.slice(i, chunkEnd); // copy: VP8X flags may be edited
      parts.push(chunk);
    }
    i = chunkEnd;
  }
  // Clear VP8X feature bits for chunks that are no longer there:
  // XMP (0x04) always, EXIF (0x08) unless the minimal
  // orientation-only chunk was kept.
  for (const part of parts) {
    if (part.length >= 9 && String.fromCharCode(part[0], part[1], part[2], part[3]) === 'VP8X') {
      part[8] &= ~0x04;
      if (!orientationKept) part[8] &= ~0x08;
    }
  }
  const body = concatBytes(parts);
  const out = new Uint8Array(12 + body.length);
  out.set(bytes.subarray(0, 12)); // "RIFF" + size + "WEBP"
  const riffSize = 4 + body.length; // "WEBP" + chunks
  out[4] = riffSize & 0xff;
  out[5] = (riffSize >> 8) & 0xff;
  out[6] = (riffSize >> 16) & 0xff;
  out[7] = (riffSize >> 24) & 0xff;
  out.set(body, 12);
  return out;
}

// Strip metadata for a detected type. Throws on corrupt input so
// the upload is rejected rather than stored unstripped.
export function stripImageMetadata(bytes: Uint8Array, type: DetectedImageType): Uint8Array {
  if (type === 'image/jpeg') return stripJpegMetadata(bytes);
  if (type === 'image/png') return stripPngMetadata(bytes);
  return stripWebpMetadata(bytes);
}


// ---------------------------------------------------------------------
// Sanitize before AI / storage.
//
// Fail closed: unknown type or a corrupt container returns
// null, and the caller must not send/store the original bytes
// instead — unstripped EXIF (GPS, device serials, timestamps)
// is exactly what this exists to keep off third-party AI
// providers and out of storage. Pixel data is copied
// byte-for-byte; only metadata segments/chunks are dropped.
//
// Orientation: pixels are not rotated, but a non-default EXIF
// orientation tag is preserved as a minimal orientation-only
// block (JPEG APP1 / PNG eXIf / WebP EXIF), so viewers and
// providers that honour it still show the photo upright. A
// provider that ignores the tag can still read it rotated —
// baking orientation into pixels would need a decode/re-encode
// step — but location/device metadata never survives.
// ---------------------------------------------------------------------

export interface SanitizedImage {
  bytes: Uint8Array;
  type: DetectedImageType;
}

/** Stripped bytes + sniffed type, or null when the bytes are
 *  not a supported image or the container is corrupt. */
export function sanitizeImageBytes(bytes: Uint8Array): SanitizedImage | null {
  const type = detectImageType(bytes);
  if (!type) return null;
  try {
    return { bytes: stripImageMetadata(bytes, type), type };
  } catch {
    return null;
  }
}

/**
 * Sanitize a `data:<mime>;base64,...` URL for an AI call. The
 * declared mime is ignored in favour of the sniffed type (a
 * mislabelled photo is sent as what it actually is). Returns
 * null for anything unparseable/unsupported/corrupt — the
 * caller rejects or drops the image rather than sending the
 * original. Server-side only (Buffer).
 */
export function sanitizeImageDataUrl(dataUrl: string): string | null {
  const match = /^data:[^;,]*;base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl.trim());
  if (!match) return null;
  let bytes: Buffer;
  try {
    bytes = Buffer.from(match[1], 'base64');
  } catch {
    return null;
  }
  if (bytes.length === 0) return null;
  const sanitized = sanitizeImageBytes(bytes);
  if (!sanitized) return null;
  return `data:${sanitized.type};base64,${Buffer.from(sanitized.bytes).toString('base64')}`;
}

// EXIF orientation (1-8) from a JPEG's APP1 segment, or null
// when absent/unparseable. The server dHash uses it to match
// the browser canvas, which applies orientation when decoding;
// jpeg-js alone would hash the stored (possibly rotated)
// pixels. Read-only: nothing here preserves the tag.
export function jpegExifOrientation(bytes: Uint8Array): number | null {
  if (detectImageType(bytes) !== 'image/jpeg') return null;
  let i = 2;
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) return null;
    let j = i + 1;
    while (j < bytes.length && bytes[j] === 0xff) j++;
    if (j + 2 >= bytes.length) return null;
    const marker = bytes[j];
    if (marker === 0xda || marker === 0xd9) return null; // SOS/EOI: no more metadata
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      i = j + 1;
      continue;
    }
    const segLength = (bytes[j + 1] << 8) | bytes[j + 2];
    if (segLength < 2 || j + 1 + segLength > bytes.length) return null;
    const seg = bytes.subarray(j + 3, j + 1 + segLength); // payload after length
    if (marker === 0xe1 && seg.length >= 6 &&
        seg[0] === 0x45 && seg[1] === 0x78 && seg[2] === 0x69 && seg[3] === 0x66 &&
        seg[4] === 0 && seg[5] === 0) { // "Exif\0\0"
      return parseTiffOrientation(seg.subarray(6));
    }
    i = j + 1 + segLength;
  }
  return null;
}

function parseTiffOrientation(tiff: Uint8Array): number | null {
  if (tiff.length < 8) return null;
  const littleEndian = tiff[0] === 0x49 && tiff[1] === 0x49; // "II"
  const bigEndian = tiff[0] === 0x4d && tiff[1] === 0x4d; // "MM"
  if (!littleEndian && !bigEndian) return null;
  const u16 = (off: number) =>
    littleEndian ? tiff[off] | (tiff[off + 1] << 8) : (tiff[off] << 8) | tiff[off + 1];
  const u32 = (off: number) =>
    littleEndian
      ? (tiff[off] | (tiff[off + 1] << 8) | (tiff[off + 2] << 16) | (tiff[off + 3] << 24)) >>> 0
      : ((tiff[off] << 24) | (tiff[off + 1] << 16) | (tiff[off + 2] << 8) | tiff[off + 3]) >>> 0;
  if (u16(2) !== 42) return null;
  const ifdOffset = u32(4);
  if (ifdOffset + 2 > tiff.length) return null;
  const entries = u16(ifdOffset);
  for (let n = 0; n < entries; n++) {
    const entry = ifdOffset + 2 + n * 12;
    if (entry + 12 > tiff.length) return null;
    // Tag 0x0112 (Orientation), type SHORT (3), count 1: the
    // value sits in the first two bytes of the value field.
    if (u16(entry) === 0x0112 && u16(entry + 2) === 3 && u32(entry + 4) === 1) {
      const value = u16(entry + 8);
      return value >= 1 && value <= 8 ? value : null;
    }
  }
  return null;
}
