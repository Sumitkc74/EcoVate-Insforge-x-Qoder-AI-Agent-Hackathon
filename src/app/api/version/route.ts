import { NextResponse } from 'next/server';

/**
 * GET /api/version — deployed commit for eval provenance.
 * Vercel injects VERCEL_GIT_COMMIT_SHA at build time; local/dev
 * returns null rather than inventing a hash. Benchmark runners
 * record this in their run-record sidecar (eval/check-thresholds
 * provenance.deployedCommit).
 */
export async function GET() {
  const sha = process.env.VERCEL_GIT_COMMIT_SHA || null;
  return NextResponse.json({
    success: true,
    commit: sha && /^[0-9a-f]{40}$/i.test(sha) ? sha.toLowerCase() : null,
    env: process.env.VERCEL_ENV || 'local',
  });
}
