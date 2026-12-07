import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { getAuthenticatedHostUser } from '@/lib/host-auth';
import { isSafeHttpUrl } from '@/lib/format';
import { isValidHostname } from '@/lib/host-agent';
import type { HostEgressMode, HostRuntimeType, HostStackType } from '@/lib/types';
import {
  countPendingHostingByUser,
  createHostingRequest,
  getPaystackConfig,
  rollbackHostingRequest,
} from '@/lib/store';
import { initializePaystackTransaction } from '@/lib/paystack';
import {
  checkPersistentRateLimit,
  detectBotPayload,
  getClientIp,
  rateLimitHeaders,
} from '@/lib/rate-limit';
import { resolveSafeOrigin, safeErrorMessage, verifySameOrigin } from '@/lib/security';

export async function POST(request: Request) {
  try {
    const csrfError = verifySameOrigin(request);
    if (csrfError) {
      return NextResponse.json({ success: false, error: csrfError }, { status: 403 });
    }

    const user = await getAuthenticatedHostUser(request);
    if (!user) {
      return NextResponse.json(
        { success: false, error: 'Please sign in or create an account first.' },
        { status: 401 }
      );
    }

    const ip = getClientIp(request);
    const rate = await checkPersistentRateLimit({
      namespace: 'host-pay-init',
      key: `${ip}:${user.id}`,
      maxRequests: 8,
      windowMs: 15 * 60_000,
    });
    const rlHeaders = rateLimitHeaders(rate);
    if (!rate.allowed) {
      return NextResponse.json(
        {
          success: false,
          error: `Too many payment attempts. Please wait ${rate.retryAfterSeconds}s and try again.`,
        },
        { status: 429, headers: rlHeaders }
      );
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const botError = detectBotPayload(body);
    if (botError) {
      return NextResponse.json({ success: false, error: botError }, { status: 400 });
    }

    const projectName =
      typeof body?.projectName === 'string' && body.projectName.trim()
        ? body.projectName.trim().slice(0, 120)
        : 'Hosted Project';
    const notes = typeof body?.notes === 'string' ? body.notes.trim().slice(0, 1000) : '';
    const includeRedirect = Boolean(body?.includeRedirect);
    const redirectTargetUrl =
      typeof body?.redirectTargetUrl === 'string'
        ? body.redirectTargetUrl.trim().slice(0, 300)
        : '';
    const runtimeType: HostRuntimeType = body?.runtimeType === 'systemd' ? 'systemd' : 'docker';
    const allowedStacks: HostStackType[] = ['nodejs', 'nextjs', 'php', 'docker', 'python', 'static'];
    const rawStack = typeof body?.stackType === 'string' ? body.stackType.trim().toLowerCase() : '';
    const stackType: HostStackType = allowedStacks.includes(rawStack as HostStackType)
      ? (rawStack as HostStackType)
      : 'nodejs';
    const egressMode: HostEgressMode =
      body?.egressMode === 'vpn' && runtimeType === 'docker' ? 'vpn' : 'direct';
    const vpnCountry =
      egressMode === 'vpn' && typeof body?.vpnCountry === 'string'
        ? body.vpnCountry.trim().slice(0, 60)
        : '';
    const customDomain =
      typeof body?.customDomain === 'string'
        ? body.customDomain.trim().toLowerCase().slice(0, 160)
        : '';

    if (customDomain && !isValidHostname(customDomain)) {
      return NextResponse.json(
        { success: false, error: 'Custom domain must be a valid hostname (e.g. app.example.com).' },
        { status: 400, headers: rlHeaders }
      );
    }

    if (includeRedirect && redirectTargetUrl && !isSafeHttpUrl(redirectTargetUrl)) {
      return NextResponse.json(
        { success: false, error: 'Redirect target URL must be a valid http:// or https:// URL' },
        { status: 400, headers: rlHeaders }
      );
    }

    const paystackCfg = await getPaystackConfig();
    if (!paystackCfg.enabled || !paystackCfg.secretKey) {
      return NextResponse.json(
        {
          success: false,
          error: 'Paystack is not active yet',
        },
        { status: 400, headers: rlHeaders }
      );
    }

    const pendingPaystackHosting = await countPendingHostingByUser(user.id, 'Paystack');
    if (pendingPaystackHosting >= 5) {
      return NextResponse.json(
        {
          success: false,
          error:
            'You already have several unpaid hosting checkouts pending. Please complete an existing slot before creating another.',
        },
        { status: 429, headers: rlHeaders }
      );
    }

    const paymentReference = `HPSK-${Date.now().toString(36).toUpperCase()}-${crypto
      .randomBytes(8)
      .toString('hex')
      .toUpperCase()}`;

    const hostRequest = await createHostingRequest({
      user,
      projectName,
      notes,
      includeRedirect,
      redirectTargetUrl,
      engine: body?.engine === 'onshore' ? 'onshore' : 'offshore',
      runtimeType,
      stackType,
      egressMode,
      ...(vpnCountry ? { vpnCountry } : {}),
      domainMode:
        body?.domainMode === 'pool_domain' || body?.domainMode === 'custom_domain'
          ? body.domainMode
          : 'platform_subdomain',
      ...(typeof body?.poolDomainId === 'string' && body.poolDomainId.trim()
        ? { poolDomainId: body.poolDomainId.trim() }
        : {}),
      ...(customDomain ? { customDomain } : {}),
      ...(body?.customDomainMethod === 'cloudflare_connect' ||
      body?.customDomainMethod === 'dns_records' ||
      body?.customDomainMethod === 'nameservers'
        ? { customDomainMethod: body.customDomainMethod }
        : {}),
      ...(typeof body?.customDomainCfAccountId === 'string' &&
      body.customDomainCfAccountId.trim()
        ? { customDomainCfAccountId: body.customDomainCfAccountId.trim() }
        : {}),
      ...(typeof body?.customDomainCfZoneId === 'string' && body.customDomainCfZoneId.trim()
        ? { customDomainCfZoneId: body.customDomainCfZoneId.trim() }
        : {}),
      ...(body?.customDomainVerified !== undefined
        ? { customDomainVerified: Boolean(body.customDomainVerified) }
        : {}),
      ...(Array.isArray(body?.customDomainNameservers)
        ? {
            customDomainNameservers: body.customDomainNameservers.filter(
              (n): n is string => typeof n === 'string'
            ),
          }
        : {}),
      ...(typeof body?.customDomainVerifyToken === 'string' &&
      body.customDomainVerifyToken.trim()
        ? { customDomainVerifyToken: body.customDomainVerifyToken.trim() }
        : {}),
      ...(body?.htaccessReport && typeof body.htaccessReport === 'object'
        ? { htaccessReport: body.htaccessReport as import('@/lib/types').HostHtaccessReport }
        : {}),
      paymentMethod: 'Paystack',
      paymentReference,
    });

    const amountMinor = Math.round(hostRequest.amount * 100);
    if (amountMinor < 100) {
      await rollbackHostingRequest(hostRequest.id);
      return NextResponse.json(
        { success: false, error: 'Hosting price is invalid.' },
        { status: 400, headers: rlHeaders }
      );
    }

    const origin = resolveSafeOrigin(request);
    // Avoid hash fragment in callback_url because Paystack appends query params (&trxref=&reference=)
    const callbackUrl = `${origin}/?host_ref=${encodeURIComponent(paymentReference)}`;

    const init = await initializePaystackTransaction({
      secretKey: paystackCfg.secretKey,
      email: user.email,
      amountMinor,
      currency: hostRequest.currencyCode || 'NGN',
      reference: paymentReference,
      callbackUrl,
      metadata: {
        kind: 'zip_hosting',
        hostingRequestId: hostRequest.id,
        userId: user.id,
        projectName: hostRequest.projectName,
      },
    });

    if (!init.ok || !init.authorizationUrl) {
      await rollbackHostingRequest(hostRequest.id);
      return NextResponse.json(
        { success: false, error: init.error || 'Could not start Paystack payment.' },
        { status: 400, headers: rlHeaders }
      );
    }

    return NextResponse.json(
      {
        success: true,
        authorizationUrl: init.authorizationUrl,
        reference: paymentReference,
        requestId: hostRequest.id,
      },
      { headers: rlHeaders }
    );
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to initialize hosting payment') },
      { status: 500 }
    );
  }
}
