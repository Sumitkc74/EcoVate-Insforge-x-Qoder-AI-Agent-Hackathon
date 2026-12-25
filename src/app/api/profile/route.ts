/**
 * /api/profile
 *
 * Your own leaderboard profile: the display name and avatar shown on
 * the leaderboard and in the header, for Google and guest accounts
 * alike. Neither has to come from Google — both live in the users
 * row, which Google sign-in never overwrites (see
 * ensureUserProfile), so a name and photo picked here stick across
 * sign-ins.
 *
 * GET returns the effective profile: the users-row name/avatar when
 * present, otherwise the auth profile (Google) values, otherwise
 * 'Guest' / no avatar. hasCustomAvatar tells the menu whether the
 * avatar is one the user uploaded (a storage URL) as opposed to
 * their Google photo.
 *
 * PATCH renames the account and/or changes the avatar. It accepts
 * JSON ({ name, remove_avatar }) or multipart form-data (name,
 * avatar file, remove_avatar). A name is only changed when the field
 * is present; an avatar file (jpeg/png/webp, max 5 MB — enforced by
 * uploadImage) is stored under avatars/<userId>/ in the user-uploads
 * bucket, and the previous custom avatar file is deleted
 * best-effort. remove_avatar clears the stored avatar: Google users
 * fall back to their Google photo, guests to the initial circle.
 * Only the caller's own row is ever touched.
 *
 * leaderboard_opt_out (JSON boolean, or form field '1'/'0'):
 * hides the caller from GET /api/leaderboard. Persisted in
 * users.leaderboard_opt_out (docs/leaderboard.sql); until that
 * column exists the value cannot be stored, so responses carry
 * leaderboard_opt_out: null and a migration warning is logged —
 * the dashboard then honestly reports browser-only hiding
 * instead of claiming the server saved it. A stored value is
 * echoed back exactly, which is how the client tells the two
 * apart. A stored opt-out (and any name/avatar change)
 * invalidates the leaderboard cache on this instance at once;
 * another instance can still serve its cached board for up to
 * the 60s TTL (lib/leaderboard-cache.ts).
 */

import { NextRequest, NextResponse } from 'next/server';
import { serverDb, serverStorage } from '@/lib/data/supabase';
import { uploadImage, storageKeyFromUrl, imageUrlForDisplay } from '@/lib/data/storage';
import {
  assertServiceKey,
  requireUser,
  unauthorizedResponse,
  normalizeDisplayName,
  handleRouteError,
} from '@/lib/auth/server-auth';
import { warnMissingMigration } from '@/lib/migration-status';
import { invalidateLeaderboardCache } from '@/lib/leaderboard-cache';

// The caller's stored opt-out, or null when the column does
// not exist yet (migration not run) — never guess a value.
async function readLeaderboardOptOut(userId: string): Promise<boolean | null> {
  const { data, error } = await serverDb
    .from('users')
    .select('leaderboard_opt_out')
    .eq('id', userId)
    .single();
  if (error) {
    warnMissingMigration(
      'users.leaderboard_opt_out',
      `profile cannot read opt-out (${error.message}); run docs/leaderboard.sql`,
    );
    return null;
  }
  return (data as { leaderboard_opt_out?: boolean | null } | null)?.leaderboard_opt_out === true;
}

const BUCKET_NAME = 'user-uploads';

// A custom avatar is a photo the user uploaded (a storage URL under
// avatars/); a Google photo URL is not.
function isCustomAvatarUrl(url: string | null): boolean {
  const key = storageKeyFromUrl(url);
  return key !== null && key.startsWith('avatars/');
}

async function deleteOldAvatar(userId: string, oldUrl: string | null): Promise<void> {
  const key = storageKeyFromUrl(oldUrl);
  // Only ever delete this user's own avatar files.
  if (!key || !key.startsWith(`avatars/${userId}/`)) return;
  try {
    await serverStorage.from(BUCKET_NAME).remove([key]);
  } catch {
    // Best effort: the orphaned file is unreferenced either way.
  }
}

export async function GET(request: NextRequest) {
  try {
    assertServiceKey();
    const user = await requireUser(request);
    if (!user) return unauthorizedResponse();
    const { data: row } = await serverDb
      .from('users')
      .select('name, avatar')
      .eq('id', user.id)
      .single();
    const profile = (row as { name?: string | null; avatar?: string | null } | null) || {};
    return NextResponse.json({
      success: true,
      name: profile.name || user.name || 'Guest',
      // The avatar the client renders: a storage photo becomes the
      // proxy URL (public for avatars), a Google photo passes
      // through untouched.
      avatar: await imageUrlForDisplay(profile.avatar || user.avatar || null),
      hasCustomAvatar: isCustomAvatarUrl(profile.avatar || null),
      leaderboard_opt_out: await readLeaderboardOptOut(user.id),
      email: user.email,
      isAnonymous: user.isAnonymous,
    });
  } catch (error) {
    return handleRouteError(error, 'Profile API error:');
  }
}

export async function PATCH(request: NextRequest) {
  try {
    assertServiceKey();
    const user = await requireUser(request);
    if (!user) return unauthorizedResponse();

    // Name and avatar arrive as JSON or as multipart form-data.
    let nameInput: unknown;
    let namePresent = false;
    let avatarFile: File | null = null;
    let removeAvatar = false;
    let optOutInput: boolean | null = null;
    const contentType = request.headers.get('content-type') || '';
    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      namePresent = form.has('name');
      nameInput = form.get('name');
      const file = form.get('avatar');
      if (file instanceof File && file.size > 0) avatarFile = file;
      removeAvatar = form.get('remove_avatar') === '1';
      if (form.has('leaderboard_opt_out')) {
        optOutInput = form.get('leaderboard_opt_out') === '1' || form.get('leaderboard_opt_out') === 'true';
      }
    } else {
      const body = await request.json().catch(() => ({}));
      namePresent = Object.prototype.hasOwnProperty.call(body, 'name');
      nameInput = body?.name;
      removeAvatar = body?.remove_avatar === true;
      if (typeof body?.leaderboard_opt_out === 'boolean') {
        optOutInput = body.leaderboard_opt_out;
      }
    }

    const { data: row } = await serverDb
      .from('users')
      .select('name, avatar')
      .eq('id', user.id)
      .single();
    const current = (row as { name?: string | null; avatar?: string | null } | null) || {};

    const updates: { name?: string; avatar?: string | null } = {};
    if (namePresent) updates.name = normalizeDisplayName(nameInput);
    if (avatarFile) {
      const { url, error } = await uploadImage(avatarFile, `avatars/${user.id}`);
      if (error || !url) {
        return NextResponse.json(
          { error: error?.message || 'Could not upload the photo' },
          { status: 400 },
        );
      }
      updates.avatar = url;
    } else if (removeAvatar) {
      updates.avatar = null;
    }
    // Opt-out is written on its own: until the column exists
    // that update errors, and it must not take a name/avatar
    // change down with it. Stored value echoed; null = not
    // stored (migration pending), which the client reports as
    // browser-only.
    let leaderboardOptOut: boolean | null = null;
    if (optOutInput !== null) {
      const { error: optOutError } = await serverDb
        .from('users')
        .update({ leaderboard_opt_out: optOutInput })
        .eq('id', user.id);
      if (optOutError) {
        warnMissingMigration(
          'users.leaderboard_opt_out',
          `opt-out not stored (${optOutError.message}); run docs/leaderboard.sql`,
        );
      } else {
        leaderboardOptOut = optOutInput;
        // Stored: the public board must stop showing (or may
        // resume showing) this user now, not at cache TTL.
        invalidateLeaderboardCache('leaderboard opt-out changed');
      }
    } else {
      leaderboardOptOut = await readLeaderboardOptOut(user.id);
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json({
        success: true,
        name: current.name || user.name || 'Guest',
        avatar: current.avatar || user.avatar || null,
        hasCustomAvatar: isCustomAvatarUrl(current.avatar || null),
        leaderboard_opt_out: leaderboardOptOut,
      });
    }

    const { error } = await serverDb.from('users').update(updates).eq('id', user.id);
    if (error) throw error;
    // Name/avatar are what the public board shows: drop the
    // cached board so the old identity is not served on.
    invalidateLeaderboardCache('profile name/avatar changed');

    // The old custom avatar file is unreferenced now — remove it.
    if ('avatar' in updates) {
      await deleteOldAvatar(user.id, current.avatar || null);
    }

    const nextName = updates.name ?? current.name ?? user.name ?? 'Guest';
    const nextAvatar = 'avatar' in updates ? updates.avatar : current.avatar;
    return NextResponse.json({
      success: true,
      name: nextName,
      avatar: nextAvatar || user.avatar || null,
      hasCustomAvatar: isCustomAvatarUrl(nextAvatar || null),
      leaderboard_opt_out: leaderboardOptOut,
    });
  } catch (error) {
    return handleRouteError(error, 'Profile API error:');
  }
}
