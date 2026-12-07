import { NextResponse } from 'next/server';
import { getAuthenticatedHostUser } from '@/lib/host-auth';
import {
  getHostingRequestByPaymentReference,
  getPaystackConfig,
  markHostingPaidByReference,
} from '@/lib/store';
import { validateVerifiedPaystackTx, verifyPaystackTransaction } from '@/lib/paystack';
import { checkPersistentRateLimit, getClientIp, rateLimitHeaders } from '@/lib/rate-limit';
import { notifyHostPaidToTelegram } from '@/lib/telegram';
import { safeErrorMessage } from '@/lib/security';

export const dynamic = 'force-dynamic';

const REF_PATTERN = /^HPSK-[A-Z0-9_-]{6,80}$/;

export async function GET(request: Request) {
  try {
    const ip = getClientIp(request);
    const rate = await checkPersistentRateLimit({
      namespace: 'host-pay-verify',
      key: ip,
      maxRequests: 20,
      windowMs: 5 * 60_000,
    });
    const rlHeaders = rateLimitHeaders(rate);
    if (!rate.allowed) {
      return NextResponse.json(
        { success: false, error: 'Too many verification attempts. Please wait a moment.' },
        { status: 429, headers: rlHeaders }
      );
    }

    const user = await getAuthenticatedHostUser(request);
    if (!user) {
      return NextResponse.json(
        { success: false, error: 'Please sign in first.' },
        { status: 401, headers: rlHeaders }
      );
    }

    const url = new URL(request.url);
    const reference = url.searchParams.get('reference')?.trim() || '';
    if (!REF_PATTERN.test(reference)) {
      return NextResponse.json(
        { success: false, error: 'Invalid hosting payment reference.' },
        { status: 400 }
      );
    }

    const existing = await getHostingRequestByPaymentReference(reference);
    if (!existing || existing.userId !== user.id || existing.paymentMethod !== 'Paystack') {
      return NextResponse.json(
        { success: false, error: 'Hosting request not found.' },
        { status: 404, headers: rlHeaders }
      );
    }

    if (existing.paymentStatus === 'paid') {
      return NextResponse.json(
        {
          success: true,
          verified: true,
          request: existing,
        },
        { headers: rlHeaders }
      );
    }

    const cfg = await getPaystackConfig();
    if (!cfg.secretKey) {
      return NextResponse.json(
        { success: false, error: 'Paystack Secret Key is not configured.' },
        { status: 500, headers: rlHeaders }
      );
    }

    const verification = await verifyPaystackTransaction({
      secretKey: cfg.secretKey,
      reference,
    });

    if (!verification.ok || !verification.data) {
      return NextResponse.json(
        { success: false, error: verification.error || 'Could not verify Paystack payment.' },
        { status: 400, headers: rlHeaders }
      );
    }

    const tx = verification.data;
    const expectedMinor = Math.round(existing.amount * 100);
    const check = validateVerifiedPaystackTx(tx, {
      kind: 'zip_hosting',
      recordId: existing.id,
      userId: existing.userId,
      reference: existing.paymentReference || reference,
      expectedMinor,
      currencyCode: existing.currencyCode || 'NGN',
      secretKey: cfg.secretKey,
    });

    if (!check.valid) {
      return NextResponse.json(
        {
          success: false,
          verified: false,
          error: check.reason || 'Hosting payment verification failed.',
        },
        { status: 400, headers: rlHeaders }
      );
    }

    const result = await markHostingPaidByReference(reference, tx.id);
    if (result.error) {
      return NextResponse.json(
        { success: false, verified: false, error: result.error },
        { status: 409, headers: rlHeaders }
      );
    }
    const finalRequest = result.request ?? existing;

    if (result.newlyPaid) {
      await notifyHostPaidToTelegram(finalRequest);
    }

    return NextResponse.json({
      success: true,
      verified: true,
      request: finalRequest,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to verify hosting payment') },
      { status: 500 }
    );
  }
}
