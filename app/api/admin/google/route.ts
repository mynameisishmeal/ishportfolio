import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '@/lib/auth';
import { getGoogleAuthConfig, updateGoogleAuthConfig } from '@/lib/store';
import { maskGoogleSecret } from '@/lib/google-oauth';
import { safeErrorMessage, verifySameOrigin } from '@/lib/security';

export const dynamic = 'force-dynamic';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function toSafeGoogleResponse(cfg: Awaited<ReturnType<typeof getGoogleAuthConfig>>) {
  return {
    enabled: cfg.enabled,
    clientId: cfg.clientId,
    hasClientSecret: Boolean(cfg.clientSecret),
    maskedClientSecret: maskGoogleSecret(cfg.clientSecret),
    adminEmails: cfg.adminEmails,
  };
}

export async function GET() {
  try {
    if (!(await isAdminAuthenticated())) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }
    const cfg = await getGoogleAuthConfig();
    return NextResponse.json({ success: true, google: toSafeGoogleResponse(cfg) });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to load Google OAuth settings') },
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
    const current = await getGoogleAuthConfig();

    const clearSecret = Boolean(body?.clearSecret);
    const incomingSecret = typeof body?.clientSecret === 'string' ? body.clientSecret.trim() : '';
    const nextSecret = clearSecret ? '' : incomingSecret || current.clientSecret;
    const nextClientId =
      typeof body?.clientId === 'string' ? body.clientId.trim() : current.clientId;
    const nextEnabled =
      typeof body?.enabled === 'boolean' ? body.enabled : current.enabled;

    let nextAdminEmails = current.adminEmails;
    if (Array.isArray(body?.adminEmails)) {
      nextAdminEmails = Array.from(
        new Set(
          body.adminEmails
            .map(e => String(e).trim().toLowerCase())
            .filter(e => EMAIL_PATTERN.test(e))
        )
      ).slice(0, 20);
    } else if (typeof body?.adminEmailsText === 'string') {
      nextAdminEmails = Array.from(
        new Set(
          body.adminEmailsText
            .split(/[\n,;]+/)
            .map(e => e.trim().toLowerCase())
            .filter(e => EMAIL_PATTERN.test(e))
        )
      ).slice(0, 20);
    }

    if (nextEnabled && (!nextClientId || !nextSecret)) {
      return NextResponse.json(
        {
          success: false,
          error: 'Both Google Client ID and Client Secret are required to enable Google Sign-In.',
        },
        { status: 400 }
      );
    }

    const saved = await updateGoogleAuthConfig({
      enabled: nextEnabled,
      clientId: nextClientId,
      clientSecret: nextSecret,
      adminEmails: nextAdminEmails,
    });

    return NextResponse.json({
      success: true,
      google: toSafeGoogleResponse(saved),
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to save Google OAuth settings') },
      { status: 500 }
    );
  }
}
