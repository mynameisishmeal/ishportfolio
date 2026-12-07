import crypto from 'crypto';
import { isSafeHttpUrl } from './format';

export const GOOGLE_OAUTH_COOKIE = 'ish_google_oauth';
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes

export type GoogleOAuthMode = 'customer' | 'admin';

export interface GoogleOAuthStatePayload {
  state: string;
  codeVerifier: string;
  mode: GoogleOAuthMode;
  returnTo: string;
  exp: number;
}

export interface VerifiedGoogleProfile {
  sub: string;
  email: string;
  name: string;
  picture?: string;
}

export function maskGoogleSecret(secret: string): string {
  const clean = secret.trim();
  if (!clean) return '';
  if (clean.length <= 10) return '••••••••';
  return `${clean.slice(0, 6)}••••••${clean.slice(-4)}`;
}

export function sanitizeReturnTo(raw?: string | null, fallback = '/'): string {
  if (!raw || typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    /[\r\n\0]/.test(trimmed)
  ) {
    return fallback;
  }
  return trimmed.slice(0, 200);
}

export function createPkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

function signOAuthPayload(payloadB64: string, secret: string): string {
  return crypto
    .createHmac('sha256', `google-oauth:${secret}`)
    .update(payloadB64)
    .digest('base64url');
}

export function signGoogleOAuthCookie(
  payload: Omit<GoogleOAuthStatePayload, 'exp'>,
  secret: string
): string {
  const full: GoogleOAuthStatePayload = {
    ...payload,
    exp: Date.now() + OAUTH_STATE_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(full), 'utf-8').toString('base64url');
  const sig = signOAuthPayload(payloadB64, secret);
  return `${payloadB64}.${sig}`;
}

export function verifyGoogleOAuthCookie(
  token: string | undefined,
  secret: string
): GoogleOAuthStatePayload | null {
  if (!token || !token.includes('.') || !secret) return null;
  const dotIdx = token.lastIndexOf('.');
  const payloadB64 = token.slice(0, dotIdx);
  const providedSig = token.slice(dotIdx + 1);
  if (!payloadB64 || !providedSig) return null;

  try {
    const expectedSig = signOAuthPayload(payloadB64, secret);
    const a = Buffer.from(providedSig, 'utf-8');
    const b = Buffer.from(expectedSig, 'utf-8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }

    const decoded = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf-8')
    ) as Partial<GoogleOAuthStatePayload>;
    if (
      !decoded.state ||
      !decoded.codeVerifier ||
      (decoded.mode !== 'customer' && decoded.mode !== 'admin') ||
      !decoded.exp ||
      decoded.exp < Date.now()
    ) {
      return null;
    }

    return {
      state: decoded.state,
      codeVerifier: decoded.codeVerifier,
      mode: decoded.mode,
      returnTo: sanitizeReturnTo(decoded.returnTo, decoded.mode === 'admin' ? '/admin' : '/'),
      exp: decoded.exp,
    };
  } catch {
    return null;
  }
}

export function buildGoogleAuthUrl(options: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const params = new URLSearchParams({
    client_id: options.clientId.trim(),
    redirect_uri: options.redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state: options.state,
    code_challenge: options.codeChallenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export async function exchangeGoogleAuthCode(options: {
  code: string;
  codeVerifier: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}): Promise<{ ok: boolean; accessToken?: string; error?: string }> {
  try {
    const body = new URLSearchParams({
      code: options.code,
      client_id: options.clientId.trim(),
      client_secret: options.clientSecret.trim(),
      redirect_uri: options.redirectUri,
      grant_type: 'authorization_code',
      code_verifier: options.codeVerifier,
    });

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });

    const data = (await res.json().catch(() => null)) as {
      access_token?: string;
      error_description?: string;
      error?: string;
    } | null;

    if (!res.ok || !data?.access_token) {
      return {
        ok: false,
        error: data?.error_description || data?.error || 'Google token exchange failed.',
      };
    }

    return { ok: true, accessToken: data.access_token };
  } catch {
    return { ok: false, error: 'Could not reach Google authentication servers.' };
  }
}

export async function fetchGoogleUserProfile(
  accessToken: string
): Promise<{ ok: boolean; profile?: VerifiedGoogleProfile; error?: string }> {
  try {
    const res = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });

    const data = (await res.json().catch(() => null)) as {
      sub?: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
      picture?: string;
    } | null;

    if (!res.ok || !data?.sub || !data?.email) {
      return { ok: false, error: 'Failed to load verified Google profile.' };
    }

    if (data.email_verified !== true) {
      return { ok: false, error: 'Your Google account email must be verified to sign in.' };
    }

    const email = data.email.trim().toLowerCase();
    const name = (data.name || email.split('@')[0] || 'Google User').trim().slice(0, 80);
    const picture =
      typeof data.picture === 'string' && isSafeHttpUrl(data.picture)
        ? data.picture.trim()
        : undefined;

    return {
      ok: true,
      profile: {
        sub: String(data.sub).trim(),
        email,
        name,
        ...(picture ? { picture } : {}),
      },
    };
  } catch {
    return { ok: false, error: 'Could not fetch profile from Google.' };
  }
}
