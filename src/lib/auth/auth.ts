/**
 * Authentication Helpers
 * 
 * Utility functions for Google OAuth and session management.
 */

import { auth } from '../data/supabase';

const POST_SIGNIN_RETURN_KEY = 'ecovate-post-signin-return';

// Sign in with Google OAuth. An optional same-site return path
// (e.g. the results page for the scan the guest was viewing) is
// kept in this browser and consumed by /auth/callback, so the
// OAuth redirect target itself never changes.
export async function signInWithGoogle(returnPath?: string) {
  if (returnPath && returnPath.startsWith('/') && !returnPath.startsWith('//')) {
    try {
      window.localStorage.setItem(POST_SIGNIN_RETURN_KEY, returnPath);
    } catch {
      // Storage unavailable: sign-in still works, landing on the
      // dashboard as before.
    }
  }
  const { data, error } = await auth.signInWithOAuth({
    provider: 'google',
    redirectTo: `${window.location.origin}/auth/callback`,
  });

  return { data, error };
}

// The stored return path, consumed once. Only same-site paths
// are honored.
export function consumePostSignInReturn(): string | null {
  try {
    const value = window.localStorage.getItem(POST_SIGNIN_RETURN_KEY);
    window.localStorage.removeItem(POST_SIGNIN_RETURN_KEY);
    if (value && value.startsWith('/') && !value.startsWith('//')) return value;
  } catch {
    // Ignore: no return path.
  }
  return null;
}

// Sign out
export async function signOut() {
  const { error } = await auth.signOut();
  return { error };
}

// Get current user
export async function getUser() {
  const { data, error } = await auth.getCurrentUser();
  return { user: data.user, error };
}

// Create or update user profile in database
export async function ensureUserProfile(userId: string, email: string, name?: string, avatar?: string) {
  const { db } = await import('../data/supabase');
  
  // Check if user exists
  const { data: existingUser } = await db
    .from('users')
    .select('*')
    .eq('id', userId)
    .single();

  if (existingUser) {
    return { user: existingUser, error: null };
  }

  // Create new user profile
  const { data, error } = await db
    .from('users')
    .insert([
      {
        id: userId,
        email,
        name: name || email.split('@')[0],
        avatar: avatar || null,
        sustainability_score: 0,
      },
    ])
    .select()
    .single();

  return { user: data, error };
}
