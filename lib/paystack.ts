import crypto from 'crypto';

const PAYSTACK_API_BASE = 'https://api.paystack.co';

export function maskPaystackKey(key: string): string {
  const clean = key.trim();
  if (!clean) return '';
  if (clean.length <= 12) return '••••••••';
  return `${clean.slice(0, 8)}••••••${clean.slice(-4)}`;
}

export async function initializePaystackTransaction(options: {
  secretKey: string;
  email: string;
  amountMinor: number;
  currency: string;
  reference: string;
  callbackUrl: string;
  metadata?: Record<string, unknown>;
}): Promise<{ ok: boolean; authorizationUrl?: string; error?: string }> {
  const secret = options.secretKey.trim();
  if (!secret) {
    return { ok: false, error: 'Paystack Secret Key is not configured.' };
  }

  try {
    const res = await fetch(`${PAYSTACK_API_BASE}/transaction/initialize`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secret}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: options.email,
        amount: options.amountMinor,
        currency: options.currency.toUpperCase(),
        reference: options.reference,
        callback_url: options.callbackUrl,
        metadata: options.metadata,
      }),
      signal: AbortSignal.timeout(10000),
    });

    const json = (await res.json().catch(() => null)) as {
      status?: boolean;
      message?: string;
      data?: { authorization_url?: string };
    } | null;

    if (!res.ok || !json?.status || !json?.data?.authorization_url) {
      return {
        ok: false,
        error: json?.message || `Paystack initialization failed (HTTP ${res.status}).`,
      };
    }

    return { ok: true, authorizationUrl: json.data.authorization_url };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unable to reach Paystack.';
    return { ok: false, error: message };
  }
}

export interface VerifiedPaystackTx {
  id: string;
  status: string;
  domain: string;
  reference: string;
  amount: number;
  currency: string;
  channel?: string;
  gatewayResponse?: string;
  customerEmail?: string;
  metadata?: Record<string, unknown> | null;
  paidAt?: string;
}

export interface ExpectedPaystackTx {
  kind: 'shop_order' | 'zip_hosting' | 'donation';
  recordId: string;
  userId?: string;
  reference: string;
  expectedMinor: number;
  currencyCode: string;
  secretKey: string;
}

export function validateVerifiedPaystackTx(
  tx: VerifiedPaystackTx,
  expected: ExpectedPaystackTx
): { valid: boolean; reason?: string } {
  if (tx.status !== 'success') {
    return { valid: false, reason: `Payment was not completed (${tx.status || 'unverified'}).` };
  }

  if (!tx.id) {
    return { valid: false, reason: 'Missing Paystack transaction ID.' };
  }

  if (tx.reference !== expected.reference) {
    return { valid: false, reason: 'Paystack reference mismatch.' };
  }

  if (!Number.isInteger(expected.expectedMinor) || expected.expectedMinor < 100) {
    return { valid: false, reason: 'Invalid expected payment amount.' };
  }

  if (!Number.isInteger(tx.amount) || tx.amount < expected.expectedMinor) {
    return { valid: false, reason: 'Paid amount is less than the required order total.' };
  }

  const expectedCurrency = (expected.currencyCode || 'NGN').trim().toUpperCase();
  if (tx.currency.trim().toUpperCase() !== expectedCurrency) {
    return { valid: false, reason: 'Payment currency mismatch.' };
  }

  // Strictly block test-mode Paystack transactions from paying live-mode orders (and vice versa)
  const cleanSecret = expected.secretKey.trim();
  const expectedDomain = cleanSecret.startsWith('sk_live_')
    ? 'live'
    : cleanSecret.startsWith('sk_test_')
      ? 'test'
      : '';
  if (expectedDomain && tx.domain.trim().toLowerCase() !== expectedDomain) {
    return {
      valid: false,
      reason: `Paystack mode mismatch (expected ${expectedDomain} transaction).`,
    };
  }

  // Bind Paystack transaction metadata strictly to this exact record & user (blocks cross-order replay)
  const meta = tx.metadata;
  if (!meta || typeof meta !== 'object') {
    return { valid: false, reason: 'Transaction metadata is missing or invalid.' };
  }

  if (expected.kind === 'shop_order') {
    if (String(meta.kind || '') !== 'shop_order') {
      return { valid: false, reason: 'Transaction does not belong to a shop order.' };
    }
    if (String(meta.orderId || '') !== expected.recordId) {
      return { valid: false, reason: 'Transaction does not match this order.' };
    }
    if (expected.userId && String(meta.userId || '') !== expected.userId) {
      return { valid: false, reason: 'Transaction does not belong to this account.' };
    }
  } else if (expected.kind === 'donation') {
    if (String(meta.kind || '') !== 'donation') {
      return { valid: false, reason: 'Transaction does not belong to a donation.' };
    }
    if (String(meta.donationId || '') !== expected.recordId) {
      return { valid: false, reason: 'Transaction does not match this donation.' };
    }
  } else {
    if (String(meta.kind || '') !== 'zip_hosting') {
      return { valid: false, reason: 'Transaction does not belong to a hosting payment.' };
    }
    if (String(meta.hostingRequestId || '') !== expected.recordId) {
      return { valid: false, reason: 'Transaction does not match this hosting request.' };
    }
    if (expected.userId && String(meta.userId || '') !== expected.userId) {
      return { valid: false, reason: 'Transaction does not belong to this account.' };
    }
  }

  return { valid: true };
}

export async function verifyPaystackTransaction(options: {
  secretKey: string;
  reference: string;
}): Promise<{ ok: boolean; data?: VerifiedPaystackTx; error?: string }> {
  const secret = options.secretKey.trim();
  if (!secret) {
    return { ok: false, error: 'Paystack Secret Key is not configured.' };
  }

  try {
    const res = await fetch(
      `${PAYSTACK_API_BASE}/transaction/verify/${encodeURIComponent(options.reference)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${secret}`,
        },
        cache: 'no-store',
        signal: AbortSignal.timeout(10000),
      }
    );

    const json = (await res.json().catch(() => null)) as {
      status?: boolean;
      message?: string;
      data?: {
        id?: number | string;
        status?: string;
        domain?: string;
        reference?: string;
        amount?: number;
        currency?: string;
        channel?: string;
        gateway_response?: string;
        paid_at?: string;
        customer?: { email?: string };
        metadata?: unknown;
      };
    } | null;

    if (!res.ok || !json?.status || !json?.data) {
      return {
        ok: false,
        error: json?.message || `Paystack verification failed (HTTP ${res.status}).`,
      };
    }

    let parsedMeta: Record<string, unknown> | null = null;
    if (json.data.metadata && typeof json.data.metadata === 'object') {
      parsedMeta = json.data.metadata as Record<string, unknown>;
    } else if (typeof json.data.metadata === 'string' && json.data.metadata.trim()) {
      try {
        const parsed = JSON.parse(json.data.metadata);
        if (parsed && typeof parsed === 'object') {
          parsedMeta = parsed as Record<string, unknown>;
        }
      } catch {
        parsedMeta = null;
      }
    }

    return {
      ok: true,
      data: {
        id: json.data.id !== undefined && json.data.id !== null ? String(json.data.id) : '',
        status: String(json.data.status || ''),
        domain: String(json.data.domain || ''),
        reference: String(json.data.reference || ''),
        amount: Number(json.data.amount || 0),
        currency: String(json.data.currency || ''),
        channel: typeof json.data.channel === 'string' ? json.data.channel : undefined,
        gatewayResponse:
          typeof json.data.gateway_response === 'string' ? json.data.gateway_response : undefined,
        customerEmail:
          typeof json.data.customer?.email === 'string' ? json.data.customer.email : undefined,
        metadata: parsedMeta,
        paidAt: json.data.paid_at,
      },
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unable to verify Paystack transaction.';
    return { ok: false, error: message };
  }
}

export function verifyPaystackWebhookSignature(
  rawBody: string,
  signature: string | null,
  secretKey: string
): boolean {
  if (!signature || !secretKey) return false;
  const expected = crypto
    .createHmac('sha512', secretKey.trim())
    .update(rawBody)
    .digest('hex');
  const a = Buffer.from(signature.trim().toLowerCase(), 'utf-8');
  const b = Buffer.from(expected, 'utf-8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
