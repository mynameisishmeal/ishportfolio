import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { getGoogleAuthConfig, getSettings } from '@/lib/store';
import {
  buildGoogleAuthUrl,
  createPkcePair,
  GOOGLE_OAUTH_COOKIE,
  GoogleOAuthMode,
  sanitizeReturnTo,
  signGoogleOAuthCookie,
} from '@/lib/google-oauth';
import { checkPersistentRateLimit, getClientIp } from '@/lib/rate-limit';
import { resolveSafeOrigin } from '@/lib/security';

export const dynamic = 'force-dynamic';

function redirectWithError(origin: string, targetPath: string, message: string): NextResponse {
  const [pathAndQuery, hashPart] = targetPath.split('#');
  const url = new URL(pathAndQuery || '/', origin);
  url.searchParams.set('auth_error', message);
  if (hashPart) url.hash = hashPart;
  return NextResponse.redirect(url);
}

export async function GET(request: Request) {
  const origin = resolveSafeOrigin(request);
  const reqUrl = new URL(request.url);
  const mode: GoogleOAuthMode = reqUrl.searchParams.get('mode') === 'admin' ? 'admin' : 'customer';
  const defaultReturn = mode === 'admin' ? '/admin' : '/';
  const returnTo = sanitizeReturnTo(reqUrl.searchParams.get('returnTo'), defaultReturn);

  try {
    const ip = getClientIp(request);
    const rate = await checkPersistentRateLimit({
      namespace: 'google-oauth-start',
      key: ip,
      maxRequests: 20,
      windowMs: 15 * 60_000,
    });
    if (!rate.allowed) {
      return redirectWithError(
        origin,
        returnTo,
        `Too many sign-in attempts. Please wait ${rate.retryAfterSeconds}s and try again.`
      );
    }

    const [googleCfg, settings] = await Promise.all([getGoogleAuthConfig(), getSettings()]);
    if (!googleCfg.enabled || !googleCfg.clientId || !googleCfg.clientSecret) {
      return redirectWithError(origin, returnTo, 'Google Sign-In is not active yet.');
    }

    if (mode === 'admin' && googleCfg.adminEmails.length === 0) {
      return redirectWithError(
        origin,
        '/admin',
        'Google Admin Sign-In requires at least one allowed admin email in Settings.'
      );
    }

    const state = crypto.randomBytes(24).toString('base64url');
    const { codeVerifier, codeChallenge } = createPkcePair();
    const redirectUri = `${origin}/api/auth/google/callback`;

    const signedStateCookie = signGoogleOAuthCookie(
      {
        state,
        codeVerifier,
        mode,
        returnTo,
      },
      settings.sessionSecret
    );

    const authUrl = buildGoogleAuthUrl({
      clientId: googleCfg.clientId,
      redirectUri,
      state,
      codeChallenge,
    });

    const isHttps = origin.startsWith('https://');
    const response = NextResponse.redirect(authUrl);
    response.cookies.set(GOOGLE_OAUTH_COOKIE, signedStateCookie, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 10,
      secure: isHttps,
    });
    return response;
  } catch {
    return redirectWithError(origin, returnTo, 'Unable to start Google Sign-In.');
  }
}
