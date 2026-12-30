/**
 * Storage Helpers
 *
 * Functions for uploading and retrieving images from Supabase Storage.
 * Uploads happen from API routes only, so they use the service-role
 * client (bypasses storage policies).
 *
 * Photos are PRIVATE: the user-uploads bucket is private, and nothing
 * in the app hands out a permanent public URL any more. Images are
 * served through /api/image instead:
 * - avatars/<userId>/... are profile photos on the public leaderboard,
 *   so the proxy serves them to anyone, unsigned;
 * - scans/<userId>/... and verifications/<userId>/... are the owner's
 *   household photos, so the proxy serves them only on a short-lived
 *   signed URL (15 minutes) minted by the server when it returns the
 *   row that references the photo — and only to the session that owns
 *   the photo (the Supabase session cookies for Google users, the
 *   guest-token cookie for guests). A signed URL works in a plain
 *   <img> tag, which cannot send an Authorization header, but the
 *   signature alone is a bearer token, so it is never the whole
 *   access check: a signed link opened without the owner's session
 *   answers 404.
 * The signature is an HMAC over `image:<key>:<exp>` with the
 * dedicated signing secret (lib/signing-secret.ts) — the same
 * pattern guest tokens use in server-auth.ts.
 *
 * NOTE (migration): the Nov 10 Supabase plan called for a PUBLIC
 * bucket, but the live app went private on Nov 22-23 (bucket flipped
 * to private, signed-URL proxy, privacy copy updated). This port
 * keeps the live private design, not the plan's public one — the
 * bucket must be created PRIVATE in Supabase, and the /api/image
 * proxy is the only way photos are served. Supabase's own signed
 * URLs are not used; the app's HMAC proxy works the same on either
 * backend and keeps one code path.
 */

import { serverStorage } from './supabase';
import { findExistingNames } from '../pagination';
import { signingSecret } from '../signing-secret';
import { detectImageType, stripImageMetadata } from '../image-metadata';

const BUCKET_NAME = 'user-uploads';
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || '';

export const IMAGE_PROXY_PATH = '/api/image';
// Signed scan/verification URLs live 15 minutes: long enough for a
// page view, short enough that a leaked link is useless soon after.
export const IMAGE_URL_TTL_SECONDS = 15 * 60;

// Only real photo types are accepted, and the extension comes from
// the validated MIME type — never from the client-supplied file name.
// Names are random UUIDs: the old `scans/<userId>/<timestamp>.jpg`
// pattern was predictable, and user ids are public via the
// leaderboard, so anyone could guess another user's photo URLs.
const ALLOWED_IMAGE_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

// Content validation + metadata stripping live in
// src/lib/image-metadata.ts (pure; shared with the scan/verify
// routes' sanitize-before-AI step). Re-exported here so
// existing storage callers keep their import path.
export {
  detectImageType,
  stripJpegMetadata,
  stripPngMetadata,
  stripWebpMetadata,
  stripImageMetadata,
  type DetectedImageType,
} from '../image-metadata';

// Extract the storage key from any form a stored image URL takes:
// the Supabase permanent public URL
// (.../storage/v1/object/public/user-uploads/<key>), the old
// Insforge permanent public URL
// (.../api/storage/buckets/user-uploads/objects/<key>, still on
// rows exported from Insforge), the new proxy URL
// (/api/image?key=<key>), or a bare key. External URLs (Google
// profile photos) and anything else return null.
export function storageKeyFromUrl(url: string | null): string | null {
  if (!url) return null;
  if (url.startsWith(`${IMAGE_PROXY_PATH}?key=`)) {
    try {
      const key = new URL(url, 'https://x').searchParams.get('key');
      return key || null;
    } catch {
      return null;
    }
  }
  const markers = [
    `/storage/v1/object/public/${BUCKET_NAME}/`,
    `/api/storage/buckets/${BUCKET_NAME}/objects/`,
  ];
  for (const marker of markers) {
    const i = url.indexOf(marker);
    if (i >= 0) {
      try {
        return decodeURIComponent(url.slice(i + marker.length));
      } catch {
        return null;
      }
    }
  }
  return null;
}

// LIKE patterns matching a storage key inside a stored image_url,
// in every form rows carry it: bare (`scans/<id>/<file>` inside a
// public-object URL) and percent-encoded (`scans%2F<id>%2F<file>`
// inside a proxy URL, which is how uploadImage stores it). The
// /api/image ownership fallback searched only the bare form, so a
// migrated guest's thumbnails 404ed after Google sign-in. LIKE
// wildcards in the key are escaped so a key can never widen the
// match.
export function storedImageUrlPatterns(key: string): string[] {
  const escapeLike = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);
  return [...new Set([key, encodeURIComponent(key)])].map(
    (form) => `%${escapeLike(form)}%`,
  );
}

// Sign one storage key for short-lived private access. Only the
// server can mint these (the service key never leaves it).
export async function signImageKey(key: string, ttlSeconds: number = IMAGE_URL_TTL_SECONDS): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const sig = await signImageKeyAt(key, exp);
  return `${IMAGE_PROXY_PATH}?key=${encodeURIComponent(key)}&exp=${exp}&sig=${sig}`;
}

async function signImageKeyAt(key: string, exp: number): Promise<string> {
  const hmacKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(signingSecret()),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign(
    'HMAC',
    hmacKey,
    new TextEncoder().encode(`image:${key}:${exp}`),
  );
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// Check a signature from /api/image. Constant-time comparison: the
// failure mode must not leak whether the key exists.
export async function verifyImageSignature(key: string, exp: number, sig: string): Promise<boolean> {
  if (!Number.isFinite(exp) || exp * 1000 <= Date.now()) return false;
  if (!/^[0-9a-f]{64}$/.test(sig)) return false;
  const expected = await signImageKeyAt(key, exp);
  if (expected.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
  return diff === 0;
}

// Which of these scan/verification keys actually exist in the
// bucket? Rows migrated from Insforge can point at photos that
// never made it into Supabase Storage; signing those hands the
// browser a URL that 404s (console noise, broken thumbnails).
// Keys are grouped by folder (scans/<userId>, verifications/<userId>)
// and each folder listing is paged until the wanted keys are found
// or the folder is exhausted — a photo beyond the first 1000
// entries must not read as missing. Callers batch a whole page of
// rows through imageUrlsForDisplay, never a global cache.
// Fail OPEN: if a listing errors, that folder's keys count as
// existing, so a transient storage error never hides real photos.
async function existingPhotoKeys(keys: string[]): Promise<Set<string>> {
  const existing = new Set<string>();
  const byFolder = new Map<string, string[]>();
  for (const key of keys) {
    const slash = key.lastIndexOf('/');
    if (slash <= 0) continue;
    const folder = key.slice(0, slash);
    const list = byFolder.get(folder) || [];
    list.push(key);
    byFolder.set(folder, list);
  }
  await Promise.all(
    [...byFolder.entries()].map(async ([folder, folderKeys]) => {
      try {
        const wanted = new Set(folderKeys.map((key) => key.slice(folder.length + 1)));
        const names = await findExistingNames(wanted, (limit, offset) =>
          serverStorage.from(BUCKET_NAME).list(folder, { limit, offset }),
        );
        for (const key of folderKeys) {
          if (names.has(key.slice(folder.length + 1))) existing.add(key);
        }
      } catch {
        // Fail open (see above): sign as before.
        for (const key of folderKeys) existing.add(key);
      }
    }),
  );
  return existing;
}

// The URLs the client renders for stored image values:
// - a storage URL (old public format or new proxy format) for a
//   scan/verification photo becomes a signed proxy URL — unless
//   the object is missing from the bucket (migrated rows), in
//   which case null, so the page shows its placeholder instead
//   of requesting a 404;
// - a storage URL for an avatar becomes the unsigned proxy URL
//   (avatars are public by design, on the leaderboard) — avatars
//   are not existence-checked, keeping leaderboard reads cheap;
// - an external URL (a Google profile photo) passes through;
// - anything unrecognised passes through rather than breaking the
//   render — the proxy itself still enforces access.
export async function imageUrlsForDisplay(
  values: readonly (string | null)[],
): Promise<(string | null)[]> {
  const keys = values.map((value) => (value ? storageKeyFromUrl(value) : null));
  const photoKeys = [
    ...new Set(
      keys.filter(
        (key): key is string =>
          !!key && (key.startsWith('scans/') || key.startsWith('verifications/')),
      ),
    ),
  ];
  const existing = photoKeys.length > 0 ? await existingPhotoKeys(photoKeys) : new Set<string>();
  return Promise.all(
    values.map(async (value, i) => {
      if (!value) return null;
      const key = keys[i];
      if (!key) return value;
      if (key.startsWith('avatars/')) {
        return value.startsWith(`${IMAGE_PROXY_PATH}?key=`)
          ? value
          : `${IMAGE_PROXY_PATH}?key=${encodeURIComponent(key)}`;
      }
      if (
        (key.startsWith('scans/') || key.startsWith('verifications/')) &&
        !existing.has(key)
      ) {
        return null;
      }
      return signImageKey(key);
    }),
  );
}

export async function imageUrlForDisplay(value: string | null): Promise<string | null> {
  return (await imageUrlsForDisplay([value]))[0];
}

// Upload image to storage bucket
export async function uploadImage(file: File, path: string): Promise<{ url: string | null; key: string | null; error: Error | null }> {
  try {
    const fileExt = ALLOWED_IMAGE_TYPES[file.type];
    if (!fileExt) {
      return { url: null, key: null, error: new Error('Only JPEG, PNG and WebP photos are accepted') };
    }
    if (file.size > MAX_IMAGE_BYTES) {
      return { url: null, key: null, error: new Error('Photo is too large (max 5 MB)') };
    }
    // The declared type is client-supplied: verify the magic bytes
    // actually match it, then strip EXIF/metadata before storage.
    // A mismatch or a corrupt container rejects the upload.
    const bytes = new Uint8Array(await file.arrayBuffer());
    const detected = detectImageType(bytes);
    if (detected !== file.type) {
      return { url: null, key: null, error: new Error('Photo content does not match its file type') };
    }
    let stripped: Uint8Array;
    try {
      stripped = stripImageMetadata(bytes, detected);
    } catch {
      return { url: null, key: null, error: new Error('Photo could not be read') };
    }
    const fileName = `${path}/${crypto.randomUUID()}.${fileExt}`;

    const { data, error } = await serverStorage
      .from(BUCKET_NAME)
      .upload(fileName, stripped, { contentType: file.type });

    if (error) throw error;
    if (!data) throw new Error('Upload failed - no data returned');

    // The stored URL is the proxy URL, never a permanent public
    // one. It is unsigned here: callers that return it to the
    // client for a scan/verification photo must run it through
    // imageUrlForDisplay first, which signs it. (Avatar uploads
    // are public, so the unsigned proxy URL is the display URL.)
    const url = `${IMAGE_PROXY_PATH}?key=${encodeURIComponent(data.path)}`;

    return { url, key: data.path, error: null };
  } catch (error) {
    console.error('Upload error:', error);
    return { url: null, key: null, error: error as Error };
  }
}

// Get a public URL for an image key. Only meaningful while the
// bucket is public; the live bucket is private, so nothing in the
// app calls this for display — imageUrlForDisplay is the display
// path. Kept for the data-export tooling and for any caller that
// genuinely needs the storage URL form.
export function getPublicUrl(key: string): string {
  return `${SUPABASE_URL}/storage/v1/object/public/${BUCKET_NAME}/${encodeURIComponent(key)}`;
}
