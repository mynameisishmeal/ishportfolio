import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import {
  createHostSession,
  findOrCreateGoogleHostUser,
  getGoogleAuthConfig,
  getSettings,
} from '@/lib/store';
import { ADMIN_COOKIE_NAME, createAdminSessionToken } from '@/lib/auth';
import {
  getAuthenticatedHostUser,
  HOST_COOKIE_NAME,
  HOST_SESSION_TTL_MS,
  signHostSessionCookie,
} from '@/lib/host-auth';
import {
  exchangeGoogleAuthCode,
  fetchGoogleUserProfile,
  GOOGLE_OAUTH_COOKIE,
  verifyGoogleOAuthCookie,
} from '@/lib/google-oauth';
import { resolveSafeOrigin } from '@/lib/security';

export const dynamic = 'force-dynamic';

function buildRedirectResponse(
  origin: string,
  targetPath: string,
  params?: Record<string, string>
): NextResponse {
  const [pathAndQuery, hashPart] = targetPath.split('#');
  const url = new URL(pathAndQuery || '/', origin);
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }
  }
  if (hashPart) url.hash = hashPart;
  const res = NextResponse.redirect(url);
  res.cookies.delete(GOOGLE_OAUTH_COOKIE);
  return res;
}

export async function GET(request: Request) {
  const origin = resolveSafeOrigin(request);
  const reqUrl = new URL(request.url);

  try {
    const cookieStore = await cookies();
    const stateCookie = cookieStore.get(GOOGLE_OAUTH_COOKIE)?.value;
    const settings = await getSettings();
    const oauthState = verifyGoogleOAuthCookie(stateCookie, settings.sessionSecret);

    if (!oauthState) {
      return buildRedirectResponse(origin, '/', {
        auth_error: 'Google sign-in session expired. Please try again.',
      });
    }

    const googleError = reqUrl.searchParams.get('error');
    if (googleError) {
      return buildRedirectResponse(origin, oauthState.returnTo, {
        auth_error:
          googleError === 'access_denied'
            ? 'Google sign-in was cancelled.'
            : 'Google sign-in failed. Please try again.',
      });
    }

    const code = reqUrl.searchParams.get('code')?.trim() || '';
    const returnedState = reqUrl.searchParams.get('state')?.trim() || '';
    if (!code || !returnedState || returnedState !== oauthState.state) {
      return buildRedirectResponse(origin, oauthState.returnTo, {
        auth_error: 'Invalid Google sign-in state. Please try again.',
      });
    }

    const googleCfg = await getGoogleAuthConfig();
    if (!googleCfg.enabled || !googleCfg.clientId || !googleCfg.clientSecret) {
      return buildRedirectResponse(origin, oauthState.returnTo, {
        auth_error: 'Google Sign-In is not active.',
      });
    }

    const redirectUri = `${origin}/api/auth/google/callback`;
    const exchanged = await exchangeGoogleAuthCode({
      code,
      codeVerifier: oauthState.codeVerifier,
      clientId: googleCfg.clientId,
      clientSecret: googleCfg.clientSecret,
      redirectUri,
    });
    if (!exchanged.ok || !exchanged.accessToken) {
      return buildRedirectResponse(origin, oauthState.returnTo, {
        auth_error: exchanged.error || 'Could not complete Google sign-in.',
      });
    }

    const profileRes = await fetchGoogleUserProfile(exchanged.accessToken);
    if (!profileRes.ok || !profileRes.profile) {
      return buildRedirectResponse(origin, oauthState.returnTo, {
        auth_error: profileRes.error || 'Could not verify Google account.',
      });
    }

    const googleProfile = profileRes.profile;
    const isHttps = origin.startsWith('https://');

    if (oauthState.mode === 'admin') {
      const allowed = googleCfg.adminEmails.map(e => e.trim().toLowerCase()).filter(Boolean);
      if (!allowed.includes(googleProfile.email.toLowerCase())) {
        return buildRedirectResponse(origin, '/admin', {
          auth_error: 'This Google account is not authorized for admin access.',
        });
      }

      const adminToken = await createAdminSessionToken();
      const res = buildRedirectResponse(origin, '/admin');
      res.cookies.set(ADMIN_COOKIE_NAME, adminToken, {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        maxAge: 60 * 60 * 24 * 7,
        secure: isHttps,
      });
      return res;
    }

    // Customer unified sign-in (links to existing Access Key session if already signed in)
    const currentUser = await getAuthenticatedHostUser(request).catch(() => null);
    const user = await findOrCreateGoogleHostUser({
      googleSub: googleProfile.sub,
      email: googleProfile.email,
      name: googleProfile.name,
      avatarUrl: googleProfile.picture,
      linkToUserId: currentUser?.id,
    });

    const session = await createHostSession(user.id);
    const token = await signHostSessionCookie(session.id);

    const res = buildRedirectResponse(origin, oauthState.returnTo, { google_auth: 'ok' });
    res.cookies.set(HOST_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: Math.floor(HOST_SESSION_TTL_MS / 1000),
      secure: isHttps,
    });
    return res;
  } catch (err) {
    console.error('[Google OAuth Callback Error]:', err);
    return buildRedirectResponse(origin, '/', {
      auth_error: 'Google sign-in encountered an unexpected error. Please try again.',
    });
  }
}
