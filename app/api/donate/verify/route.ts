import { NextResponse } from 'next/server';
import {
  getDonationByReference,
  getPaystackConfig,
  markDonationPaidByReference,
} from '@/lib/store';
import { validateVerifiedPaystackTx, verifyPaystackTransaction } from '@/lib/paystack';
import { checkPersistentRateLimit, getClientIp, rateLimitHeaders } from '@/lib/rate-limit';
import { notifyDonationToTelegram } from '@/lib/telegram';
import { safeErrorMessage } from '@/lib/security';

export const dynamic = 'force-dynamic';

const DON_REF_PATTERN = /^DON-[A-Z0-9_-]{6,80}$/;

function toSafeReceipt(donation: NonNullable<Awaited<ReturnType<typeof getDonationByReference>>>) {
  return {
    id: donation.id,
    displayName: donation.anonymous ? 'Anonymous Supporter' : donation.donorName || 'Supporter',
    anonymous: donation.anonymous,
    message: donation.message,
    amount: donation.amount,
    currencyCode: donation.currencyCode,
    currencySymbol: donation.currencySymbol,
    paymentMethod: donation.paymentMethod,
    paymentStatus: donation.paymentStatus,
    reference: donation.paymentReference,
    paidAt: donation.paidAt,
    createdAt: donation.createdAt,
  };
}

export async function GET(request: Request) {
  try {
    const ip = getClientIp(request);
    const rate = await checkPersistentRateLimit({
      namespace: 'donate-verify',
      key: ip,
      maxRequests: 25,
      windowMs: 5 * 60_000,
    });
    const rlHeaders = rateLimitHeaders(rate);
    if (!rate.allowed) {
      return NextResponse.json(
        { success: false, error: 'Too many verification attempts. Please wait a moment.' },
        { status: 429, headers: rlHeaders }
      );
    }

    const url = new URL(request.url);
    const reference = url.searchParams.get('reference')?.trim() || '';
    if (!DON_REF_PATTERN.test(reference)) {
      return NextResponse.json(
        { success: false, error: 'Invalid donation reference.' },
        { status: 400, headers: rlHeaders }
      );
    }

    const existing = await getDonationByReference(reference);
    if (!existing || existing.paymentMethod !== 'Paystack') {
      return NextResponse.json(
        { success: false, error: 'Donation not found for this reference.' },
        { status: 404, headers: rlHeaders }
      );
    }

    if (existing.paymentStatus === 'paid') {
      return NextResponse.json(
        { success: true, verified: true, donation: toSafeReceipt(existing) },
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
        { success: false, error: verification.error || 'Could not verify Paystack donation.' },
        { status: 400, headers: rlHeaders }
      );
    }

    const check = validateVerifiedPaystackTx(verification.data, {
      kind: 'donation',
      recordId: existing.id,
      reference: existing.paymentReference,
      expectedMinor: Math.round(existing.amount * 100),
      currencyCode: existing.currencyCode || 'USD',
      secretKey: cfg.secretKey,
    });

    if (!check.valid) {
      return NextResponse.json(
        { success: false, verified: false, error: check.reason || 'Payment verification failed.' },
        { status: 400, headers: rlHeaders }
      );
    }

    const result = await markDonationPaidByReference(reference, verification.data.id);
    if (result.error) {
      return NextResponse.json(
        { success: false, verified: false, error: result.error },
        { status: 409, headers: rlHeaders }
      );
    }

    const finalDonation = result.donation ?? existing;
    if (result.newlyPaid) {
      await notifyDonationToTelegram(finalDonation);
    }

    return NextResponse.json(
      { success: true, verified: true, donation: toSafeReceipt(finalDonation) },
      { headers: rlHeaders }
    );
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to verify donation') },
      { status: 500 }
    );
  }
}
