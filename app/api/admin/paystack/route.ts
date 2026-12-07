import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '@/lib/auth';
import { getStoredPaystackConfig, updatePaystackConfig } from '@/lib/store';
import { resolvePaystackConfigWithEnv } from '@/lib/data';
import { maskPaystackKey } from '@/lib/paystack';
import { safeErrorMessage, verifySameOrigin } from '@/lib/security';

export const dynamic = 'force-dynamic';

function toSafePaystackResponse(stored: Awaited<ReturnType<typeof getStoredPaystackConfig>>) {
  const resolved = resolvePaystackConfigWithEnv(stored);
  return {
    enabled: stored.enabled,
    publicKey: stored.publicKey,
    hasSecretKey: Boolean(stored.secretKey),
    maskedSecretKey: maskPaystackKey(stored.secretKey),
    fromEnv: resolved.fromEnv,
    activeEnabled: Boolean(resolved.config.enabled && resolved.config.secretKey),
  };
}

export async function GET() {
  try {
    if (!(await isAdminAuthenticated())) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }
    const stored = await getStoredPaystackConfig();
    return NextResponse.json({ success: true, paystack: toSafePaystackResponse(stored) });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to load Paystack settings') },
      { status: 500 }
    );
  }
}

export async function PUT(request: Request) {
  try {
    const csrfError = verifySameOrigin(request);
    if (csrfError) {
      return NextResponse.json({ success: false, error: csrfError }, { status: 403 });
    }

    if (!(await isAdminAuthenticated())) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const current = await getStoredPaystackConfig();

    const clearSecretKey = Boolean(body?.clearSecretKey);
    const incomingSecret = typeof body?.secretKey === 'string' ? body.secretKey.trim() : '';
    const nextSecret = clearSecretKey ? '' : incomingSecret || current.secretKey;
    const nextPublic =
      typeof body?.publicKey === 'string' ? body.publicKey.trim() : current.publicKey;
    const nextEnabled =
      typeof body?.enabled === 'boolean' ? body.enabled : current.enabled;

    if (nextSecret && !nextSecret.startsWith('sk_')) {
      return NextResponse.json(
        { success: false, error: 'Paystack Secret Key should start with "sk_test_" or "sk_live_".' },
        { status: 400 }
      );
    }

    if (nextPublic && !nextPublic.startsWith('pk_')) {
      return NextResponse.json(
        { success: false, error: 'Paystack Public Key should start with "pk_test_" or "pk_live_".' },
        { status: 400 }
      );
    }

    if (nextEnabled && !nextSecret) {
      return NextResponse.json(
        { success: false, error: 'A Paystack Secret Key is required to enable Paystack checkout.' },
        { status: 400 }
      );
    }

    const saved = await updatePaystackConfig({
      enabled: nextEnabled,
      publicKey: nextPublic,
      secretKey: nextSecret,
    });

    return NextResponse.json({
      success: true,
      paystack: toSafePaystackResponse(saved),
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to save Paystack settings') },
      { status: 500 }
    );
  }
}
