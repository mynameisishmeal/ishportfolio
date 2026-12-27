import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { createDonation, getPaystackConfig, getProfile } from '@/lib/store';
import { initializePaystackTransaction } from '@/lib/paystack';
import {
  checkPersistentRateLimit,
  detectBotPayload,
  getClientIp,
  rateLimitHeaders,
} from '@/lib/rate-limit';
import { resolveSafeOrigin, safeErrorMessage, verifySameOrigin } from '@/lib/security';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(request: Request) {
  try {
    const csrfError = verifySameOrigin(request);
    if (csrfError) {
      return NextResponse.json({ success: false, error: csrfError }, { status: 403 });
    }

    const ip = getClientIp(request);
    const rate = await checkPersistentRateLimit({
      namespace: 'donate-init',
      key: ip,
      maxRequests: 10,
      windowMs: 15 * 60_000,
    });
    const rlHeaders = rateLimitHeaders(rate);
    if (!rate.allowed) {
      return NextResponse.json(
        {
          success: false,
          error: `Too many donation attempts. Please wait ${rate.retryAfterSeconds}s and try again.`,
        },
        { status: 429, headers: rlHeaders }
      );
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const botError = detectBotPayload(body);
    if (botError) {
      return NextResponse.json({ success: false, error: botError }, { status: 400, headers: rlHeaders });
    }

    const [paystackCfg, profile] = await Promise.all([getPaystackConfig(), getProfile()]);
    if (!paystackCfg.enabled || !paystackCfg.secretKey) {
      return NextResponse.json(
        { success: false, error: 'Online card / Apple Pay checkout is not active right now.' },
        { status: 400, headers: rlHeaders }
      );
    }

    const currencyCode = (profile.currencyCode || 'USD').trim().toUpperCase();
    const currencySymbol = (profile.currencySymbol || '$').trim();
    const minAmount = currencyCode === 'NGN' ? 100 : 1;
    const maxAmount = currencyCode === 'NGN' ? 10_000_000 : 50_000;

    const rawAmount = Number(body?.amount);
    if (!Number.isFinite(rawAmount) || rawAmount < minAmount || rawAmount > maxAmount) {
      return NextResponse.json(
        {
          success: false,
          error: `Please enter a valid donation amount between ${currencySymbol}${minAmount.toLocaleString()} and ${currencySymbol}${maxAmount.toLocaleString()}.`,
        },
        { status: 400, headers: rlHeaders }
      );
    }

    const amount = Math.round(rawAmount * 100) / 100;
    const amountMinor = Math.round(amount * 100);
    if (amountMinor < 100) {
      return NextResponse.json(
        { success: false, error: 'Donation amount is too small for Paystack checkout.' },
        { status: 400, headers: rlHeaders }
      );
    }

    const anonymous = Boolean(body?.anonymous);
    const donorName =
      (typeof body?.donorName === 'string' ? body.donorName.trim().slice(0, 80) : '') ||
      (anonymous ? 'Anonymous Supporter' : 'Supporter');
    const donorEmail =
      typeof body?.donorEmail === 'string' ? body.donorEmail.trim().toLowerCase().slice(0, 120) : '';
    const message =
      typeof body?.message === 'string' ? body.message.trim().slice(0, 280) : '';

    if (!donorEmail || !EMAIL_PATTERN.test(donorEmail)) {
      return NextResponse.json(
        { success: false, error: 'Please enter a valid email address for your Paystack receipt.' },
        { status: 400, headers: rlHeaders }
      );
    }

    const paymentReference = `DON-${Date.now().toString(36).toUpperCase()}-${crypto
      .randomBytes(8)
      .toString('hex')
      .toUpperCase()}`;

    const donation = await createDonation({
      donorName,
      donorEmail,
      anonymous,
      message,
      amount,
      currencyCode,
      currencySymbol,
      paymentMethod: 'Paystack',
      paymentReference,
    });

    const origin = resolveSafeOrigin(request);
    const callbackUrl = `${origin}/donate?ref=${encodeURIComponent(paymentReference)}`;

    const init = await initializePaystackTransaction({
      secretKey: paystackCfg.secretKey,
      email: donorEmail,
      amountMinor,
      currency: currencyCode,
      reference: paymentReference,
      callbackUrl,
      metadata: {
        kind: 'donation',
        donationId: donation.id,
        donorName: anonymous ? 'Anonymous Supporter' : donorName,
        anonymous,
      },
    });

    if (!init.ok || !init.authorizationUrl) {
      return NextResponse.json(
        { success: false, error: init.error || 'Could not start Paystack checkout.' },
        { status: 400, headers: rlHeaders }
      );
    }

    return NextResponse.json(
      {
        success: true,
        authorizationUrl: init.authorizationUrl,
        reference: paymentReference,
        donationId: donation.id,
      },
      { headers: rlHeaders }
    );
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to start donation checkout') },
      { status: 500 }
    );
  }
}
