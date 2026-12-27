import { NextResponse } from 'next/server';
import {
  getDonationByReference,
  getHostingRequestByPaymentReference,
  getOrderByPaymentReference,
  getPaystackConfig,
  markDonationPaidByReference,
  markHostingPaidByReference,
  markOrderPaidByReference,
} from '@/lib/store';
import {
  validateVerifiedPaystackTx,
  verifyPaystackTransaction,
  verifyPaystackWebhookSignature,
} from '@/lib/paystack';
import {
  notifyDonationToTelegram,
  notifyHostPaidToTelegram,
  notifyOrderToTelegram,
} from '@/lib/telegram';
import { safeErrorMessage } from '@/lib/security';

const MAX_WEBHOOK_BYTES = 1024 * 1024; // 1 MB safety cap

export async function POST(request: Request) {
  try {
    const rawBody = await request.text();
    if (!rawBody || rawBody.length > MAX_WEBHOOK_BYTES) {
      return NextResponse.json({ success: false, error: 'Invalid payload size' }, { status: 400 });
    }

    const signature = request.headers.get('x-paystack-signature');
    const cfg = await getPaystackConfig();

    if (!cfg.secretKey || !verifyPaystackWebhookSignature(rawBody, signature, cfg.secretKey)) {
      return NextResponse.json({ success: false, error: 'Invalid signature' }, { status: 401 });
    }

    let event: {
      event?: string;
      data?: { reference?: string };
    };
    try {
      event = JSON.parse(rawBody) as typeof event;
    } catch {
      return NextResponse.json({ success: false, error: 'Invalid JSON payload' }, { status: 400 });
    }

    if (event.event === 'charge.success' && event.data?.reference) {
      const reference = String(event.data.reference).trim();

      if (reference.startsWith('HPSK-')) {
        const hostReq = await getHostingRequestByPaymentReference(reference);
        if (hostReq && hostReq.paymentMethod === 'Paystack' && hostReq.paymentStatus !== 'paid') {
          // Server-to-server re-verification with Paystack API (defeats forged/replayed payloads)
          const verification = await verifyPaystackTransaction({
            secretKey: cfg.secretKey,
            reference,
          });
          if (verification.ok && verification.data) {
            const check = validateVerifiedPaystackTx(verification.data, {
              kind: 'zip_hosting',
              recordId: hostReq.id,
              userId: hostReq.userId,
              reference: hostReq.paymentReference || reference,
              expectedMinor: Math.round(hostReq.amount * 100),
              currencyCode: hostReq.currencyCode || 'NGN',
              secretKey: cfg.secretKey,
            });
            if (check.valid) {
              const { request: updatedReq, newlyPaid } = await markHostingPaidByReference(
                reference,
                verification.data.id
              );
              if (newlyPaid && updatedReq) {
                await notifyHostPaidToTelegram(updatedReq);
              }
            }
          }
        }
      } else if (reference.startsWith('PSK-')) {
        const existing = await getOrderByPaymentReference(reference);
        if (existing && existing.paymentMethod === 'Paystack' && existing.paymentStatus !== 'paid') {
          const verification = await verifyPaystackTransaction({
            secretKey: cfg.secretKey,
            reference,
          });
          if (verification.ok && verification.data) {
            const check = validateVerifiedPaystackTx(verification.data, {
              kind: 'shop_order',
              recordId: existing.id,
              userId: existing.userId,
              reference: existing.paymentReference || reference,
              expectedMinor: Math.round(existing.total * 100),
              currencyCode: existing.currencyCode || 'NGN',
              secretKey: cfg.secretKey,
            });
            if (check.valid) {
              const { order, newlyPaid } = await markOrderPaidByReference(
                reference,
                verification.data.id
              );
              if (newlyPaid && order) {
                await notifyOrderToTelegram(order);
              }
            }
          }
        }
      } else if (reference.startsWith('DON-')) {
        const existingDonation = await getDonationByReference(reference);
        if (
          existingDonation &&
          existingDonation.paymentMethod === 'Paystack' &&
          existingDonation.paymentStatus !== 'paid'
        ) {
          const verification = await verifyPaystackTransaction({
            secretKey: cfg.secretKey,
            reference,
          });
          if (verification.ok && verification.data) {
            const check = validateVerifiedPaystackTx(verification.data, {
              kind: 'donation',
              recordId: existingDonation.id,
              reference: existingDonation.paymentReference,
              expectedMinor: Math.round(existingDonation.amount * 100),
              currencyCode: existingDonation.currencyCode || 'USD',
              secretKey: cfg.secretKey,
            });
            if (check.valid) {
              const { donation, newlyPaid } = await markDonationPaidByReference(
                reference,
                verification.data.id
              );
              if (newlyPaid && donation) {
                await notifyDonationToTelegram(donation);
              }
            }
          }
        }
      }
    }

    return NextResponse.json({ received: true });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Webhook processing failed') },
      { status: 500 }
    );
  }
}
