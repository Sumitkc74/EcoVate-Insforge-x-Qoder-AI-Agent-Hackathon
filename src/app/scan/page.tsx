/**
 * Scan Page
 * 
 * Camera capture and image upload for product packaging analysis.
 */

'use client';

import { useState, useRef, useCallback, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { getCurrentIdentity, authedFetch, readApiJson, createGuestSession, readAnonSession } from '@/lib/auth/client-auth';
import { downscaleImageFile, MAX_PHOTO_DIMENSION } from '@/lib/vision/image-resize';
import { pickProductNameFromLabel, hasReadableLabelText, readableLabelLines } from '@/lib/vision/pick-product-name';
import { buildScanDetailsPayload, manualFallbackDetails, type ScanDetailFields } from '@/lib/scan-details';
import { normalizeBarcode } from '@/lib/barcode';
import { primaryButtonClass, retryIcon } from '@/components/action-buttons';
import UserMenu from '@/components/UserMenu';

// The scan's real stages, as the server reports them — the same
// words the coordinator emits, plus 'saving' for the claim + save
// after the analysis. The page shows one of these while the scan
// runs; nothing is timed or guessed, so a step only ever appears
// once the server has actually started it.
type ScanStep = 'identifying' | 'saving';
const SCAN_STEP_MESSAGES: Record<ScanStep, string> = {
  identifying: 'Identifying packaging…',
  saving: 'Saving your scan…',
};

// Read a scan progress stream: `data: {"step": ...}` events while
// the analysis runs, then a final `data: {"done": true, "status",
// "body"}` event carrying the scan's answer. Returns the final
// status + body; each step is reported to the caller as it arrives.
// A stream that ends without a final event (server cut off) is a
// plain failure, not a silent hang. The body is untyped JSON, the
// same boundary as readApiJson.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function readScanStream(response: Response, onStep: (step: ScanStep) => void): Promise<{ status: number; body: any }> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('The scan response could not be read. Please try again.');
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const chunk = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      for (const line of chunk.split('\n')) {
        if (!line.startsWith('data:')) continue;
        let event: { step?: ScanStep; done?: boolean; status?: number; body?: unknown };
        try {
          event = JSON.parse(line.slice(5).trim());
        } catch {
          continue;
        }
        if (event.step) onStep(event.step);
        if (event.done) return { status: event.status ?? 500, body: event.body };
      }
      boundary = buffer.indexOf('\n\n');
    }
  }
  throw new Error('The scan ended before it finished. Please try again.');
}

export default function ScanPage() {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [isScanning, setIsScanning] = useState(false);
  // The stage the server says the scan is in, when it has said
  // one: null until the first step event arrives, and the generic
  // line shows until then.
  const [scanStep, setScanStep] = useState<ScanStep | null>(null);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [showCamera, setShowCamera] = useState(false);
  const [cameraLoading, setCameraLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // True when the last analysis failed (timeout or server error):
  // the photo is still here, so the preview offers a Retry button
  // that re-runs the analysis on the same photo — no re-upload.
  const [scanFailed, setScanFailed] = useState(false);
  // The stored session was rejected by the server (a guest account
  // deleted by sign-out or the 7-day sweep): every authed call 401s
  // while the page still believes it is signed in. The error box
  // below then offers a fresh guest session in place instead of a
  // retry — retrying with a dead session just 401s again, and the
  // photo stays selected either way.
  const [sessionExpired, setSessionExpired] = useState(false);
  const [isRecovering, setIsRecovering] = useState(false);
  // The History row the server recorded for a failed analysis
  // (only on a server-side failure, not a timeout): the scan page
  // links to it so the user can retry from History later, after
  // leaving this page.
  const [failedScanId, setFailedScanId] = useState<string | null>(null);
  // Detail mismatch: set when the AI recheck is confident the
  // hand-entered details don't match the photo. The user can then
  // correct the details below or retake the photo.
  const [detailMismatch, setDetailMismatch] = useState<{
    message: string;
    observed: string;
    reason: string;
  } | null>(null);
  // Manual details: the free-plan path. When product name + packaging type
  // are both filled in, the scan skips AI vision entirely.
  const [productName, setProductName] = useState('');
  const [packagingType, setPackagingType] = useState('');
  const [materialsText, setMaterialsText] = useState('');
  // Barcode lookup: typed in by hand (always available) or read
  // by the camera where the browser has BarcodeDetector. The
  // lookup only fills the detail fields above as editable hints
  // — it never starts a scan on its own.
  const [barcodeCode, setBarcodeCode] = useState('');
  const [barcodeStatus, setBarcodeStatus] = useState('');
  const [isBarcodeLookup, setIsBarcodeLookup] = useState(false);
  const [barcodeFound, setBarcodeFound] = useState(false);
  const [showBarcodeCamera, setShowBarcodeCamera] = useState(false);
  const [barcodeCameraSupported, setBarcodeCameraSupported] = useState(false);
  const barcodeVideoRef = useRef<HTMLVideoElement>(null);
  const barcodeStreamRef = useRef<MediaStream | null>(null);
  const barcodeScanActiveRef = useRef(false);
  // Image-to-text (OCR): free, runs on the device with Tesseract.js.
  // No paid AI, no API key, and the image is never sent to an AI
  // gateway for this step. The extracted text is shown for the user
  // to check, and it is sent as the scan's label text.
  const [ocrText, setOcrText] = useState('');
  // Image check: free, runs on the device with a COCO-SSD object
  // detector (TensorFlow.js). It identifies the packaging shape
  // (e.g. a bottle) even when there is no printed text. It cannot
  // tell the material, so it never suggests a material, and it
  // never overwrites a packaging type the user already chose.
  const [imageCheck, setImageCheck] = useState('');
  // Gemini material guess: free tier only, via a server route so
  // the API key never reaches the browser. The guess is shown
  // for the user to confirm and is never applied on its own,
  // because appearance alone cannot prove a material.
  const [materialGuess, setMaterialGuess] = useState('');
  const [materialCondition, setMaterialCondition] = useState<string | null>(null);
  // Optional size band: sharpens the material-aware weight
  // estimate (a small mailer vs a shipping box). '' = not given.
  const [packagingSize, setPackagingSize] = useState('');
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
  // providers. Both must be checked before Analyze is enabled — and
  // before the automatic photo reading runs, since the material
  // guess uploads the photo. Same condition as the Analyze button.
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [photoConsent, setPhotoConsent] = useState(false);
  const consentReady = photoConsent && (isGuest === false || ageConfirmed);

  // BarcodeDetector is a browser feature (Chrome on Android and
  // desktop); where it is missing, typing the numbers still works.
  useEffect(() => {
    setBarcodeCameraSupported('BarcodeDetector' in window);
  }, []);

  const stopBarcodeCamera = useCallback(() => {
    barcodeScanActiveRef.current = false;
    if (barcodeStreamRef.current) {
      barcodeStreamRef.current.getTracks().forEach((track) => track.stop());
      barcodeStreamRef.current = null;
    }
    setShowBarcodeCamera(false);
  }, []);

  // Look the barcode up and fill the detail fields with whatever
  // Open Food Facts knows. Fields it does not know are left as
  // they are, and nothing is submitted — the user checks the
  // details and still takes a photo as normal.
  const lookupBarcode = useCallback(async (rawCode: string) => {
    const code = normalizeBarcode(rawCode);
    if (!code) {
      setBarcodeStatus('Enter the barcode numbers (8 to 14 digits).');
      return;
    }
    setIsBarcodeLookup(true);
    setBarcodeStatus('Looking up the barcode…');
    try {
      const response = await fetch(`/api/barcode?code=${encodeURIComponent(code)}`);
      const result = await readApiJson(response);
      if (!response.ok || !result.success) {
        setBarcodeFound(false);
        setBarcodeStatus(result.error || 'That barcode was not found. You can still enter the details yourself.');
        return;
      }
      if (result.productName) setProductName(result.productName);
      if (result.packagingType) setPackagingType(result.packagingType);
      if (Array.isArray(result.materials) && result.materials.length > 0) {
        setMaterialsText(result.materials.join(', '));
      }
      setBarcodeFound(true);
      setBarcodeStatus('Filled in from the barcode. Check the details below and correct anything wrong.');
    } catch {
      setBarcodeFound(false);
      setBarcodeStatus("We couldn't connect for the barcode lookup. You can still enter the details yourself.");
    } finally {
      setIsBarcodeLookup(false);
    }
  }, []);

  // Read a barcode with the camera: point it at the barcode and
  // the first valid code found is looked up. Cancel stops the
  // camera; typing the numbers always works instead.
  const startBarcodeCamera = useCallback(async () => {
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        setBarcodeStatus('Camera not supported in this browser. Type the barcode numbers instead.');
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      barcodeStreamRef.current = stream;
      barcodeScanActiveRef.current = true;
      setShowBarcodeCamera(true);
      setBarcodeStatus('Point the camera at the barcode.');
    } catch {
      setBarcodeStatus('Could not open the camera. Type the barcode numbers instead.');
    }
  }, []);

  useEffect(() => {
    if (!showBarcodeCamera || !barcodeVideoRef.current || !barcodeStreamRef.current) return;
    const video = barcodeVideoRef.current;
    video.srcObject = barcodeStreamRef.current;
    void video.play().catch(() => {});
    // BarcodeDetector has no TypeScript types in this project yet.
    const Detector = (window as unknown as {
      BarcodeDetector?: new (options?: { formats?: string[] }) => {
        detect: (source: HTMLVideoElement) => Promise<Array<{ rawValue?: string }>>;
      };
    }).BarcodeDetector;
    if (!Detector) return;
    const detector = new Detector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] });
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      if (!barcodeScanActiveRef.current) return;
      try {
        const codes = await detector.detect(video);
        const found = codes.map((c) => normalizeBarcode(c.rawValue ?? '')).find(Boolean);
        if (found) {
          setBarcodeCode(found);
          stopBarcodeCamera();
          void lookupBarcode(found);
          return;
        }
      } catch {
        // A frame that cannot be read is normal; keep trying.
      }
      if (barcodeScanActiveRef.current) timer = setTimeout(() => void tick(), 300);
    };
    void tick();
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [showBarcodeCamera, lookupBarcode, stopBarcodeCamera]);

  // Stop the barcode camera if the page goes away mid-scan.
  useEffect(() => stopBarcodeCamera, [stopBarcodeCamera]);

  // Handle file selection. The photo is downscaled to 1024px on
  // the longest side first: a full-resolution phone photo sent as
  // base64 approaches Vercel's 4.5MB function limit, and 1024px is
  // plenty for OCR, shape detection and the AI vision calls. The
  // downscaled file is what every later step uses (preview, OCR,
  // material guess, scan), so nothing else has to change.
  const handleFileSelect = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      if (!file.type.startsWith('image/')) {
        setError('Please select an image file');
        return;
      }
      const resized = await downscaleImageFile(file);
      setSelectedFile(resized);
      setPreviewImage(URL.createObjectURL(resized));
      manualEditedRef.current.clear();
      setError(null);
      setScanFailed(false);
      setFailedScanId(null);
      // A new photo needs fresh confirmations.
      setAgeConfirmed(false);
      setPhotoConsent(false);
      setOcrText('');
        setImageCheck('');
        setMaterialGuess('');
          }
  }, []);

  // Load the signed-in user for the header menu. No redirect here:
  // the scan itself asks the user to log in when they hit Analyze.
  useEffect(() => {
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
  }, []);

  // Store stream in a ref so we can access it immediately
  const streamRef = useRef<MediaStream | null>(null);

  // Start camera
  const startCamera = useCallback(async () => {
    try {
      // Check if mediaDevices is supported
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setError('Camera not supported in this browser. Please use file upload instead.');
        return;
      }

      setCameraLoading(true);
      setError(null);

      // Try simple constraints first for maximum compatibility
      let stream: MediaStream;
      try {
        // First try with environment camera (back camera on mobile)
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false
        });
      } catch (err) {
        // Fallback to any camera
        console.log('Falling back to any camera');
        stream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false
        });
      }
      
      streamRef.current = stream;
      setShowCamera(true);
      setCameraLoading(false);
    } catch (err) {
      console.error('Camera error:', err);
      setCameraLoading(false);
      
      // Provide specific error messages
      const errorMsg = (err as Error).name;
      if (errorMsg === 'NotAllowedError' || errorMsg === 'PermissionDeniedError') {
        setError('Camera blocked. Allow access and retry.');
      } else if (errorMsg === 'NotFoundError' || errorMsg === 'DevicesNotFoundError') {
        setError('No camera found. Please use file upload instead.');
      } else if (errorMsg === 'NotReadableError' || errorMsg === 'TrackStartError') {
        setError('Camera in use. Close other apps.');
      } else {
        setError('Could not access camera: ' + (err as Error).message);
      }
    }
  }, []);

  // Capture photo from camera. The frame is drawn at most 1024px
  // on the longest side (same downscale as file uploads): a full
  // camera frame sent as base64 approaches Vercel's 4.5MB function
  // limit, and 1024px is plenty for the vision steps.
  const capturePhoto = useCallback(() => {
    if (videoRef.current) {
      const videoWidth = videoRef.current.videoWidth;
      const videoHeight = videoRef.current.videoHeight;
      const scale = Math.min(1, MAX_PHOTO_DIMENSION / Math.max(videoWidth, videoHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(videoWidth * scale);
      canvas.height = Math.round(videoHeight * scale);
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => {
          if (blob) {
            const file = new File([blob], 'capture.jpg', { type: 'image/jpeg' });
            setSelectedFile(file);
            setPreviewImage(URL.createObjectURL(file));
            manualEditedRef.current.clear();
            setScanFailed(false);
            setFailedScanId(null);
            // A new photo needs fresh confirmations.
            setAgeConfirmed(false);
            setPhotoConsent(false);
            setOcrText('');
                    setImageCheck('');
                    setMaterialGuess('');
                              setShowCamera(false);
            // Stop camera stream
            if (streamRef.current) {
              streamRef.current.getTracks().forEach(track => track.stop());
              streamRef.current = null;
            }
          }
        }, 'image/jpeg', 0.85);
      }
    }
  }, []);

  // Automatic check: runs on its own when a photo is chosen, so
  // the user never picks between steps. Best available source
  // wins, in order: printed label text, then packaging shape,
  // then a Gemini material guess. If Gemini fails, the
  // label/shape results stand as the fallback — nothing blocks
  // the user and no step has to be retried by hand.
  const [autoStatus, setAutoStatus] = useState('');
  const [isAutoRunning, setIsAutoRunning] = useState(false);
  const autoForRef = useRef<string | null>(null);
  const manualEditedRef = useRef<Set<string>>(new Set());

  const runAutoCheck = useCallback(async () => {
    if (!previewImage || !selectedFile) return;
    setIsAutoRunning(true);
    setAutoStatus('Checking your photo…');
    setMaterialGuess('');

    // The label and shape reads are local and independent, so they
    // run together; the model guess waits for the shape, because
    // the shape's best guess rides along in the guess call for the
    // vision model to confirm or correct. The guess call dominates
    // the check's ~45s, so waiting for the fast local shape step
    // costs little. Each step returns what it found (or nothing on
    // failure); the merge below trusts the printed label first,
    // then the shape, then the model guess.

    // Which automatic reads actually ran: a step that fails on the
    // network (the OCR worker fetch, the AI material guess) used to
    // fail silently to the console, so a scan could quietly lose
    // its label reading or its AI guess with no message at all. The
    // flags feed the status line at the end, in every branch — not
    // only when everything worked.
    let labelFailed = false;
    let guessFailed = false;

    // 1. Printed label text (OCR, on the device).
    const readLabel = async (): Promise<{ labelText: string; packaging: string; materials: string }> => {
      const empty = { labelText: '', packaging: '', materials: '' };
      try {
        const { createWorker } = await import('tesseract.js');
        const worker = await createWorker('eng');
        try {
          const { data } = await worker.recognize(previewImage);
          const labelText = (data.text || '').trim();
          // Show only lines that read like real words; garbled OCR
          // noise from a label-less photo never reaches the box.
          setOcrText(readableLabelLines(labelText));
          let packaging = '';
          let materials = '';
          if (labelText) {
            const lower = labelText.toLowerCase();
            const packagingWords = ['bottle', 'jar', 'can', 'box', 'bag', 'carton', 'wrapper', 'container'];
            packaging = packagingWords.find((word) => new RegExp(`\\b${word}\\b`).test(lower)) || '';
            const materialWords: Array<[RegExp, string]> = [
              [/\bpet\b|polyethylene terephthalate/, 'PET plastic'],
              [/\bhdpe\b|high-density polyethylene/, 'HDPE plastic'],
              [/\bglass\b/, 'glass'],
              [/\balumin(i)?um\b/, 'aluminum'],
              [/\bsteel\b/, 'steel'],
              [/\bcardboard\b/, 'cardboard'],
              [/\bpaper\b/, 'paper'],
              [/\bplastic\b/, 'mixed plastic'],
            ];
            const matchedMaterials = materialWords
              .filter(([pattern]) => pattern.test(lower))
              .map(([, material]) => material);
            // A specific plastic and the generic default are the same
            // claim twice: a label reading "PET plastic" used to yield
            // "PET plastic, mixed plastic", which split the
            // recyclability 50/50 and scored a PET bottle at ~63%
            // instead of 85%. Keep only the specific one.
            const specificPlastic = matchedMaterials.some(
              (m) => m === 'PET plastic' || m === 'HDPE plastic',
            );
            materials = (specificPlastic
              ? matchedMaterials.filter((m) => m !== 'mixed plastic')
              : matchedMaterials
            ).join(', ');
          }
          return { labelText, packaging, materials };
        } finally {
          await worker.terminate();
        }
      } catch (err) {
        console.error('OCR error:', err);
        labelFailed = true;
        return empty;
      }
    };

    // 2. Packaging shape (on the device). Returns the best
    // packaging-plausible label as a hypothesis for the vision
    // model — not a verdict. A clear bottle is invisible to this
    // detector — it once called one a "remote" at 84%, and a
    // "vase" at 88% — so the shape is only one of three reads, and
    // the model guess below covers the photos it cannot see. Only
    // "bottle" suggests a packaging type here, and shape alone
    // never suggests a material. The label itself is not shown:
    // it goes to the guess call, and only a label the vision
    // guess agrees with is displayed (see the merge below).
    const detectShape = async (): Promise<{ packaging: string; label: string; confidence: number }> => {
      const empty = { packaging: '', label: '', confidence: 0 };
      try {
        const tf = await import('@tensorflow/tfjs');
        await tf.ready();
        const cocoSsd = await import('@tensorflow-models/coco-ssd');
        const model = await cocoSsd.load();
        try {
          const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const image = new Image();
            image.onload = () => resolve(image);
            image.onerror = () => reject(new Error('Could not load image'));
            image.src = previewImage;
          });
          const PACKAGING_SHAPES = new Set(['bottle', 'cup', 'bowl', 'wine glass', 'vase']);
          const predictions = (await model.detect(img))
            .filter((pred) => pred.score >= 0.5 && PACKAGING_SHAPES.has(pred.class))
            .sort((a, b) => b.score - a.score);
          if (predictions.length === 0) return empty;
          const top = predictions[0];
          return {
            packaging: predictions.some((pred) => pred.class === 'bottle') ? 'bottle' : '',
            label: top.class,
            confidence: top.score,
          };
        } finally {
          model.dispose();
        }
      } catch (err) {
        console.error('Image check error:', err);
        return empty;
      }
    };

    // 3. Model guess (Gemini, Groq on failure). It runs on every
    // photo now, not only when the material is unknown: it is also
    // the packaging detector for clear items the shape model cannot
    // see. The shape's best guess rides along in the call, so the
    // vision model can confirm or correct it on this first call
    // instead of the shape label being trusted on its own. On
    // failure the label/shape results above are the fallback, so
    // the user is not left with nothing.
    const guessMaterial = async (shapeGuess: { label: string; confidence: number } | null = null): Promise<{ material: string; packaging: string; condition: string | null } | null> => {
      try {
        const base64Image = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(reader.result as string);
          reader.onerror = () => reject(new Error('Could not read image'));
          reader.readAsDataURL(selectedFile);
        });
        const response = await authedFetch('/api/material-guess', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            image: base64Image,
            ...(shapeGuess ? { shape_guess: shapeGuess } : {}),
          }),
        });
        const result = await readApiJson(response);
        if (!response.ok) {
          // A dead guest session: the account behind the stored
          // token is gone, so the guess 401s. Surface the recovery
          // now, before Analyze fails the same way — the form just
          // stays unfilled until the user continues as a guest.
          if (response.status === 401) {
            setSessionExpired(true);
            setError('Your guest session ended. Continue as a guest below — your photo is still here.');
          }
          throw new Error(result.error || 'The AI could not guess the material.');
        }
        if (result.condition) setMaterialCondition(result.condition);
        if (!result.material && !result.packaging) return null;
        return { material: result.material || '', packaging: result.packaging || '', condition: result.condition || null };
      } catch (err) {
        console.error('Gemini guess error:', err);
        guessFailed = true;
        return null;
      }
    };

    // The label and shape reads run together; the guess waits for
    // the shape so the shape's best guess can ride along in the
    // call for the vision model to confirm or correct.
    const [labelSettled, shapeSettled] = await Promise.allSettled([
      readLabel(),
      detectShape(),
    ]);
    const label = labelSettled.status === 'fulfilled' ? labelSettled.value : { labelText: '', packaging: '', materials: '' };
    const shape = shapeSettled.status === 'fulfilled' ? shapeSettled.value : { packaging: '', label: '', confidence: 0 };
    // Skip the AI guess when the printed label (or the user's own
    // typing) already fills packaging and materials: the guess
    // would only confirm what the form already has, and every
    // skipped call saves free-tier quota for the scan itself.
    const guessNeeded = !(packagingType || label.packaging) || !(materialsText || label.materials);
    const guess = guessNeeded
      ? await guessMaterial(shape.label ? { label: shape.label, confidence: shape.confidence } : null)
      : null;

    // Merge: a value already typed wins, then the printed label,
    // then the shape, then the guess.
    let localPackaging = packagingType;
    let localMaterials = materialsText;
    let localProduct = productName;
    const labelText = label.labelText;
    const sources: string[] = [];
    if (!localPackaging) {
      if (label.packaging) {
        localPackaging = label.packaging;
        sources.push('the label');
      } else if (shape.packaging) {
        localPackaging = shape.packaging;
        sources.push('the shape');
      } else if (guess?.packaging) {
        localPackaging = guess.packaging;
        sources.push('the AI');
      }
    }
    if (!localMaterials) {
      if (label.materials) {
        localMaterials = label.materials;
        if (!sources.includes('the label')) sources.push('the label');
      } else if (guess?.material) {
        localMaterials = guess.material;
        setMaterialGuess(guess.material);
        if (!sources.includes('the AI')) sources.push('the AI');
      }
    }
    // A product name is needed for the scan to skip AI vision, so
    // fall back to the label's first word-like line — but only if it
    // looks like real words. Garbled OCR noise (e.g. "5 - a" from a
    // watermark) must never become the product name. And never
    // invent one from the packaging type: "Bottle" as a product
    // name sent the scan down the manual path, so AI vision — the
    // only step that could read a real brand name — never ran, and
    // the results page then claimed the details were "entered
    // manually". Leave it blank instead: the scan goes through
    // vision, which honestly returns "Unknown" when nothing can
    // be read.
    if (!localProduct) {
      localProduct = pickProductNameFromLabel(labelText);
    }
    // The shape label is shown only when the vision guess agrees
    // with it: the detector's claim was put to the AI in the same
    // guess call, and the AI's packaging answer is the verdict. A
    // label the AI did not confirm is not shown — and it is not
    // asked of the user either.
    if (guess?.packaging && shape.label && guess.packaging.toLowerCase() === shape.label.toLowerCase()) {
      setImageCheck(`${shape.label} (${Math.round(shape.confidence * 100)}%)`);
    }
    // Manual edits win: only fill in fields the user has not
    // typed in themselves while the check was running.
    if (!manualEditedRef.current.has('packaging')) setPackagingType(localPackaging);
    if (!manualEditedRef.current.has('materials')) setMaterialsText(localMaterials);
    if (!manualEditedRef.current.has('product')) setProductName(localProduct);

    // A step that failed on the network is named in the status line
    // in every branch: the scan still uses whatever the other steps
    // found, but the user is told a read did not run instead of
    // silently getting a thinner result.
    const failedSteps: string[] = [];
    if (labelFailed) failedSteps.push('label reading');
    if (guessFailed) failedSteps.push('the AI material guess');
    const failedNote = failedSteps.length
      ? ` Couldn't load: ${failedSteps.join(' and ')}.`
      : '';

    if (localPackaging && localMaterials) {
      setAutoStatus(
        (sources.length ? `Filled in automatically from ${sources.join(' and ')}. ` : 'Filled in automatically. ') + 'Check them below and correct anything wrong.' +
        failedNote +
        (!localProduct ? ' The product name will be read by AI vision when you tap Analyze.' : ''),
      );
    } else if (localPackaging) {
      setAutoStatus(`Packaging found automatically. Add the material below if you know it.${failedNote}`);
    } else if (localMaterials) {
      setAutoStatus(`Material guessed automatically. Add the packaging type below if you know it.${failedNote}`);
    } else {
      setAutoStatus(`Could not read the photo automatically. Enter the details below.${failedNote}`);
    }
    setIsAutoRunning(false);
  }, [previewImage, selectedFile, packagingType, materialsText, productName]);

  // Run the automatic check once per photo, once the user has
  // confirmed — not on photo selection. The material guess sends
  // the photo to the server, so it must wait for the same
  // acknowledgment that enables Analyze; until then the preview
  // stays local and no photo is uploaded.
  useEffect(() => {
    if (previewImage && selectedFile && consentReady && autoForRef.current !== previewImage) {
      autoForRef.current = previewImage;
      runAutoCheck();
    }
  }, [previewImage, selectedFile, consentReady, runAutoCheck]);

  // Submit scan
  const handleScan = useCallback(async (confirmedDetails?: ScanDetailFields) => {
    if (!selectedFile) {
      setError('Please select or capture an image first');
      return;
    }

    // With free vision wired in (Gemini, then Groq), a scan with an
    // empty product name or packaging type is no longer blocked here:
    // the server tries the free vision step first and only fails with
    // a plain message if both free options fail.
    setIsScanning(true);
    setError(null);
    setScanStep(null);
    setDetailMismatch(null);
    setScanFailed(false);
    setFailedScanId(null);

    // The scan route runs at most 60s (maxDuration): time the
    // client out first, at 55s, so a slow analysis becomes a plain
    // retry message instead of a hanging spinner or a platform
    // error page. The photo stays selected either way.
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 55_000);

    try {
      // The caller must be signed in (Google or guest) — the token
      // goes out in the header via authedFetch below.
      const identity = await getCurrentIdentity();
      if (!identity) {
        setSessionExpired(true);
        throw new Error('Your session ended.');
      }

      // Convert file to base64 for the API
      const reader = new FileReader();
      const base64Promise = new Promise<string>((resolve) => {
        reader.onloadend = () => {
          const base64 = reader.result as string;
          resolve(base64);
        };
      });
      reader.readAsDataURL(selectedFile);
      const base64Image = await base64Promise;

      // Call the scan API. The session token goes in the header — the
      // user id and profile fields are never sent in the body anymore;
      // the server takes the identity from the validated token.
      // Automatic readings are hints, not user-confirmed details:
      // only fields the user actually edited travel as manual
      // details (those skip vision and get detail-checked).
      // Auto-filled fields travel as hints the vision read can
      // override — sending them as manual made the recheck reject
      // a carton for disagreeing with its own auto-read "Bottle".
      const details = buildScanDetailsPayload(
        confirmedDetails ?? {
          productName,
          packagingType,
          materials: materialsText.split(',').map((m) => m.trim()).filter(Boolean),
          labelText: hasReadableLabelText(ocrText) ? ocrText.trim() : '',
        },
        confirmedDetails
          ? new Set(['product', 'packaging', 'materials'])
          : manualEditedRef.current,
      );
      const response = await authedFetch('/api/scan', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify({
          image: base64Image,
          materials: details.manual.materials,
          ...(details.manual.product_name
            ? { product_name: details.manual.product_name }
            : {}),
          ...(details.manual.packaging_type
            ? { packaging_type: details.manual.packaging_type }
            : {}),
          hints: details.hints,
          ...(materialCondition ? { material_condition: materialCondition } : {}),
          ...(packagingSize ? { packaging_size: packagingSize } : {}),
        }),
      });

      // The scan streams: step events while it runs, then the
      // answer as the final event. Early failures (bad image, caps)
      // still come back as plain JSON. Either way the code below
      // sees the same { ok, result } pair.
      let ok: boolean;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let result: any;
      if (response.headers.get('content-type')?.includes('text/event-stream')) {
        const streamed = await readScanStream(response, (step) => setScanStep(step));
        ok = streamed.status >= 200 && streamed.status < 300;
        result = streamed.body;
      } else {
        ok = response.ok;
        result = await readApiJson(response);
      }

      if (!ok) {
        // A dead session: the token was rejected (a guest account
        // deleted by sign-out or the 7-day sweep). Retrying the
        // scan just 401s again — the error box below offers a
        // fresh guest session instead, with the photo still here.
        if (response.status === 401) {
          setSessionExpired(true);
          throw new Error('Your session ended.');
        }
        // Confident detail mismatch: stay on the photo with the
        // details form, and show what the AI actually sees so the
        // user can correct the details or retake the photo.
        if (result.mismatch) {
          setDetailMismatch({
            message: result.error || 'These details don\'t seem to match the photo.',
            observed: result.observed || '',
            reason: result.reason || '',
          });
          setIsScanning(false);
          return;
        }
        // A server-side failure is recorded in History: keep its id
        // so the error box below can link to it.
        if (typeof result.failedScanId === 'string' && result.failedScanId) {
          setFailedScanId(result.failedScanId);
        }
        throw new Error(result.error || (result.errors ? result.errors.join('; ') : 'Scan failed'));
      }

      // Navigate to results page with scan data. Pass the save
      // diagnostic through when the scan was not saved, so the results
      // page can show the real database error instead of a false
      // "saved" impression. Also pass the photo-upload failure
      // through, so the results page can warn that the photo will
      // not show in History instead of silently showing a placeholder.
      // And pass a low-confidence detail warning through the same way.
      // A degraded save (saved, but some fields could not be
      // stored yet) rides as saveWarning, distinct from saveError.
      const queryParams = new URLSearchParams({
        scanId: result.scanId || '',
        // Saved scans are fetched by scanId with ownership check;
        // data rides only for unsaved temp_ scans (no server row).
        ...(String(result.scanId || '').startsWith('temp_')
          ? { data: JSON.stringify(result.data) }
          : {}),
        ...(result.saveError ? {
          saveError: result.saveError,
          version: result.version || '',
          scanSaved: String(result.scanSaved ?? false),
        } : {}),
        ...(result.saveWarning ? {
          saveWarning: result.saveWarning,
        } : {}),
        ...(result.imageUploadError ? {
          imageUploadError: result.imageUploadError,
        } : {}),
        ...(result.detailWarning ? {
          detailWarning: result.detailWarning,
        } : {}),
        ...(result.visionFallback ? {
          visionFallback: result.visionFallback,
        } : {}),
        // A scan can succeed with parts failed (research or DIY):
        // the errors used to be dropped here, so the results page
        // showed the partial figures as a full success.
        ...(result.errors && result.errors.length > 0 ? {
          errors: JSON.stringify(result.errors),
        } : {}),
      });
      
      router.push(`/results?${queryParams.toString()}`);
    } catch (err) {
      // A timeout is a plain retry message, not a technical error:
      // the photo is still here and nothing was lost.
      if ((err as Error).name === 'AbortError') {
        setError('The analysis took too long — your photo is still here. Try again.');
      } else if (err instanceof TypeError) {
        // The request never reached the server (offline, or the
        // connection dropped mid-scan): the browser's own words for
        // that are "Failed to fetch", which says nothing useful.
        setError("We couldn't connect. Your photo is still here. Try again.");
      } else {
        setError((err as Error).message);
      }
      setScanFailed(true);
      setIsScanning(false);
    } finally {
      clearTimeout(timeoutId);
    }
  }, [selectedFile, router, productName, packagingType, materialsText, ocrText, materialCondition, packagingSize]);

  // One-tap manual recovery: confirm the details already on the
  // form and re-run without vision. The user can still edit the
  // fields below first; confirming makes them manual details.
  const fallbackDetails = manualFallbackDetails({
    productName,
    packagingType,
    materials: materialsText.split(',').map((m) => m.trim()).filter(Boolean),
    labelText: hasReadableLabelText(ocrText) ? ocrText.trim() : '',
  });
  const visionFailed = Boolean(
    error && /vision is unavailable|both failed/i.test(error),
  );
  const handleManualFallback = useCallback(() => {
    if (!fallbackDetails) return;
    manualEditedRef.current = new Set(['product', 'packaging', 'materials']);
    setProductName(fallbackDetails.productName);
    void handleScan(fallbackDetails);
  }, [fallbackDetails, handleScan]);

  // Recovery for a dead session: start a fresh guest session in
  // place, keeping the name the guest already had, then re-run the
  // auto-check so the form pre-fills again. The photo never left
  // the page — the session lives outside the page state, and the
  // new token is picked up by the next authed call without a reload.
  // The user then taps Analyze as normal.
  const handleContinueAsGuest = useCallback(async () => {
    setIsRecovering(true);
    setError(null);
    try {
      const staleName = readAnonSession()?.name || 'Guest';
      await createGuestSession(staleName);
      setSessionExpired(false);
      setScanFailed(false);
      await runAutoCheck();
    } catch (err) {
      setError((err as Error).message || 'Could not start a guest session');
    } finally {
      setIsRecovering(false);
    }
  }, [runAutoCheck]);

  // Reset selection
  const handleReset = useCallback(() => {
    setPreviewImage(null);
    setSelectedFile(null);
    setError(null);
    setScanFailed(false);
    setFailedScanId(null);
    setAgeConfirmed(false);
    setPhotoConsent(false);
    setDetailMismatch(null);
    setProductName('');
    setPackagingType('');
    setMaterialsText('');
    setBarcodeCode('');
    setBarcodeStatus('');
    setBarcodeFound(false);
    setOcrText('');
    setImageCheck('');
    setMaterialGuess('');
      setAutoStatus('');
    setIsAutoRunning(false);
    autoForRef.current = null;
    manualEditedRef.current.clear();
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, []);

  // Handle video stream attachment when camera is shown
  useEffect(() => {
    if (showCamera && videoRef.current && streamRef.current) {
      // Attach stream to video element
      videoRef.current.srcObject = streamRef.current;
      
      // Play the video
      videoRef.current.play().catch(err => {
        console.error('Video play failed:', err);
      });
    }
  }, [showCamera]);

  // Cleanup camera on unmount
  useEffect(() => {
    return () => {
      // Stop all tracks when component unmounts
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(track => track.stop());
        streamRef.current = null;
      }
    };
  }, []);

  return (
    <div className="min-h-screen bg-gradient-to-br from-green-50 to-emerald-100">
      {/* Header: back arrow + page title on the left, signed-in user
          on the right. The title lives here now, not in the body. */}
      <header className="bg-white shadow-sm">
        <div className="max-w-md mx-auto px-4 py-4 flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <button
              onClick={() => router.push('/dashboard')}
              aria-label="Back to dashboard"
              className="p-2 text-gray-700 hover:text-gray-900 hover:bg-gray-100 rounded-lg transition-colors"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
              </svg>
            </button>
            <h1 className="font-bold text-gray-900 text-base">Scan Product Packaging</h1>
          </div>
          <UserMenu
            user={headerUser}
            onNameChange={(name) => setHeaderUser((prev) => (prev ? { ...prev, name } : prev))}
            onAvatarChange={(avatar, hasCustomAvatar) => setHeaderUser((prev) => (prev ? { ...prev, avatar, hasCustomAvatar } : prev))}
          />
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-md mx-auto px-4 py-8">
        {isScanning ? (
          // Loading State — the photo stays visible while the
          // analysis runs, so a wait never feels like the upload
          // vanished.
          <div className="bg-white rounded-2xl shadow-lg p-8 text-center">
            {previewImage && (
              <img
                src={previewImage}
                alt="Your photo"
                className="w-32 h-32 object-cover rounded-xl mx-auto mb-4"
              />
            )}
            <div className="w-20 h-20 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-6 animate-pulse">
              <svg className="w-10 h-10 text-green-500 animate-spin" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
              </svg>
            </div>
            <h2 className="text-xl font-bold text-gray-900 mb-2">Analyzing your product...</h2>
            <p className="text-gray-600">{scanStep ? SCAN_STEP_MESSAGES[scanStep] : 'Our AI agents are examining the packaging materials.'}</p>
          </div>
        ) : showCamera ? (
          // Camera View
          <div className="bg-black rounded-2xl overflow-hidden shadow-lg">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              controls={false}
              className="w-full aspect-[3/4] object-cover"
              style={{ transform: 'scaleX(1)' }}
            />
            <div className="p-4 flex justify-center space-x-4 bg-gray-900">
              <button
                onClick={capturePhoto}
                className="w-16 h-16 bg-white rounded-full border-4 border-gray-300 flex items-center justify-center hover:bg-gray-100 transition-colors"
              >
                <div className="w-12 h-12 bg-green-500 rounded-full"></div>
              </button>
              <button
                onClick={() => {
                  if (streamRef.current) {
                    streamRef.current.getTracks().forEach(track => track.stop());
                    streamRef.current = null;
                  }
                  setShowCamera(false);
                }}
                className="px-4 py-2 text-white hover:text-gray-300 transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : previewImage ? (
          // Preview State
          <div className="bg-white rounded-2xl shadow-lg overflow-hidden">
            <img
              src={previewImage}
              alt="Preview"
              className="w-full aspect-square object-cover"
            />
            <div className="p-4 space-y-3">
              {error && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-lg">
                  <p className="text-sm text-red-600">{error}</p>
                  {sessionExpired ? (
                    <>
                      <button
                        type="button"
                        onClick={handleContinueAsGuest}
                        disabled={isRecovering}
                        className={`${primaryButtonClass} mt-2 w-full justify-center`}
                      >
                        {isRecovering ? 'Starting a guest session…' : 'Continue as a guest'}
                      </button>
                      <button
                        type="button"
                        onClick={() => router.push('/login')}
                        className="mt-2 w-full text-sm font-semibold text-red-600 underline"
                      >
                        Sign in instead
                      </button>
                    </>
                  ) : (
                    <>
                      {scanFailed && visionFailed && fallbackDetails && (
                        <>
                          <p className="mt-2 text-sm text-red-700">
                            Continue with these details instead: {fallbackDetails.productName} · {fallbackDetails.packagingType}
                            {fallbackDetails.materials.length > 0
                              ? ` · ${fallbackDetails.materials.join(', ')}`
                              : ''}
                            . You can edit them below first if anything is wrong.
                          </p>
                          <button
                            type="button"
                            onClick={handleManualFallback}
                            className={`${primaryButtonClass} mt-2 w-full justify-center`}
                          >
                            Continue with these details
                          </button>
                        </>
                      )}
                      {scanFailed && (
                        <button
                          type="button"
                          onClick={() => void handleScan()}
                          className={`${primaryButtonClass} mt-2 w-full justify-center`}
                        >
                          {retryIcon}
                          Try again
                        </button>
                      )}
                      {failedScanId && (
                        <button
                          type="button"
                          onClick={() => router.push('/history')}
                          className="mt-2 w-full text-sm font-semibold text-red-600 underline"
                        >
                          This attempt is saved in your History — view it there
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
              {detailMismatch && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg">
                  <p className="text-sm font-semibold text-amber-800">Details don&apos;t match the photo.</p>
                  <p className="text-sm text-amber-700 mt-1">{detailMismatch.message}</p>
                  <div className="flex space-x-2 mt-3">
                    <button
                      onClick={() => setDetailMismatch(null)}
                      className="flex-1 bg-white border border-amber-300 text-amber-800 text-sm font-medium py-2 px-3 rounded-lg"
                    >
                      Edit details
                    </button>
                    <button
                      onClick={handleReset}
                      className="flex-1 bg-amber-600 hover:bg-amber-700 text-white text-sm font-medium py-2 px-3 rounded-lg"
                    >
                      Retake photo
                    </button>
                  </div>
                </div>
              )}
              <div className="space-y-3 border border-gray-200 rounded-xl p-3">
                <p className="text-sm font-semibold text-gray-900">Photo details</p>
                {isAutoRunning && (
                  <p className="text-xs text-gray-700">Checking your photo…</p>
                )}
                {!isAutoRunning && autoStatus && (
                  <p className="text-xs text-gray-700">{autoStatus}</p>
                )}
                {previewImage && !isAutoRunning && !autoStatus && !consentReady && (
                  <p className="text-xs text-gray-700">Check the boxes to start. Nothing uploads yet.</p>
                )}
                {ocrText && (
                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-gray-700">Text found on the image (you can edit it)</p>
                    <textarea
                      value={ocrText}
                      onChange={(e) => setOcrText(e.target.value)}
                      rows={4}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm text-gray-900"
                    />
                  </div>
                )}
                {imageCheck && (
                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-gray-700">Objects found in the image</p>
                    <p className="text-sm text-gray-700">{imageCheck}</p>
                  </div>
                )}
                {materialGuess && (
                  <p className="text-sm text-gray-700">Material guess: <span className="font-semibold">{materialGuess}</span></p>
                )}
              </div>
              <div className="space-y-3 border border-gray-200 rounded-xl p-3">
                <p className="text-sm font-semibold text-gray-900">Check or edit the details</p>
                <div>
                  <label htmlFor="product-name" className="block text-xs font-semibold text-gray-700 mb-1">Product name</label>
                  <input
                    id="product-name"
                    type="text"
                    value={productName}
                    onChange={(e) => { manualEditedRef.current.add('product'); setProductName(e.target.value); setDetailMismatch(null); }}
                    placeholder="Product name, e.g. Water bottle"
                    className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm text-gray-900 placeholder:text-gray-600"
                  />
                </div>
                <div>
                  <label htmlFor="packaging-type" className="block text-xs font-semibold text-gray-700 mb-1">Packaging type</label>
                  <select
                    id="packaging-type"
                    value={packagingType}
                    onChange={(e) => { manualEditedRef.current.add('packaging'); setPackagingType(e.target.value); setDetailMismatch(null); }}
                    className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white text-gray-900"
                  >
                    <option value="">Packaging type</option>
                    <option value="bottle">Bottle</option>
                    <option value="box">Box</option>
                    <option value="bag">Bag</option>
                    <option value="jar">Jar</option>
                    <option value="can">Can</option>
                    <option value="wrapper">Wrapper</option>
                    <option value="container">Container</option>
                    <option value="carton">Carton</option>
                </select>
                </div>
                <div>
                  <label htmlFor="materials" className="block text-xs font-semibold text-gray-700 mb-1">Materials</label>
                  <input
                    id="materials"
                    type="text"
                    value={materialsText}
                    onChange={(e) => { manualEditedRef.current.add('materials'); setMaterialsText(e.target.value); setDetailMismatch(null); }}
                    placeholder="Materials, comma separated, e.g. plastic, paper"
                    className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm text-gray-900 placeholder:text-gray-600"
                  />
                </div>
                <div>
                  <label htmlFor="packaging-size" className="block text-xs font-semibold text-gray-700 mb-1">Size (optional)</label>
                  <select
                    id="packaging-size"
                    value={packagingSize}
                    onChange={(e) => setPackagingSize(e.target.value)}
                    className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white text-gray-900"
                  >
                    <option value="">Size not given</option>
                    <option value="small">Small</option>
                    <option value="standard">Standard</option>
                    <option value="large">Large</option>
                  </select>
                  <p className="text-xs text-gray-700 mt-1">Helps estimate the weight. You can correct the weight later.</p>
                </div>
                <p className="text-xs text-gray-700">Name + packaging filled: skips AI vision.</p>
              </div>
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
                    I understand this photo will be stored privately and sent to Google Gemini and
                    Groq to run the scan. Please avoid photos showing people, personal information,
                    or the inside of your home.
                  </span>
                </label>
              </div>
              <button
                onClick={() => void handleScan()}
                disabled={!photoConsent || (isGuest !== false && !ageConfirmed)}
                className="w-full bg-gradient-to-r from-green-700 to-emerald-700 hover:from-green-700 hover:to-emerald-800 text-white font-semibold py-3 px-4 rounded-xl transition-all duration-200 shadow-md hover:shadow-lg disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Analyze Product
              </button>
              <button
                onClick={handleReset}
                className="w-full bg-gray-100 hover:bg-gray-200 text-gray-700 font-medium py-3 px-4 rounded-xl transition-colors"
              >
                Take Another Photo
              </button>
            </div>
          </div>
        ) : (
          // Initial State
          <div className="space-y-6">
            <div className="text-center">
              <p className="text-gray-600">Take a photo of any product to get upcycling ideas</p>
            </div>

            {error && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg">
                <p className="text-sm text-red-600">{error}</p>
              </div>
            )}

            {/* Camera Button */}
            <button
              onClick={startCamera}
              disabled={cameraLoading}
              className="w-full bg-gradient-to-r from-green-700 to-emerald-700 hover:from-green-700 hover:to-emerald-800 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold py-4 px-6 rounded-2xl transition-all duration-200 shadow-md hover:shadow-lg flex items-center justify-center space-x-3"
            >
              {cameraLoading ? (
                <>
                  <svg className="animate-spin w-6 h-6" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                  </svg>
                  <span>Opening Camera...</span>
                </>
              ) : (
                <>
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
                  </svg>
                  <span>Open Camera</span>
                </>
              )}
            </button>

            {/* Upload Button */}
            <button
              onClick={() => fileInputRef.current?.click()}
              className="w-full bg-white border-2 border-gray-200 hover:border-green-400 text-gray-700 font-semibold py-4 px-6 rounded-2xl transition-all duration-200 flex items-center justify-center space-x-3"
            >
              <svg className="w-6 h-6 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
              <span>Upload from Gallery</span>
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleFileSelect}
              className="hidden"
            />

            {/* Barcode option: fills the details from Open Food
                Facts, then the photo scan runs as normal. */}
            <div className="space-y-3 border border-gray-200 rounded-xl bg-white p-3">
              <p className="text-sm font-semibold text-gray-900">Have a barcode?</p>
              <p className="text-xs text-gray-700">Type or scan the barcode to fill in the details. You can check and edit them before scanning.</p>
              {showBarcodeCamera ? (
                <div className="bg-black rounded-xl overflow-hidden">
                  <video
                    ref={barcodeVideoRef}
                    autoPlay
                    playsInline
                    muted
                    controls={false}
                    className="w-full aspect-[4/3] object-cover"
                  />
                  <div className="p-3 flex justify-center bg-gray-900">
                    <button
                      type="button"
                      onClick={stopBarcodeCamera}
                      className="px-4 py-2 text-white hover:text-gray-300 transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                barcodeCameraSupported && (
                  <button
                    type="button"
                    onClick={() => void startBarcodeCamera()}
                    className="w-full bg-white border-2 border-gray-200 hover:border-green-400 text-gray-700 font-semibold py-3 px-4 rounded-xl transition-all duration-200"
                  >
                    Scan barcode with camera
                  </button>
                )
              )}
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void lookupBarcode(barcodeCode);
                }}
              >
                <label htmlFor="barcode-code" className="sr-only">Barcode numbers</label>
                <input
                  id="barcode-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  value={barcodeCode}
                  onChange={(e) => setBarcodeCode(e.target.value)}
                  placeholder="Barcode numbers, e.g. 3017624010701"
                  className="min-w-0 flex-1 border border-gray-300 rounded-lg px-3 py-2 text-sm text-gray-900 placeholder:text-gray-600"
                />
                <button
                  type="submit"
                  disabled={isBarcodeLookup || barcodeCode.trim() === ''}
                  className="shrink-0 rounded-xl bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800 transition-colors disabled:opacity-50"
                >
                  {isBarcodeLookup ? 'Looking up…' : 'Look up'}
                </button>
              </form>
              {barcodeStatus && (
                <p className="text-xs text-gray-700" role="status">{barcodeStatus}</p>
              )}
              {barcodeFound && (
                <div className="space-y-3 border-t border-gray-200 pt-3">
                  <div>
                    <label htmlFor="barcode-product-name" className="block text-xs font-semibold text-gray-700 mb-1">Product name</label>
                    <input
                      id="barcode-product-name"
                      type="text"
                      value={productName}
                      onChange={(e) => { manualEditedRef.current.add('product'); setProductName(e.target.value); }}
                      placeholder="Product name, e.g. Water bottle"
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm text-gray-900 placeholder:text-gray-600"
                    />
                  </div>
                  <div>
                    <label htmlFor="barcode-packaging-type" className="block text-xs font-semibold text-gray-700 mb-1">Packaging type</label>
                    <select
                      id="barcode-packaging-type"
                      value={packagingType}
                      onChange={(e) => { manualEditedRef.current.add('packaging'); setPackagingType(e.target.value); }}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white text-gray-900"
                    >
                      <option value="">Packaging type</option>
                      <option value="bottle">Bottle</option>
                      <option value="box">Box</option>
                      <option value="bag">Bag</option>
                      <option value="jar">Jar</option>
                      <option value="can">Can</option>
                      <option value="wrapper">Wrapper</option>
                      <option value="container">Container</option>
                      <option value="carton">Carton</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="barcode-materials" className="block text-xs font-semibold text-gray-700 mb-1">Materials</label>
                    <input
                      id="barcode-materials"
                      type="text"
                      value={materialsText}
                      onChange={(e) => { manualEditedRef.current.add('materials'); setMaterialsText(e.target.value); }}
                      placeholder="Materials, comma separated, e.g. plastic, paper"
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm text-gray-900 placeholder:text-gray-600"
                    />
                  </div>
                  <p className="text-xs text-gray-700">Now take or upload a photo above to finish the scan. Details from Open Food Facts.</p>
                </div>
              )}
            </div>

            {/* Photo privacy disclaimer */}
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3">
              <p className="text-xs text-amber-800">
                Photo privacy: your photos are stored privately and are only shown inside the app. Your profile photo is visible on the leaderboard. Please avoid photos showing people, personal information, or the inside of your home.
              </p>
            </div>

            {/* Tips */}
            <div className="bg-blue-50 rounded-xl p-4">
              <h2 className="font-semibold text-blue-900 mb-2 flex items-center">
                <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                Tips for best results
              </h2>
              <ul className="text-sm text-blue-800 space-y-1">
                <li>• Ensure good lighting</li>
                <li>• Capture the entire packaging</li>
                <li>• Include any recycling labels</li>
                <li>• Keep the image in focus</li>
              </ul>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
