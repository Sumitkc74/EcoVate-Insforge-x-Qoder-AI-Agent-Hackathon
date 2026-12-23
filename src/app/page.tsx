/**
 * Home Page
 *
 * Public landing page for signed-out visitors. Signed-in users
 * (Google or guest) are redirected to the dashboard, as before.
 * The sample demo below is static example content — it makes no
 * AI calls and uploads nothing.
 */

'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { auth } from '@/lib/data/supabase';
import { readAnonSession } from '@/lib/auth/client-auth';

export default function HomePage() {
  const router = useRouter();
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (readAnonSession()) {
          router.push('/dashboard');
          return;
        }
        const { data: userData, error } = await auth.getCurrentUser();
        if (!error && userData?.user) {
          router.push('/dashboard');
          return;
        }
      } catch {
        // Not signed in — show the landing page.
      }
      if (!cancelled) setChecking(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  if (checking) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-gradient-to-br from-green-50 via-emerald-50 to-teal-100">
        <div className="animate-spin w-8 h-8 border-4 border-green-500 border-t-transparent rounded-full"></div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-gradient-to-br from-green-50 via-emerald-50 to-teal-100 p-4 py-10 md:py-16">
      <div className="max-w-5xl mx-auto">
        {/* Hero */}
        <div className="grid md:grid-cols-2 gap-8 items-center">
          <div>
            <div className="flex items-center space-x-3 mb-6">
              <div className="w-14 h-14 bg-gradient-to-br from-green-700 to-emerald-700 rounded-2xl flex items-center justify-center shadow-lg">
                <svg className="w-7 h-7 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
              </div>
              <p className="text-2xl font-bold text-gray-900">Ecovate</p>
            </div>
            <h1 className="text-4xl md:text-5xl font-bold text-gray-900 mb-4">Turn waste into wonder</h1>
            <p className="text-lg text-gray-600 mb-8">
              Snap a photo of any product packaging. Ecovate identifies the materials, scores how
              recyclable it is, and suggests DIY projects to reuse it — then rewards you with
              points when you verify the finished project.
            </p>
            <div className="flex flex-col sm:flex-row gap-3 mb-4">
              <a
                href="/login"
                className="flex items-center justify-center space-x-3 bg-green-700 hover:bg-green-800 text-white font-medium py-3 px-6 rounded-xl transition-all duration-200 hover:shadow-md"
              >
                <span>Try it as a guest — no account needed</span>
              </a>
              <a
                href="/login"
                className="flex items-center justify-center space-x-3 bg-white border-2 border-gray-200 hover:border-gray-300 text-gray-700 font-medium py-3 px-6 rounded-xl transition-all duration-200 hover:shadow-md"
              >
                <span>Sign in with Google</span>
              </a>
            </div>
            <p className="text-sm text-gray-600 mb-2">
              Guests get 2 scans a day. Signing in with Google gives 30 a day and saved history.
            </p>
            <p className="text-sm text-gray-600">
              We ask you to confirm you are 18 or older before you start, because the AI services
              Ecovate uses require their users to be adults.
            </p>
          </div>

          {/* Static sample demo — example content only, no AI calls */}
          <section aria-labelledby="sample-heading" className="bg-white rounded-3xl shadow-2xl p-8">
            <div className="flex items-center justify-between mb-6">
              <h2 id="sample-heading" className="font-semibold text-gray-900">Example scan</h2>
              <span className="text-xs font-medium text-green-700 bg-green-100 rounded-lg px-2 py-1">
                Sample — no AI was run
              </span>
            </div>
            <div className="flex items-start space-x-4 mb-6">
              <div className="w-16 h-24 bg-green-50 rounded-2xl flex items-center justify-center flex-shrink-0" aria-hidden="true">
                <svg className="w-8 h-16 text-green-700" fill="none" stroke="currentColor" viewBox="0 0 24 48">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 2h4v4l2 3v33a4 4 0 01-4 4 4 4 0 01-4-4V9l2-3V2z" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 20h8M8 32h8" />
                </svg>
              </div>
              <div>
                <p className="font-semibold text-gray-900">Plastic drinks bottle</p>
                <p className="text-sm text-gray-600">Sample photo result, shown so you can see what a scan looks like.</p>
              </div>
            </div>
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-gray-900 mb-1">Materials</h3>
                <p className="text-sm text-gray-600">PET plastic bottle · PP plastic cap · paper label</p>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-gray-900 mb-1">Recyclability score: 8 / 10</h3>
                <div className="h-2 bg-gray-200 rounded-full" aria-hidden="true">
                  <div className="h-2 w-4/5 bg-green-700 rounded-full" />
                </div>
                <p className="text-sm text-gray-600 mt-1">Widely recyclable once rinsed, cap back on.</p>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-gray-900 mb-1">DIY idea</h3>
                <p className="text-sm text-gray-600">
                  <span className="font-medium text-gray-900">Self-watering planter</span> — cut the
                  bottle in half, invert the top into the base, and let the cap end wick water to
                  the soil. About 20 minutes, easy.
                </p>
              </div>
            </div>
          </section>
        </div>

        {/* How it works */}
        <section aria-labelledby="how-heading" className="mt-12">
          <h2 id="how-heading" className="text-2xl font-bold text-gray-900 mb-6">How it works</h2>
          <div className="grid md:grid-cols-3 gap-6">
            <div className="bg-white rounded-3xl shadow-2xl p-8">
              <div className="w-8 h-8 bg-green-100 rounded-lg flex items-center justify-center mb-4">
                <svg className="w-4 h-4 text-green-700" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
              </div>
              <h3 className="font-semibold text-gray-900 mb-1">Scan Packaging</h3>
              <p className="text-sm text-gray-600">Snap a photo of any product packaging</p>
            </div>
            <div className="bg-white rounded-3xl shadow-2xl p-8">
              <div className="w-8 h-8 bg-blue-100 rounded-lg flex items-center justify-center mb-4">
                <svg className="w-4 h-4 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
                </svg>
              </div>
              <h3 className="font-semibold text-gray-900 mb-1">Get AI Ideas</h3>
              <p className="text-sm text-gray-600">Receive personalized upcycling projects</p>
            </div>
            <div className="bg-white rounded-3xl shadow-2xl p-8">
              <div className="w-8 h-8 bg-amber-100 rounded-lg flex items-center justify-center mb-4">
                <svg className="w-4 h-4 text-amber-700" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L21 12l-5.714 2.143L13 21l-2.286-6.857L5 12l5.714-2.143L13 3z" />
                </svg>
              </div>
              <h3 className="font-semibold text-gray-900 mb-1">Earn Points</h3>
              <p className="text-sm text-gray-600">Complete projects and track your impact</p>
            </div>
          </div>
        </section>

        <p className="mt-10 text-center text-xs text-gray-500">
          <a href="/terms" className="text-green-700 hover:text-green-700 underline">Terms of Service</a>
          {' · '}
          <a href="/privacy" className="text-green-700 hover:text-green-700 underline">Privacy Policy</a>
          {' · '}
          <a href="/cookie" className="text-green-700 hover:text-green-700 underline">Cookie Policy</a>
        </p>
      </div>
    </main>
  );
}
