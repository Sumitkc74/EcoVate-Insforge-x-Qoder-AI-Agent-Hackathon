/**
 * Verification Page
 *
 * Two ways to check a completed DIY project:
 *
 * - For points: take a photo with the in-app camera showing the
 *   challenge code (issued when this page loads) written on paper
 *   beside the finished project. The server awards points only when
 *   the project matches AND the code is visible in the photo. A
 *   visual match alone earns nothing.
 * - For feedback only: upload a gallery photo to see whether it
 *   matches the project. No points, no History row, no attempt spent.
 *
 * A failed or pending project can always be retried — each retry
 * gets a fresh code. Only an awarded project is locked.
 *
 * Extra evidence photos (up to three gallery photos) can also be
 * checked one at a time in feedback mode. They are separate from
 * the main photo: they never earn points, spend no attempt, and
 * do not change the award flow above.
 */

'use client';

import { useState, useRef, useEffect, useCallback, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { getCurrentIdentity, authedFetch, readApiJson } from '@/lib/auth/client-auth';
import { type DIYIdea } from '@/lib/data/supabase';
import { downscaleImageFile, normalizeVerifyPhotoFile } from '@/lib/vision/image-resize';
import UserMenu from '@/components/UserMenu';
import CameraCapture from '@/components/CameraCapture';
import { openAddDiy } from '@/lib/diy-continue';
import { filtersFromSearchParams } from '@/lib/diy-filters';
import { diyPointsForFactorSaving, environmentalImpactMetrics, formatCo2eRange, type AvoidedEstimate } from '@/lib/emission-factors';
import { correctionFromScanRow } from '@/lib/scan-corrections';
import { dhashFromGrayscale } from '@/lib/verify/photo-hash';

// Perceptual hash of the chosen photo, computed here because
// the browser can decode the image and the server has no
// declared image decoder (see lib/verify/photo-hash.ts).
// Advisory duplicate detection only; any failure returns null
// and the submission proceeds without it.
async function computePhotoDhash(file: File): Promise<string | null> {
  try {
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    canvas.width = 9;
    canvas.height = 8;
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(bitmap, 0, 0, 9, 8);
    const { data } = context.getImageData(0, 0, 9, 8);
    const grayscale: number[] = [];
    for (let i = 0; i < data.length; i += 4) {
      grayscale.push(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    }
    return dhashFromGrayscale(grayscale);
  } catch {
    return null;
  }
}

// Loading fallback
function VerifyLoading() {
  return (
    <div className="min-h-screen flex items-center justify-center">
      <div className="animate-spin w-8 h-8 border-4 border-green-500 border-t-transparent rounded-full"></div>
    </div>
  );
}

type Challenge = { code: string; token: string };

// Main verification component
function VerifyContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  // The results page's active filters, carried in this page's URL:
  // "Pick another idea" hands them on so the return trip lands
  // back on the same filtered results.
  const filters = filtersFromSearchParams(searchParams);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [scanId, setScanId] = useState('');
  const [projectTitle, setProjectTitle] = useState('');
  const [packagingType, setPackagingType] = useState('');
  // Factor-based potential saving for this scan, loaded with
  // the photo tips below. Points come from this basis
  // (recomputed server-side), never the AI idea's estimate —
  // the old estimatedCo2Saved URL value is no longer read.
  // Null until loaded, and null for good when no published
  // factor covers the material (base points only).
  const [factorSaving, setFactorSaving] = useState<AvoidedEstimate | null>(null);
  // Reward points from the same metrics calculation the award
  // uses (corrected basis + cap), not the saving central alone.
  const [factorPoints, setFactorPoints] = useState<number | null>(null);
  const [factorSavingLoaded, setFactorSavingLoaded] = useState(false);
  // Photo tips tailored to this project: the DIY agent writes 2–3
  // per idea at scan time ("show the wick, the water reservoir").
  // Ideas from before the tips existed simply have none, and the
  // generic tips below still show.
  const [photoTips, setPhotoTips] = useState<string[]>([]);
  const [choosingAgain, setChoosingAgain] = useState(false);
  // Signed-in user for the header menu (name + Sign out dropdown).
  const [headerUser, setHeaderUser] = useState<{
    name: string | null;
    email: string | null;
    avatar: string | null;
    hasCustomAvatar?: boolean;
  } | null>(null);
  // Whether the current user is a guest (null until the identity
  // loads). Guests get the age confirmation before uploading —
  // signed-in users already confirmed 18+ at sign-in, so they
  // never see it.
  const [isGuest, setIsGuest] = useState<boolean | null>(null);
  // Upload confirmations, reset with every new photo: age (guests
  // only) and consent to the photo being stored and sent to the AI
  // providers. Both must be checked before Submit is enabled.
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [photoConsent, setPhotoConsent] = useState(false);

  // Challenge code for the points path: issued per attempt, with no
  // expiry — write it down whenever you are ready. A retry always
  // fetches a fresh one.
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [challengeLoading, setChallengeLoading] = useState(false);
  const [challengeError, setChallengeError] = useState<string | null>(null);

  const [cameraOpen, setCameraOpen] = useState(false);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  // Which path the chosen photo will take: camera capture earns
  // points, a gallery upload is feedback only.
  const [captureMode, setCaptureMode] = useState<'points' | 'feedback' | null>(null);
  // Verifications left today, from /api/dashboard: guests get their
  // own 2/day count, signed-in users their 30/day count. Null until
  // loaded (or when the fetch fails — the line is then hidden rather
  // than showing a wrong number; the server still enforces the cap).
  const [verifyUsage, setVerifyUsage] = useState<{
    remaining: number;
    cap: number;
    isGuest: boolean;
    poolExhausted: boolean;
  } | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);
  const [isComplete, setIsComplete] = useState(false);
  const [result, setResult] = useState<{
    verified: boolean;
    // Null when the check returned a malformed confidence: no
    // percentage is shown for a number the model never validly
    // gave (never a clamped or invented 0%/8500%).
    confidence: number | null;
    feedback: string;
    impactScore: number;
    approved?: boolean;
    aiApproved?: boolean;
    pointsAwarded?: number;
    awardStatus?: string;
    codeOk?: boolean;
    codeSeen?: string | null;
    feedbackOnly?: boolean;
    verificationUnavailable?: boolean;
    outcome?: string;
    inconclusive?: boolean;
    failureReason?: string | null;
    retryGuidance?: string | null;
    saved?: boolean;
    saveError?: string | null;
    factorSavingKg?: number | null;
    factorSavingRange?: { low: number; central: number; high: number } | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Extra evidence photos: gallery photos checked one at a time in
  // feedback mode (no points, no attempt spent). Kept apart from
  // selectedFile so the main award flow is untouched.
  const extraInputRef = useRef<HTMLInputElement>(null);
  const [extraPhotos, setExtraPhotos] = useState<{
    file: File;
    preview: string;
    status: 'ready' | 'checking' | 'match' | 'no-match' | 'inconclusive' | 'error';
    note: string | null;
  }[]>([]);
  const [extraConsent, setExtraConsent] = useState(false);
  const [extraAgeConfirmed, setExtraAgeConfirmed] = useState(false);
  const [checkingExtras, setCheckingExtras] = useState(false);

  // Timed progress messages while a verification runs. The server
  // does the whole check in one round trip, so these are timed, not
  // live stage reports — they say what the check is doing, not the
  // exact moment. Points checks rotate after ~12s; feedback-only
  // checks have a single step.
  const VERIFY_STEPS_POINTS = [
    'Checking that the finished project matches your idea…',
    'Reading the code on the paper…',
  ];
  const VERIFY_STEPS_FEEDBACK = ['Checking that the photo matches your idea…'];
  const [verifyStep, setVerifyStep] = useState(0);

  useEffect(() => {
    if (!isVerifying) {
      setVerifyStep(0);
      return;
    }
    if (captureMode !== 'points') return;
    const t = setTimeout(() => setVerifyStep(1), 12000);
    return () => clearTimeout(t);
  }, [isVerifying, captureMode]);

  const fetchUsage = useCallback(async () => {
    try {
      const response = await authedFetch('/api/dashboard');
      const data = await readApiJson(response);
      if (!response.ok) return;
      if (data.guestUsage) {
        // Guests: their own count only, never the shared pool number.
        // When the pool is done the count is effectively 0 even if
        // this guest has attempts left — the server refuses those too.
        const poolExhausted = data.guestPoolExhausted === true;
        const remaining = poolExhausted ? 0 : Math.max(0, 2 - (data.guestUsage.verifications || 0));
        setVerifyUsage({ remaining, cap: 2, isGuest: true, poolExhausted });
      } else if (data.verifyUsage) {
        setVerifyUsage({
          remaining: Math.max(0, data.verifyUsage.cap - data.verifyUsage.used),
          cap: data.verifyUsage.cap,
          isGuest: false,
          poolExhausted: false,
        });
      }
    } catch {
      // Leave the line hidden on failure (see the state comment).
    }
  }, []);

  const fetchChallenge = useCallback(async () => {
    if (!scanId) return false;
    setChallengeLoading(true);
    setChallengeError(null);
    try {
      const response = await authedFetch('/api/verify/challenge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scanId }),
      });
      const data = await readApiJson(response);
      if (!response.ok) {
        throw new Error(data.error || 'Could not get a verification code');
      }
      setChallenge({ code: data.code, token: data.token });
      return true;
    } catch (e) {
      setChallenge(null);
      setChallengeError((e as Error).message);
      return false;
    } finally {
      setChallengeLoading(false);
    }
  }, [scanId]);

  useEffect(() => {
    setScanId(searchParams.get('scanId') || '');
    setProjectTitle(searchParams.get('projectTitle') || '');
    setPackagingType(searchParams.get('packagingType') || '');
    // Signed-in user for the header menu (name + Sign out dropdown).
    getCurrentIdentity().then((identity) => {
      if (identity) {
        setIsGuest(identity.isAnonymous);
        setHeaderUser({
          name: identity.name,
          email: identity.email,
          avatar: identity.avatar,
          hasCustomAvatar: identity.hasCustomAvatar ?? false,
        });
      }
    }).catch(() => {});
    // Verifications left today, shown above the capture buttons.
    fetchUsage();
  }, [searchParams, fetchUsage]);

  // A fresh code per attempt: fetched when the page loads for this
  // scan, and again on every retry.
  useEffect(() => {
    if (scanId) fetchChallenge();
  }, [scanId, fetchChallenge]);

  // Tailored photo tips for this project, from the scan's stored
  // ideas — no AI call, no cap burned. A failed fetch leaves the
  // generic tips; it is never an error state. The same response
  // carries the research figures (material breakdown + assumed
  // weight), from which the factor-based potential saving and
  // points preview below are derived.
  useEffect(() => {
    if (!scanId || !projectTitle) return;
    let cancelled = false;
    authedFetch(`/api/diy-ideas?scanId=${encodeURIComponent(scanId)}`)
      .then((response) => readApiJson(response).then((result) => ({ response, result })))
      .then(({ response, result }) => {
        if (cancelled || !response.ok || !result.success) return;
        const found = ((result.diyIdeas || []) as DIYIdea[]).find((d) => d.title === projectTitle);
        if (found) setPhotoTips((found.photo_tips || []).filter((t) => typeof t === 'string' && t.trim() !== ''));
        const metrics = environmentalImpactMetrics({
          materials: result.scan?.materials || [],
          packagingType: result.packagingType || null,
          sizeBand: result.research?.packaging_size_band,
          corrected: correctionFromScanRow({
            materials: result.scan?.materials || [],
            corrected_weight_kg: result.research?.corrected_weight_kg,
            corrected_material_breakdown: result.research?.corrected_material_breakdown,
          }),
          breakdown: result.research?.material_breakdown || [],
          weightKg: result.research?.estimated_weight_kg,
          weightRangeKg: result.research?.weight_estimate
            ? { low: result.research.weight_estimate.lowKg, central: result.research.weight_estimate.centralKg, high: result.research.weight_estimate.highKg }
            : null,
        });
        setFactorSaving(metrics.upcycle);
        setFactorPoints(metrics.pointsIfVerified);
        setFactorSavingLoaded(true);
      })
      .catch(() => {
        // Tips are a nice-to-have; the generic list still shows.
      });
    return () => {
      cancelled = true;
    };
  }, [scanId, projectTitle]);

  // Back to the DIY options for this scan to pick a different idea.
  const handleChooseAgain = async () => {
    if (!scanId) return;
    setChoosingAgain(true);
    setError(null);
    try {
      await openAddDiy(router, scanId, false, filters);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setChoosingAgain(false);
    }
  };

  // Back to the upload form for the SAME chosen DIY, to try again.
  // A retry always gets a fresh code — the old photo cannot carry
  // it, so the preview is cleared too.
  const handleRetry = async () => {
    setIsComplete(false);
    setResult(null);
    setSelectedFile(null);
    setPreviewImage(null);
    setCaptureMode(null);
    setAgeConfirmed(false);
    setPhotoConsent(false);
    setError(null);
    extraPhotos.forEach((photo) => URL.revokeObjectURL(photo.preview));
    setExtraPhotos([]);
    setExtraConsent(false);
    setExtraAgeConfirmed(false);
    await fetchChallenge();
    await fetchUsage();
  };

  // The line shown above the capture buttons and on the result
  // screens: what is left before this submit, so the user is never
  // surprised by the cap afterwards.
  const usageLine = verifyUsage
    ? verifyUsage.poolExhausted
      ? 'Guest verifications are exhausted for the day. Sign in with Google to continue.'
      : verifyUsage.remaining === 0
        ? verifyUsage.isGuest
          ? "You've used both of today's verifications. Sign in with Google for 30 a day."
          : "You've used all 30 of today's verifications. Try again tomorrow."
        : `You have ${verifyUsage.remaining} of ${verifyUsage.cap} verification${verifyUsage.remaining === 1 ? '' : 's'} left today.`
    : null;

  // The photo is downscaled to 1024px on the longest side first
  // (same as the scan page): a full-resolution phone photo is
  // several megabytes, and the verification route sends it to the
  // AI as base64. 1024px is plenty for the verification read.
  const handleFileSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      if (!file.type.startsWith('image/')) {
        setError('Please select an image file');
        return;
      }
      const resized = await downscaleImageFile(file);
      setSelectedFile(resized);
      setPreviewImage(URL.createObjectURL(resized));
      // Gallery uploads are feedback only — they never earn points.
      setCaptureMode('feedback');
      // A new photo needs fresh confirmations.
      setAgeConfirmed(false);
      setPhotoConsent(false);
      setError(null);
    }
    // Reset the input so the same file can be picked again.
    event.target.value = '';
  };

  const handleCameraCapture = async (file: File) => {
    // Points mode: normalize format too (WebP -> JPEG) so the
    // server can compute its duplicate-photo hash itself.
    const resized = await normalizeVerifyPhotoFile(file);
    setSelectedFile(resized);
    setPreviewImage(URL.createObjectURL(resized));
    setCaptureMode('points');
    setCameraOpen(false);
    // A new photo needs fresh confirmations.
    setAgeConfirmed(false);
    setPhotoConsent(false);
    setError(null);
  };

  const handleExtraSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    event.target.value = '';
    if (files.length === 0) return;
    if (files.some((file) => !file.type.startsWith('image/'))) {
      setError('Please select image files');
      return;
    }
    // Three extra photos at most: each check is an AI call, even
    // though feedback mode spends no verification attempt.
    const room = 3 - extraPhotos.length;
    if (room <= 0) return;
    const added: typeof extraPhotos = [];
    for (const file of files.slice(0, room)) {
      const resized = await downscaleImageFile(file);
      added.push({
        file: resized,
        preview: URL.createObjectURL(resized),
        status: 'ready' as const,
        note: null,
      });
    }
    setExtraPhotos((prev) => [...prev, ...added].slice(0, 3));
    // New photos need fresh confirmations, like the main photo.
    setExtraConsent(false);
    setExtraAgeConfirmed(false);
    setError(null);
  };

  const removeExtraPhoto = (index: number) => {
    setExtraPhotos((prev) => {
      const photo = prev[index];
      if (photo) URL.revokeObjectURL(photo.preview);
      return prev.filter((_, i) => i !== index);
    });
  };

  // Check the extra photos one at a time, in order, each in
  // feedback mode. A failure on one photo is reported on that
  // photo and the rest still run.
  const handleCheckExtras = async () => {
    if (extraPhotos.length === 0 || checkingExtras) return;
    setCheckingExtras(true);
    setError(null);
    try {
      const identity = await getCurrentIdentity();
      if (!identity) throw new Error('Please log in again');
      for (let i = 0; i < extraPhotos.length; i += 1) {
        setExtraPhotos((prev) =>
          prev.map((photo, j) => (j === i ? { ...photo, status: 'checking', note: null } : photo)),
        );
        try {
          const formData = new FormData();
          formData.append('image', extraPhotos[i].file);
          formData.append('scanId', scanId);
          formData.append('projectTitle', projectTitle);
          formData.append('packagingType', packagingType);
          formData.append('feedbackOnly', 'true');
          const response = await authedFetch('/api/verify', { method: 'POST', body: formData });
          const data = await readApiJson(response);
          if (!response.ok) throw new Error(data.error || 'Check failed');
          const status = data.inconclusive
            ? 'inconclusive'
            : data.verified
              ? 'match'
              : 'no-match';
          const note =
            typeof data.confidence === 'number'
              ? `${Math.floor(data.confidence * 100)}% match confidence. ${data.feedback ?? ''}`.trim()
              : (data.feedback ?? null);
          setExtraPhotos((prev) =>
            prev.map((photo, j) => (j === i ? { ...photo, status, note } : photo)),
          );
        } catch (err) {
          setExtraPhotos((prev) =>
            prev.map((photo, j) =>
              j === i ? { ...photo, status: 'error', note: (err as Error).message } : photo,
            ),
          );
        }
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setCheckingExtras(false);
    }
  };

  const handleSubmit = async () => {
    if (!selectedFile) {
      setError('Please take a photo of your completed project');
      return;
    }
    if (captureMode === 'points' && !challenge) {
      setError('No verification code yet — please get a fresh code and try again.');
      return;
    }

    setIsVerifying(true);
    setError(null);

    try {
      // The caller must be signed in (Google or guest) — the token
      // goes out in the header via authedFetch below.
      const identity = await getCurrentIdentity();
      if (!identity) {
        throw new Error('Please log in again');
      }

      // Points mode re-normalizes at submit as the last gate:
      // whatever produced selectedFile, a WebP (or other format
      // the server cannot decode) is re-encoded to JPEG here,
      // where the browser can decode it, so the server's own
      // duplicate-photo hash can run. Feedback mode is unchanged.
      const submitFile = captureMode === 'points'
        ? await normalizeVerifyPhotoFile(selectedFile)
        : selectedFile;
      const formData = new FormData();
      formData.append('image', submitFile);
      formData.append('scanId', scanId);
      formData.append('projectTitle', projectTitle);
      formData.append('packagingType', packagingType);
      if (captureMode === 'points' && challenge) {
        formData.append('challengeToken', challenge.token);
        const photoHash = await computePhotoDhash(submitFile);
        if (photoHash) formData.append('photoHash', photoHash);
      } else {
        formData.append('feedbackOnly', 'true');
      }

      const response = await authedFetch('/api/verify', {
        method: 'POST',
        body: formData,
      });

      const data = await readApiJson(response);

      if (!response.ok) {
        throw new Error(data.error || 'Verification failed');
      }

      setResult(data);
      setIsComplete(true);
      // A points submit spent an attempt — refresh the count so the
      // result screen shows what is actually left now. A feedback
      // check spent nothing, so the number is unchanged.
      await fetchUsage();
    } catch (err) {
      setError((err as Error).message);
      // The cap claim runs before the AI work, so a failed submit
      // may still have spent the attempt — refresh the count.
      await fetchUsage();
    } finally {
      setIsVerifying(false);
    }
  };

  if (isComplete && result) {
    // Feedback-only result: a match check, not an award.
    if (result.feedbackOnly) {
      const inconclusive = result.inconclusive === true;
      return (
        <div className="min-h-screen bg-gradient-to-br from-green-50 to-emerald-100 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-2xl max-w-md w-full p-8 text-center">
            <div className={`w-20 h-20 rounded-full flex items-center justify-center mx-auto mb-6 ${inconclusive ? 'bg-amber-100' : result.verified ? 'bg-green-100' : 'bg-red-100'}`}>
              {inconclusive ? (
                <svg className="w-10 h-10 text-amber-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                </svg>
              ) : result.verified ? (
                <svg className="w-10 h-10 text-green-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                </svg>
              ) : (
                <svg className="w-10 h-10 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              )}
            </div>
            <h1 className="text-2xl font-bold text-gray-900 mb-2">
              {inconclusive ? 'Inconclusive — Not Clear Yet' : result.verified ? 'Looks Like a Match' : 'Doesn\u2019t Look Like a Match Yet'}
            </h1>
            <p className="text-gray-600 mb-4">{result.feedback}</p>
            <p className="text-sm text-gray-500 mb-6">
              {result.confidence === null
                ? `${result.failureReason ?? 'Inconclusive — the check returned an unreadable result.'} ${result.retryGuidance ?? ''}`.trim()
                : inconclusive
                  ? `The AI puts the chance this shows your finished project at ${Math.floor(result.confidence * 100)}% — too uncertain to call. ${result.retryGuidance ?? ''}`
                  : result.verified
                    ? `The AI is ${Math.floor(result.confidence * 100)}% confident this shows your project.`
                    : `The AI puts the chance this shows your finished project at only ${Math.floor(result.confidence * 100)}%.`}
            </p>
            <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-xl p-3 mb-6">
              Feedback only — no points. Use camera + code for points.
            </p>
            {usageLine && (
              <p className="text-sm text-gray-500 mb-6">{usageLine}</p>
            )}
            <div className="space-y-2 mb-4">
              <button
                onClick={handleRetry}
                className="w-full bg-gradient-to-r from-green-700 to-emerald-700 hover:from-green-700 hover:to-emerald-800 text-white font-semibold py-3 px-4 rounded-xl transition-all duration-200"
              >
                Take a Camera Photo for Points
              </button>
              <button
                onClick={handleChooseAgain}
                disabled={choosingAgain}
                className="w-full text-sm font-medium text-green-700 hover:text-green-700 disabled:opacity-50 py-1"
              >
                {choosingAgain ? 'Loading ideas…' : 'Pick another idea'}
              </button>
            </div>
            <button
              onClick={() => router.push('/dashboard')}
              className="w-full bg-gradient-to-r from-green-700 to-emerald-700 hover:from-green-700 hover:to-emerald-800 text-white font-semibold py-3 px-4 rounded-xl transition-all duration-200"
            >
              View Dashboard
            </button>
          </div>
        </div>
      );
    }

    // Points result: green only when the award was actually made
    // (match + code). A match without the code is a failed attempt,
    // not a pending one; a low-confidence match is pending.
    const codeFailed = result.codeOk === false;
    const inconclusive = result.inconclusive === true;
    const heading = result.approved
      ? 'Project Verified!'
      : result.verificationUnavailable
        ? 'Verification Pending'
        : inconclusive
          ? 'Inconclusive — No Points Yet'
          : codeFailed
            ? 'Code Not Verified'
            : result.verified
              ? 'Verification Pending'
              : 'Project Not Verified';
    return (
      <div className="min-h-screen bg-gradient-to-br from-green-50 to-emerald-100 flex items-center justify-center p-4">
        <div className="bg-white rounded-3xl shadow-2xl max-w-md w-full p-8 text-center">
          {result.approved ? (
            <>
              <div className="w-20 h-20 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-6">
                <svg className="w-10 h-10 text-green-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                </svg>
              </div>
              <h1 className="text-2xl font-bold text-gray-900 mb-2">Project Verified!</h1>
              <p className="text-gray-600 mb-6">{result.feedback}</p>

              <div className="bg-gradient-to-r from-green-700 to-emerald-700 rounded-2xl p-6 mb-6">
                <p className="text-white text-sm mb-1">You earned</p>
                <p className="text-4xl font-bold text-white">{result.impactScore} points</p>
              </div>

              <div className="grid grid-cols-2 gap-4 mb-6">
                <div className="bg-blue-50 rounded-xl p-4">
                  {result.factorSavingRange ? (
                    <>
                      <p className="text-2xl font-bold text-blue-600">{formatCo2eRange(result.factorSavingRange)}</p>
                      <p className="text-xs text-blue-800">factor-based estimated saving — project verified</p>
                    </>
                  ) : (
                    <>
                      <p className="text-2xl font-bold text-blue-600">Base points</p>
                      <p className="text-xs text-blue-800">no published factor for this material, so no saving figure</p>
                    </>
                  )}
                </div>
                <div className="bg-amber-50 rounded-xl p-4">
                  {/* Approval requires a valid confidence, so it
                      is never null here; the fallback only
                      satisfies the type. */}
                  <p className="text-2xl font-bold text-amber-700">{Math.floor((result.confidence ?? 0) * 100)}%</p>
                  <p className="text-xs text-amber-800">match confidence</p>
                </div>
              </div>
            </>
          ) : (
            <>
              {/* An AI outage is pending, not a verdict: the amber
                  icon and Pending heading, never a red X with a
                  "0% confident" line (see below). A code failure is
                  a failed attempt, so it gets the red icon even when
                  the project itself matched. */}
              {inconclusive || (!codeFailed && (result.verified || result.verificationUnavailable)) ? (
                <div className="w-20 h-20 bg-amber-100 rounded-full flex items-center justify-center mx-auto mb-6">
                  <svg className="w-10 h-10 text-amber-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                  </svg>
                </div>
              ) : (
                <div className="w-20 h-20 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-6">
                  <svg className="w-10 h-10 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </div>
              )}
              <h1 className="text-2xl font-bold text-gray-900 mb-2">{heading}</h1>
              <p className="text-gray-600 mb-6">{result.feedback}</p>
              {result.saved === false && (
                <p className="text-sm text-red-600 mb-6">
                  Your project was not saved to History{result.saveError ? `: ${result.saveError}` : '.'} The database needs a one-time fix before {result.verified ? 'pending' : 'failed'} projects can save, so please submit again after that fix.
                </p>
              )}
              {/* Floor, don't round: a pending result at 84.5% must
                  never display as 85% next to "85%+ is needed".
                  And when the AI was unavailable there is no verdict
                  at all — never show "0% confident". A code failure
                  is explained by the feedback above, not a
                  confidence line. */}
              {!result.verificationUnavailable && (
                <p className="text-sm text-gray-500 mb-6">
                  {result.confidence === null
                    ? (result.retryGuidance ?? '')
                    : inconclusive
                      ? `The AI puts the chance this shows your finished project at ${Math.floor(result.confidence * 100)}% — 85%+ with the correct code is needed for points. ${result.retryGuidance ?? ''}`
                      : codeFailed
                        ? `Project match confidence: ${Math.floor(result.confidence * 100)}%. ${result.retryGuidance ?? ''}`
                        : result.verified
                          ? `The AI thinks this may be complete, but is only ${Math.floor(result.confidence * 100)}% confident — 85%+ is needed for automatic approval.`
                          : `The AI puts the chance this shows your finished project at only ${Math.floor(result.confidence * 100)}%. ${result.retryGuidance ?? ''}`}
                </p>
              )}
            </>
          )}

          {result.saved === false && result.aiApproved && (
            <p className="text-sm text-red-600 mb-6">
              Your photo was approved but no points were awarded because it was not saved to History{result.saveError ? `: ${result.saveError}` : '.'} The database needs a one-time fix before verified projects can save, so please submit again after that fix.
            </p>
          )}

          {!result.approved && (
            <div className="space-y-2 mb-4">
              <button
                onClick={handleRetry}
                className="w-full bg-gradient-to-r from-green-700 to-emerald-700 hover:from-green-700 hover:to-emerald-800 text-white font-semibold py-3 px-4 rounded-xl transition-all duration-200"
              >
                Retry with a new code
              </button>
              <button
                onClick={handleChooseAgain}
                disabled={choosingAgain}
                className="w-full text-sm font-medium text-green-700 hover:text-green-700 disabled:opacity-50 py-1"
              >
                {choosingAgain ? 'Loading ideas…' : 'Pick another idea'}
              </button>
            </div>
          )}
          {error && (
            <p className="text-sm text-red-600 mb-4">{error}
              {error === 'Please log in again' && (
                <>
                  {' '}
                  <button type="button" onClick={() => router.push('/login')} className="font-semibold underline">Sign in</button>
                </>
              )}
            </p>
          )}
          {usageLine && (
            <p className="text-sm text-gray-500 mb-4">{usageLine}</p>
          )}

          <button
            onClick={() => router.push('/dashboard')}
            className="w-full bg-gradient-to-r from-green-700 to-emerald-700 hover:from-green-700 hover:to-emerald-800 text-white font-semibold py-3 px-4 rounded-xl transition-all duration-200"
          >
            View Dashboard
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-green-50 to-emerald-100">
      {/* Header: back arrow + page title on the left, signed-in user
          on the right — same nav as Scan and Dashboard. The title
          lives here now, not in the body. */}
      <header className="bg-white shadow-sm">
        <div className="max-w-md mx-auto px-4 py-4 flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <button
              onClick={() => router.back()}
              aria-label="Back"
              className="p-2 text-gray-700 hover:text-gray-900 hover:bg-gray-100 rounded-lg transition-colors"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
              </svg>
            </button>
            <span className="font-bold text-gray-900">Complete Your Project</span>
          </div>
          <UserMenu
            user={headerUser}
            onNameChange={(name) => setHeaderUser((prev) => (prev ? { ...prev, name } : prev))}
            onAvatarChange={(avatar, hasCustomAvatar) => setHeaderUser((prev) => (prev ? { ...prev, avatar, hasCustomAvatar } : prev))}
          />
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-md mx-auto px-4 py-4">
        <div className="text-center mb-4">
          <p className="text-gray-600">Show us what you made with your {packagingType}!</p>
        </div>

        {/* Project Info */}
        <div className="bg-white rounded-2xl shadow-lg p-4 mb-4">
          <h1 className="font-semibold text-gray-900 mb-1">{projectTitle}</h1>
          <p className="text-sm text-gray-500">
            {factorSaving
              ? `Potential saving if verified: ${formatCo2eRange(factorSaving)} — from published factors for this item, worth ${factorPoints ?? diyPointsForFactorSaving(factorSaving.central)} points. The AI idea\u2019s own estimate is not used for points.`
              : factorSavingLoaded
                ? `No published factor covers this material, so no saving figure — verification earns the base ${diyPointsForFactorSaving(null)} points. The AI idea\u2019s own estimate is not used for points.`
                : 'Points come from published emission factors for this item, not the AI idea\u2019s estimate.'}
          </p>
        </div>

        {/* What is left before this submit — a camera photo for
            points spends one, a gallery check spends none. */}
        {usageLine && (
          <p className={`text-sm text-center mb-3 ${verifyUsage?.remaining === 0 ? 'text-amber-700 font-medium' : 'text-gray-600'}`}>
            {usageLine}
          </p>
        )}

        {error && (
          <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg">
            <p className="text-sm text-red-600">{error}</p>
            {error === 'Please log in again' && (
              <button
                type="button"
                onClick={() => router.push('/login')}
                className="mt-2 w-full text-sm font-semibold text-red-600 underline"
              >
                Sign in
              </button>
            )}
          </div>
        )}

        {/* Challenge code: points need a photo taken with the camera
            showing this code on paper beside the project. */}
        {challengeLoading ? (
          <div className="bg-white rounded-2xl shadow-lg p-6 mb-6 text-center">
            <div className="animate-spin w-6 h-6 border-4 border-green-500 border-t-transparent rounded-full mx-auto"></div>
            <p className="text-sm text-gray-500 mt-3">Getting your verification code…</p>
          </div>
        ) : challenge ? (
          <div className="bg-white rounded-2xl shadow-lg p-4 mb-4 text-center">
            <p className="text-sm text-gray-600 mb-2">Your verification code — write it on paper and place it next to your finished project:</p>
            <p className="text-4xl font-mono font-bold tracking-[0.3em] text-gray-900 mb-2">{challenge.code}</p>
            <p className="text-xs text-gray-500 mb-2">No time limit — write it down when you are ready. Each retry gets a fresh code.</p>
            <button
              onClick={fetchChallenge}
              disabled={challengeLoading}
              className="text-sm font-medium text-green-700 hover:text-green-700 disabled:opacity-50"
            >
              Get a new code
            </button>
          </div>
        ) : challengeError ? (
          <div className="bg-red-50 border border-red-200 rounded-2xl p-4 mb-6">
            <p className="text-sm text-red-600">{challengeError}</p>
            <button
              onClick={() => router.push(challengeError === 'Please log in again' ? '/login' : '/dashboard')}
              className="mt-3 w-full bg-white border-2 border-gray-200 hover:border-green-400 text-gray-700 font-semibold py-3 px-4 rounded-xl transition-all duration-200"
            >
              {challengeError === 'Please log in again' ? 'Sign in' : 'View Dashboard'}
            </button>
          </div>
        ) : null}

        {/* Photo capture */}
        <div className="bg-white rounded-2xl shadow-lg overflow-hidden">
          {cameraOpen ? (
            <CameraCapture
              onCapture={handleCameraCapture}
              onCancel={() => setCameraOpen(false)}
              onNoCamera={(message) => {
                setCameraOpen(false);
                setError(message);
              }}
            />
          ) : previewImage ? (
            isVerifying ? (
              // Checking State — same loading-card pattern as the scan
              // page: the check takes ~30s, and a bare button spinner
              // reads as stuck. Steps are timed (see verifyStep), not
              // live server stages.
              <div className="p-8 text-center">
                <div className="w-20 h-20 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-6 animate-pulse">
                  <svg className="w-10 h-10 text-green-500 animate-spin" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                  </svg>
                </div>
                <h2 className="text-xl font-bold text-gray-900 mb-2">Checking your project...</h2>
                <p className="text-gray-600">{(captureMode === 'points' ? VERIFY_STEPS_POINTS : VERIFY_STEPS_FEEDBACK)[verifyStep]}</p>
                <p className="text-gray-500 text-sm mt-3">This usually takes about 30 seconds.</p>
              </div>
            ) : (
            <>
              <img
                src={previewImage}
                alt="Project preview"
                className="w-full aspect-square object-cover"
              />
              <div className="p-4 space-y-3">
                <div className="space-y-2 border border-gray-200 rounded-xl p-3">
                  <p className="text-sm font-semibold text-gray-900">Before you upload</p>
                  {isGuest !== false && (
                    <label className="flex items-start gap-2 text-sm text-gray-700">
                      <input
                        type="checkbox"
                        checked={ageConfirmed}
                        onChange={(e) => setAgeConfirmed(e.target.checked)}
                        className="mt-0.5 h-4 w-4 shrink-0 accent-green-700"
                      />
                      <span>I confirm I am 18 or older.</span>
                    </label>
                  )}
                  <label className="flex items-start gap-2 text-sm text-gray-700">
                    <input
                      type="checkbox"
                      checked={photoConsent}
                      onChange={(e) => setPhotoConsent(e.target.checked)}
                      className="mt-0.5 h-4 w-4 shrink-0 accent-green-700"
                    />
                    <span>
                      I understand this photo will be stored privately and sent to Google Gemini
                      and Groq to check whether it shows my finished project. Please avoid photos
                      showing people, personal information, or the inside of your home.
                    </span>
                  </label>
                </div>
                <button
                  onClick={handleSubmit}
                  disabled={isVerifying || !photoConsent || (isGuest !== false && !ageConfirmed)}
                  className="w-full bg-gradient-to-r from-green-700 to-emerald-700 hover:from-green-700 hover:to-emerald-800 text-white font-semibold py-3 px-4 rounded-xl transition-all duration-200 disabled:opacity-50"
                >
                  {isVerifying ? (
                    <span className="flex items-center justify-center">
                      <svg className="animate-spin w-5 h-5 mr-2" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                      </svg>
                      Verifying...
                    </span>
                  ) : captureMode === 'points' ? (
                    'Submit for Points'
                  ) : (
                    'Check if It Matches'
                  )}
                </button>
                <button
                  onClick={() => {
                    setPreviewImage(null);
                    setSelectedFile(null);
                    setCaptureMode(null);
                  }}
                  className="w-full bg-gray-100 hover:bg-gray-200 text-gray-700 font-medium py-3 px-4 rounded-xl transition-colors"
                >
                  Take a Different Photo
                </button>
              </div>
            </>
            )
          ) : (
            <div className="p-6 text-center">
              <div className="w-16 h-16 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-4">
                <svg className="w-8 h-8 text-green-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
              </div>
              <h2 className="font-semibold text-gray-900 mb-2">Show Your Finished Project</h2>
              <p className="text-gray-600 text-sm mb-4">
                Camera + code earns points. Gallery is feedback only.
              </p>
              <button
                onClick={() => setCameraOpen(true)}
                disabled={!challenge || verifyUsage?.remaining === 0}
                className="w-full bg-gradient-to-r from-green-700 to-emerald-700 hover:from-green-700 hover:to-emerald-800 text-white font-semibold py-3 px-4 rounded-xl transition-all duration-200 disabled:opacity-50 mb-3"
              >
                Take a Photo with the Camera
              </button>
              <button
                onClick={() => fileInputRef.current?.click()}
                className="w-full bg-white border-2 border-gray-200 hover:border-green-400 text-gray-700 font-semibold py-3 px-4 rounded-xl transition-all duration-200"
              >
                Upload from Gallery (Feedback Only)
              </button>
              <p className="text-xs text-gray-500 mt-3">
                A camera photo for points uses 1 of your daily verifications. Gallery checks are free.
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handleFileSelect}
                className="hidden"
              />
            </div>
          )}
        </div>

        {/* Extra evidence photos: optional gallery photos checked
            one at a time for feedback only. They do not earn
            points, spend no verification, and do not change the
            main photo above. */}
        <div className="bg-white rounded-2xl shadow-lg p-4 mt-6">
          <h2 className="font-semibold text-gray-900 mb-1">Extra photos (optional)</h2>
          <p className="text-sm text-gray-500 mb-3">
            Add up to 3 more photos, such as a close-up. Each is checked for feedback only —
            no points, and your main photo is unchanged.
          </p>
          {extraPhotos.length > 0 && (
            <div className="space-y-3 mb-3">
              {extraPhotos.map((photo, i) => (
                <div key={photo.preview} className="flex items-start gap-3">
                  <img
                    src={photo.preview}
                    alt={`Extra photo ${i + 1}`}
                    className="w-16 h-16 rounded-xl object-cover shrink-0"
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-gray-900">
                      {photo.status === 'ready' && 'Ready to check'}
                      {photo.status === 'checking' && 'Checking\u2026'}
                      {photo.status === 'match' && 'Looks like a match'}
                      {photo.status === 'no-match' && 'Doesn\u2019t look like a match yet'}
                      {photo.status === 'inconclusive' && 'Inconclusive \u2014 not clear yet'}
                      {photo.status === 'error' && 'Check failed'}
                    </p>
                    {photo.note && <p className="text-sm text-gray-500">{photo.note}</p>}
                  </div>
                  <button
                    type="button"
                    onClick={() => removeExtraPhoto(i)}
                    disabled={checkingExtras}
                    className="text-sm font-medium text-red-600 hover:text-red-700 disabled:opacity-50 shrink-0"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
          {extraPhotos.length > 0 && (
            <div className="space-y-2 border border-gray-200 rounded-xl p-3 mb-3">
              <p className="text-sm font-semibold text-gray-900">Before you upload</p>
              {isGuest !== false && (
                <label className="flex items-start gap-2 text-sm text-gray-700">
                  <input
                    type="checkbox"
                    checked={extraAgeConfirmed}
                    onChange={(e) => setExtraAgeConfirmed(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-green-700"
                  />
                  <span>I confirm I am 18 or older.</span>
                </label>
              )}
              <label className="flex items-start gap-2 text-sm text-gray-700">
                <input
                  type="checkbox"
                  checked={extraConsent}
                  onChange={(e) => setExtraConsent(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-green-700"
                />
                <span>
                  I understand these photos will be sent to Google Gemini and Groq to check
                  whether they show my finished project. Please avoid photos showing people,
                  personal information, or the inside of your home.
                </span>
              </label>
            </div>
          )}
          <div className="space-y-2">
            {extraPhotos.length < 3 && (
              <button
                type="button"
                onClick={() => extraInputRef.current?.click()}
                disabled={checkingExtras || isVerifying}
                className="w-full bg-white border-2 border-gray-200 hover:border-green-400 text-gray-700 font-semibold py-3 px-4 rounded-xl transition-all duration-200 disabled:opacity-50"
              >
                Add extra photos
              </button>
            )}
            {extraPhotos.length > 0 && (
              <button
                type="button"
                onClick={() => void handleCheckExtras()}
                disabled={
                  checkingExtras ||
                  isVerifying ||
                  !extraConsent ||
                  (isGuest !== false && !extraAgeConfirmed)
                }
                className="w-full bg-gradient-to-r from-green-700 to-emerald-700 hover:from-green-700 hover:to-emerald-800 text-white font-semibold py-3 px-4 rounded-xl transition-all duration-200 disabled:opacity-50"
              >
                {checkingExtras ? 'Checking photos one at a time\u2026' : 'Check extra photos'}
              </button>
            )}
          </div>
          <input
            ref={extraInputRef}
            type="file"
            accept="image/*"
            multiple
            onChange={(e) => void handleExtraSelect(e)}
            className="hidden"
          />
        </div>

        {/* Do it later / pick a different idea. The choice is already
            saved (choosing the idea logs it), so leaving now shows the
            scan as DIY Incomplete and the DIY in History. */}
        <div className="mt-6 space-y-2">
          <button
            onClick={() => router.push('/dashboard')}
            className="w-full bg-white border-2 border-gray-200 hover:border-green-400 text-gray-700 font-semibold py-3 px-4 rounded-xl transition-all duration-200"
          >
            Complete later
          </button>
          <button
            onClick={handleChooseAgain}
            disabled={choosingAgain}
            className="w-full text-sm font-medium text-green-700 hover:text-green-700 disabled:opacity-50 py-1"
          >
            {choosingAgain ? 'Loading ideas…' : 'Pick another idea'}
          </button>
        </div>

        {/* Photo privacy disclaimer */}
        <div className="mt-6 bg-amber-50 border border-amber-200 rounded-xl p-3">
          <p className="text-xs text-amber-800">
            Photo privacy: your photos are stored privately and are only shown inside the app. Your profile photo is visible on the leaderboard. Please avoid photos showing people, personal information, or the inside of your home.
          </p>
        </div>

        {/* Tips */}
        <div className="mt-6 bg-blue-50 rounded-xl p-4">
          <h3 className="font-semibold text-blue-900 mb-2">Tips for verification:</h3>
          {photoTips.length > 0 && (
            <>
              <p className="text-sm font-medium text-blue-900 mb-1">For this project, make sure the photo shows:</p>
              <ul className="text-sm text-blue-800 space-y-1 mb-3">
                {photoTips.map((tip, idx) => (
                  <li key={idx}>• {tip}</li>
                ))}
              </ul>
            </>
          )}
          <ul className="text-sm text-blue-800 space-y-1">
            <li>• Write the code on paper and place it next to your project</li>
            <li>• Show the entire completed project</li>
            <li>• Ensure good lighting</li>
            <li>• Include the original packaging if visible</li>
            <li>• Make sure the project — and the code — are clearly visible</li>
          </ul>
        </div>
      </main>
    </div>
  );
}

// Main export with suspense boundary
export default function VerifyPage() {
  return (
    <Suspense fallback={<VerifyLoading />}>
      <VerifyContent />
    </Suspense>
  );
}
