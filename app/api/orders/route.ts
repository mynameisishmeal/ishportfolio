import { NextResponse } from 'next/server';
import {
  countPendingOrdersByUser,
  createOrder,
  getBankTransferConfig,
  getOrderByPaymentReference,
  getOrders,
  rollbackOrderAndStock,
} from '@/lib/store';
import { generateNarrationCode } from '@/lib/format';
import { isAdminAuthenticated } from '@/lib/auth';
import { getAuthenticatedHostUser } from '@/lib/host-auth';
import {
  checkPersistentRateLimit,
  detectBotPayload,
  getClientIp,
  rateLimitHeaders,
} from '@/lib/rate-limit';
import { notifyOrderToTelegram } from '@/lib/telegram';
import { safeErrorMessage, verifySameOrigin } from '@/lib/security';

export const dynamic = 'force-dynamic';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function GET() {
  try {
    if (!(await isAdminAuthenticated())) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }
    const orders = await getOrders();
    return NextResponse.json({ success: true, orders });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to fetch orders') },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const csrfError = verifySameOrigin(request);
    if (csrfError) {
      return NextResponse.json({ success: false, error: csrfError }, { status: 403 });
    }

    const user = await getAuthenticatedHostUser(request);
    if (!user) {
      return NextResponse.json(
        {
          success: false,
          error: 'Please sign in or create an Access Key first to place a shop order.',
        },
        { status: 401 }
      );
    }

    const ip = getClientIp(request);
    const rate = await checkPersistentRateLimit({
      namespace: 'orders-ip',
      key: `${ip}:${user.id}`,
      maxRequests: 8,
      windowMs: 15 * 60_000,
    });
    const rlHeaders = rateLimitHeaders(rate);
    if (!rate.allowed) {
      return NextResponse.json(
        {
          success: false,
          error: `Too many order attempts. Please wait ${rate.retryAfterSeconds}s and try again.`,
        },
        { status: 429, headers: rlHeaders }
      );
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const botError = detectBotPayload(body);
    if (botError) {
      return NextResponse.json({ success: false, error: botError }, { status: 400 });
    }

    const items = Array.isArray(body?.items) ? body.items : [];
    const customerName =
      (typeof body?.customerName === 'string' ? body.customerName.trim() : '') || user.name;
    const rawEmail = typeof body?.customerEmail === 'string' ? body.customerEmail.trim() : '';
    const customerEmail = rawEmail && EMAIL_PATTERN.test(rawEmail) ? rawEmail : user.email;
    const paymentMethod =
      typeof body?.paymentMethod === 'string' ? body.paymentMethod.trim() : 'Bank Transfer';
    const notes = typeof body?.notes === 'string' ? body.notes.trim() : '';
    const rawRef =
      typeof body?.paymentReference === 'string'
        ? body.paymentReference.trim().toUpperCase()
        : '';

    if (!items.length || items.length > 50) {
      return NextResponse.json(
        { success: false, error: 'Please select between 1 and 50 items to order.' },
        { status: 400, headers: rlHeaders }
      );
    }

    const sanitizedItems: { productId: string; quantity: number }[] = [];
    for (const rawItem of items) {
      const rec = rawItem as { productId?: unknown; quantity?: unknown };
      const pid = typeof rec?.productId === 'string' ? rec.productId.trim() : '';
      const qty = Number(rec?.quantity);
      if (!pid || !Number.isInteger(qty) || qty < 1 || qty > 99) {
        return NextResponse.json(
          { success: false, error: 'Each item must have a valid product and integer quantity (1-99).' },
          { status: 400, headers: rlHeaders }
        );
      }
      sanitizedItems.push({ productId: pid, quantity: qty });
    }

    if (paymentMethod !== 'Bank Transfer') {
      return NextResponse.json(
        {
          success: false,
          error: 'Shop orders only support Paystack or Direct Bank Transfer.',
        },
        { status: 400, headers: rlHeaders }
      );
    }

    const bankCfg = await getBankTransferConfig();
    if (!bankCfg.enabled || !bankCfg.bankName || !bankCfg.accountName || !bankCfg.accountNumber) {
      return NextResponse.json(
        {
          success: false,
          error:
            'Direct Bank Transfer is not active yet. Configure Bank Transfer in Admin -> Profile & Settings.',
        },
        { status: 400, headers: rlHeaders }
      );
    }

    // Prevent fake unpaid bank-transfer spam & inventory hoarding
    const pendingBankOrders = await countPendingOrdersByUser(user.id, 'Bank Transfer');
    if (pendingBankOrders >= 3) {
      return NextResponse.json(
        {
          success: false,
          error:
            'You already have 3 unpaid Bank Transfer orders awaiting verification. Please wait for confirmation before submitting another.',
        },
        { status: 429, headers: rlHeaders }
      );
    }

    // Strictly enforce OBT- prefix so Bank Transfer orders can never collide with Paystack (PSK-/HPSK-) references
    const validFormat = /^OBT-[A-Z0-9]{6,10}$/.test(rawRef);
    let paymentReference = validFormat ? rawRef : generateNarrationCode('OBT');
    if (validFormat && (await getOrderByPaymentReference(paymentReference))) {
      return NextResponse.json(
        {
          success: false,
          error: 'This narration code was already used. Please use a fresh narration code.',
        },
        { status: 409, headers: rlHeaders }
      );
    }
    while (await getOrderByPaymentReference(paymentReference)) {
      paymentReference = generateNarrationCode('OBT');
    }

    const result = await createOrder({
      userId: user.id,
      keyHint: user.keyHint,
      items: sanitizedItems,
      paymentMethod: 'Bank Transfer',
      paymentStatus: 'pending',
      paymentReference,
      customerName,
      customerEmail,
      notes,
    });

    if (result.error || !result.order) {
      return NextResponse.json(
        { success: false, error: result.error || 'Could not create order.' },
        { status: result.error?.includes('Duplicate') ? 409 : 400, headers: rlHeaders }
      );
    }

    if (result.order.total <= 0) {
      await rollbackOrderAndStock(result.order.id);
      return NextResponse.json(
        { success: false, error: 'Order total must be greater than zero for Bank Transfer.' },
        { status: 400, headers: rlHeaders }
      );
    }

    await notifyOrderToTelegram(result.order);

    return NextResponse.json(
      { success: true, order: result.order },
      { headers: rlHeaders }
    );
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to create order') },
      { status: 500 }
    );
  }
}
