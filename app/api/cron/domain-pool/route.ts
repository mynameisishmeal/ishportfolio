import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '@/lib/auth';
import { checkAllPoolDomains } from '@/lib/domain-health';
import { safeErrorMessage } from '@/lib/security';

export const dynamic = 'force-dynamic';

function hasValidCronSecret(request: Request): boolean {
  const expected = (process.env.CRON_SECRET || '').trim();
  if (!expected) return false;
  const authHeader = (request.headers.get('authorization') || '').trim();
  const provided = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!provided || provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
}

export async function GET(request: Request) {
  try {
    const authorized = hasValidCronSecret(request) || (await isAdminAuthenticated());
    if (!authorized) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }
    const summary = await checkAllPoolDomains({ force: true, actor: 'cron' });
    return NextResponse.json({ success: true, ...summary });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Domain pool cron check failed') },
      { status: 500 }
    );
  }
}
