/**
 * POST /api/alerts/test — owner-only test alert.
 * Same X-Backup-Token auth as /api/backup.
 */
import { NextRequest, NextResponse } from 'next/server';
import { backupTokenMatches } from '@/lib/backup/backup-auth';
import { deliverTestAlert } from '@/lib/alerts';

export const runtime = 'edge';

export async function POST(request: NextRequest) {
  if (!backupTokenMatches(request.headers.get('x-backup-token'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const result = await deliverTestAlert();
  return NextResponse.json(result, { status: result.sent ? 200 : 502 });
}
