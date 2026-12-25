/**
 * GET /api/barcode?code=<8-14 digits>
 *
 * Looks a barcode up in Open Food Facts and returns scan-form
 * hints (product name, packaging type, material hints). Reads
 * there are free and need no API key; they ask for a descriptive
 * User-Agent and one call per real user scan, which is exactly
 * this route's shape — a lookup only happens when the user taps
 * Look up or a barcode is read by their camera.
 *
 * The hints are crowd-sourced and often incomplete, so fields
 * Open Food Facts does not know come back blank. Nothing is
 * saved and no scan is started here; the scan page shows the
 * hints for the user to check and edit.
 *
 * Rate limited: this route is unauthenticated and proxies a
 * third party, so one source gets 30 lookups/minute and the
 * app serves at most 300/minute. The counters are durable and
 * shared across instances (lib/durable-rate-limit.ts, SQL in
 * supabase/migrations/0009_durable_rate_limit.sql; the client
 * IP is hashed before it reaches the database). Until that SQL
 * runs — or on any DB error — the per-instance in-memory brake
 * (lib/rate-limit.ts) decides instead: degraded, never
 * unlimited. Repeat lookups are also edge-cached below, so
 * normal use never approaches either bound.
 */

import { NextRequest, NextResponse } from 'next/server';
import { mapOpenFoodFactsProduct, normalizeBarcode } from '@/lib/barcode';
import { SlidingWindowRateLimiter, clientIpFromHeaders } from '@/lib/rate-limit';
import { checkDurableRateLimit } from '@/lib/durable-rate-limit';

const perIpLimiter = new SlidingWindowRateLimiter(30, 60_000);
const globalLimiter = new SlidingWindowRateLimiter(300, 60_000);

const OFF_FIELDS =
  'product_name,product_name_en,brands,packaging,packaging_tags,packaging_text_en,packagings';

export async function GET(request: NextRequest) {
  // Count every request, valid code or not: probing with junk
  // codes must not be cheaper than real lookups.
  const ip = clientIpFromHeaders(request.headers);
  const perIp = await checkDurableRateLimit({
    key: `barcode:ip:${ip}`,
    limit: 30,
    windowSeconds: 60,
    fallback: () => perIpLimiter.check(ip),
  });
  const global = perIp.allowed
    ? await checkDurableRateLimit({
        key: 'barcode:global',
        limit: 300,
        windowSeconds: 60,
        fallback: () => globalLimiter.check('barcode'),
      })
    : perIp;
  if (!perIp.allowed || !global.allowed) {
    const retryAfter = Math.max(perIp.retryAfterSeconds, global.retryAfterSeconds);
    return NextResponse.json(
      { success: false, error: 'Too many barcode lookups. Wait a minute and try again, or enter the details yourself.' },
      { status: 429, headers: { 'Retry-After': String(retryAfter), 'Cache-Control': 'no-store' } },
    );
  }
  const code = normalizeBarcode(request.nextUrl.searchParams.get('code') ?? '');
  if (!code) {
    return NextResponse.json(
      { success: false, error: 'Enter the barcode numbers (8 to 14 digits).' },
      { status: 400 },
    );
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(
      `https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=${OFF_FIELDS}`,
      {
        signal: controller.signal,
        headers: {
          'User-Agent': 'EcoVate/1.0 (https://ecovate.sumitkc74.com.np)',
          Accept: 'application/json',
        },
        // Product records change rarely; let the platform cache
        // repeat lookups instead of spending Open Food Facts
        // quota on the same barcode.
        next: { revalidate: 86_400 },
      },
    );
    if (!response.ok) {
      return NextResponse.json(
        { success: false, error: 'The barcode lookup is not available right now. You can still enter the details yourself.' },
        { status: 502 },
      );
    }
    const payload: unknown = await response.json().catch(() => null);
    const hints = mapOpenFoodFactsProduct(payload, code);
    if (!hints) {
      return NextResponse.json(
        {
          success: false,
          found: false,
          error: 'That barcode was not found. You can still enter the details yourself.',
        },
        {
          status: 404,
          headers: { 'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400' },
        },
      );
    }
    return NextResponse.json(
      { success: true, found: true, ...hints },
      {
        headers: { 'Cache-Control': 'public, s-maxage=86400, stale-while-revalidate=604800' },
      },
    );
  } catch {
    return NextResponse.json(
      { success: false, error: 'The barcode lookup took too long. You can still enter the details yourself.' },
      { status: 502 },
    );
  } finally {
    clearTimeout(timeoutId);
  }
}
