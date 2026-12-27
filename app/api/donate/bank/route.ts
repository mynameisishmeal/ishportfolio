import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { createDonation, getBankTransferConfig, getProfile } from '@/lib/store';
import {
  checkPersistentRateLimit,
  detectBotPayload,
  getClientIp,
  rateLimitHeaders,
} from '@/lib/rate-limit';
import { notifyDonationToTelegram } from '@/lib/telegram';
import { safeErrorMessage, verifySameOrigin } from '@/lib/security';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NARRATION_PATTERN = /^DBT-[A-Z0-9-]{4,32}$/;

export async function POST(request: Request) {
  try {
    const csrfError = verifySameOrigin(request);
    if (csrfError) {
      return NextResponse.json({ success: false, error: csrfError }, { status: 403 });
    }

    const ip = getClientIp(request);
    const rate = await checkPersistentRateLimit({
      namespace: 'donate-bank',
      key: ip,
      maxRequests: 8,
      windowMs: 15 * 60_000,
    });
    const rlHeaders = rateLimitHeaders(rate);
    if (!rate.allowed) {
      return NextResponse.json(
        {
          success: false,
          error: `Too many requests. Please wait ${rate.retryAfterSeconds}s and try again.`,
        },
        { status: 429, headers: rlHeaders }
      );
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const botError = detectBotPayload(body);
    if (botError) {
      return NextResponse.json({ success: false, error: botError }, { status: 400, headers: rlHeaders });
    }

    const [bankCfg, profile] = await Promise.all([getBankTransferConfig(), getProfile()]);
    if (!bankCfg.enabled || !bankCfg.bankName || !bankCfg.accountName || !bankCfg.accountNumber) {
      return NextResponse.json(
        { success: false, error: 'Direct bank transfer is not active right now.' },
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
    const anonymous = Boolean(body?.anonymous);
    const donorName =
      (typeof body?.donorName === 'string' ? body.donorName.trim().slice(0, 80) : '') ||
      (anonymous ? 'Anonymous Supporter' : 'Supporter');
    const donorEmail =
      typeof body?.donorEmail === 'string' ? body.donorEmail.trim().toLowerCase().slice(0, 120) : '';
    const message =
      typeof body?.message === 'string' ? body.message.trim().slice(0, 280) : '';
    const providedRef =
      typeof body?.narrationCode === 'string' ? body.narrationCode.trim().toUpperCase() : '';

    if (donorEmail && !EMAIL_PATTERN.test(donorEmail)) {
      return NextResponse.json(
        { success: false, error: 'Please enter a valid email address (or leave it blank).' },
        { status: 400, headers: rlHeaders }
      );
    }

    const paymentReference = NARRATION_PATTERN.test(providedRef)
      ? providedRef
      : `DBT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

    const donation = await createDonation({
      donorName,
      donorEmail,
      anonymous,
      message,
      amount,
      currencyCode,
      currencySymbol,
      paymentMethod: 'Bank Transfer',
      paymentReference,
    });

    await notifyDonationToTelegram(donation);

    return NextResponse.json(
      {
        success: true,
        donation: {
          id: donation.id,
          displayName: donation.anonymous ? 'Anonymous Supporter' : donation.donorName,
          anonymous: donation.anonymous,
          message: donation.message,
          amount: donation.amount,
          currencyCode: donation.currencyCode,
          currencySymbol: donation.currencySymbol,
          paymentMethod: donation.paymentMethod,
          paymentStatus: donation.paymentStatus,
          reference: donation.paymentReference,
          createdAt: donation.createdAt,
        },
      },
      { headers: rlHeaders }
    );
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to record bank transfer donation') },
      { status: 500 }
    );
  }
}
