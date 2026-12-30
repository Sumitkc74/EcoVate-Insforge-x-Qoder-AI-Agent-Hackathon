/**
 * Login Page
 * 
 * Google OAuth sign-in with value proposition.
 */

'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { signInWithGoogle } from '@/lib/auth/auth';
import { saveAnonSession, readApiJson } from '@/lib/auth/client-auth';

export default function LoginPage() {
  const router = useRouter();
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [guestName, setGuestName] = useState('');
  const [isGuestLoading, setIsGuestLoading] = useState(false);
  // Age gate (Gemini API terms: the app must not be directed at or
  // likely accessed by under-18s): every sign-in path — Google and
  // guest — requires confirming 18 or older first.
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [guestResetAt, setGuestResetAt] = useState<string | null>(null);
  // Landing links here with ?mode=guest or ?mode=google so the two
  // buttons do not land on an identical screen: the chosen path is
  // named at the top and keyboard focus starts at the age check,
  // which both paths need first.
  // Read from the URL as an external store: server renders no
  // mode, hydration picks the link's mode without an effect.
  const mode = useSyncExternalStore<'guest' | 'google' | null>(
    () => () => {},
    () => {
      const value = new URLSearchParams(window.location.search).get('mode');
      return value === 'guest' || value === 'google' ? value : null;
    },
    () => null,
  );
  const ageRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (mode) ageRef.current?.focus();
  }, [mode]);

  const handleGoogleSignIn = async () => {
    setIsLoading(true);
    setError(null);

    try {
      const { error } = await signInWithGoogle();
      if (error) {
        setError(error.message);
      }
      // Successful OAuth will redirect to Google
    } catch {
      setError('Failed to initiate sign in');
    } finally {
      setIsLoading(false);
    }
  };

  // Continue without an account: the server issues a signed guest
  // token (2 scans and 2 verifications a day). The name is what
  // shows on the leaderboard.
  const handleGuestSignIn = async () => {
    setIsGuestLoading(true);
    setError(null);
    try {
      const response = await fetch('/api/anon-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: guestName }),
      });
      const result = await readApiJson(response);
      if (!response.ok || !result.token) {
        if (result.resetAt) {
          // One message beside the guest button, in local time;
          // the server error repeats the reset in GMT.
          setGuestResetAt(result.resetAt);
          return;
        }
        throw new Error(result.error || 'Could not start a guest session');
      }
      saveAnonSession({ userId: result.userId, token: result.token, name: result.name });
      router.push('/dashboard');
    } catch (err) {
      setError((err as Error).message || 'Could not start a guest session');
    } finally {
      setIsGuestLoading(false);
    }
  };

  return (
    <main className="min-h-screen bg-gradient-to-br from-green-50 via-emerald-50 to-teal-100 flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl shadow-2xl max-w-md md:max-w-lg w-full p-8 md:p-10">
        {/* Logo and Title */}
        <div className="text-center mb-8">
          <div className="w-20 h-20 bg-gradient-to-br from-green-700 to-emerald-700 rounded-2xl flex items-center justify-center mx-auto mb-4 shadow-lg">
            <svg className="w-10 h-10 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
          </div>
          <h1 className="text-3xl font-bold text-gray-900 mb-2">Ecovate</h1>
          <p className="text-gray-600">Turn waste into wonder</p>
        </div>

        {/* Value Proposition */}
        <div className="space-y-4 mb-8">
          <div className="flex items-start space-x-3">
            <div className="w-8 h-8 bg-green-100 rounded-lg flex items-center justify-center flex-shrink-0 mt-0.5">
              <svg className="w-4 h-4 text-green-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
              </svg>
            </div>
            <div>
              <h2 className="font-semibold text-gray-900">Scan Packaging</h2>
              <p className="text-sm text-gray-600">Snap a photo of any product packaging</p>
            </div>
          </div>

          <div className="flex items-start space-x-3">
            <div className="w-8 h-8 bg-blue-100 rounded-lg flex items-center justify-center flex-shrink-0 mt-0.5">
              <svg className="w-4 h-4 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
              </svg>
            </div>
            <div>
              <h2 className="font-semibold text-gray-900">Get AI Ideas</h2>
              <p className="text-sm text-gray-600">Receive personalized upcycling projects</p>
            </div>
          </div>

          <div className="flex items-start space-x-3">
            <div className="w-8 h-8 bg-amber-100 rounded-lg flex items-center justify-center flex-shrink-0 mt-0.5">
              <svg className="w-4 h-4 text-amber-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L21 12l-5.714 2.143L13 21l-2.286-6.857L5 12l5.714-2.143L13 3z" />
              </svg>
            </div>
            <div>
              <h2 className="font-semibold text-gray-900">Earn Points</h2>
              <p className="text-sm text-gray-600">Complete projects and track your impact</p>
            </div>
          </div>
        </div>

        {mode && (
          <p className="mb-4 text-sm text-gray-700" role="status">
            {mode === 'guest'
              ? 'Continuing as a guest: confirm your age, then use the green button below.'
              : 'Signing in with Google: confirm your age, then use the Google button below.'}
          </p>
        )}
        {/* Error Message */}
        {error && (
          <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg" role="alert">
            <p className="text-sm text-red-600">{error}</p>
          </div>
        )}

        {/* Age confirmation, required before either sign-in path */}
        <label className="flex items-start gap-2 mb-4 text-sm text-gray-700">
          <input
            ref={ageRef}
            type="checkbox"
            checked={ageConfirmed}
            onChange={(e) => setAgeConfirmed(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-green-700"
          />
          <span>I confirm I am 18 or older.</span>
        </label>
        <p className="text-xs text-gray-500 -mt-2 mb-4">
          We ask because the AI services Ecovate uses require their users to be adults.
        </p>

        {/* Google Sign In Button */}
        <button
          onClick={handleGoogleSignIn}
          disabled={isLoading || !ageConfirmed}
          className="w-full flex items-center justify-center space-x-3 bg-white border-2 border-gray-200 hover:border-gray-300 text-gray-700 font-medium py-3 px-4 rounded-xl transition-all duration-200 hover:shadow-md disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isLoading ? (
            <div className="w-5 h-5 border-2 border-gray-400 border-t-transparent rounded-full animate-spin" />
          ) : (
            <>
              <svg className="w-5 h-5" viewBox="0 0 24 24">
                <path
                  fill="#4285F4"
                  d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                />
                <path
                  fill="#34A853"
                  d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                />
                <path
                  fill="#EA4335"
                  d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                />
              </svg>
              <span>Continue with Google</span>
            </>
          )}
        </button>

        {/* Continue without an account */}
        <div className="flex items-center gap-3 my-6">
          <div className="h-px bg-gray-200 flex-1" />
          <span className="text-xs text-gray-500 font-medium">or</span>
          <div className="h-px bg-gray-200 flex-1" />
        </div>

        <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="guest-name">
          Name for the leaderboard <span className="font-normal text-gray-500">(optional)</span>
        </label>
        <input
          id="guest-name"
          type="text"
          value={guestName}
          onChange={(e) => setGuestName(e.target.value)}
          maxLength={40}
          placeholder="e.g. Alex"
          className="w-full border-2 border-gray-200 rounded-xl py-3 px-4 text-gray-900 placeholder-gray-400 focus:border-green-700 focus:outline-none focus:ring-2 focus:ring-green-700 mb-1"
        />
        <p className="text-xs text-gray-500 mb-3">This name is shown publicly on the leaderboard.</p>
        <button
          onClick={handleGuestSignIn}
          disabled={isGuestLoading || !ageConfirmed || guestResetAt !== null}
          className="w-full flex items-center justify-center space-x-3 bg-green-700 hover:bg-green-800 text-white font-medium py-3 px-4 rounded-xl transition-all duration-200 hover:shadow-md disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isGuestLoading ? (
            <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
          ) : (
            <span>Continue without signing in</span>
          )}
        </button>
        {guestResetAt && (
          <p className="mt-3 text-center text-xs text-red-600">
            Guest access resets {new Date(guestResetAt).toDateString() === new Date().toDateString() ? 'today' : 'tomorrow'} at{' '}
            {new Date(guestResetAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })}.
            Sign in with Google to continue now.
          </p>
        )}
        <p className="mt-3 text-center text-xs text-gray-500">
          Guests: 2 scans/day here. Google: 30/day + saved history.
        </p>

        <p className="mt-6 text-center text-xs text-gray-500">
          By signing in, you agree to our{' '}
          <a href="/terms" className="text-green-700 hover:text-green-700 underline">Terms of Service</a>{' '}
          and{' '}
          <a href="/privacy" className="text-green-700 hover:text-green-700 underline">Privacy Policy</a>
          {'. '}
          <a href="/cookie" className="text-green-700 hover:text-green-700 underline">Cookie Policy</a>
          {' · '}
          <a href="https://github.com/Sumitkc74/EcoVate-Insforge-x-Qoder-AI-Agent-Hackathon/blob/main/NOTICE" target="_blank" rel="noreferrer" className="text-green-700 hover:text-green-700 underline">Open Source Notices</a>
        </p>
      </div>
    </main>
  );
}
