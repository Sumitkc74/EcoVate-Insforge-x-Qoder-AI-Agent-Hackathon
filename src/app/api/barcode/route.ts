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
 */

import { NextRequest, NextResponse } from 'next/server';
import { mapOpenFoodFactsProduct, normalizeBarcode } from '@/lib/barcode';

const OFF_FIELDS =
  'product_name,product_name_en,brands,packaging,packaging_tags,packaging_text_en,packagings';

export async function GET(request: NextRequest) {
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
