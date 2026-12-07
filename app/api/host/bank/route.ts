import { NextResponse } from 'next/server';
import { getAuthenticatedHostUser } from '@/lib/host-auth';
import { generateNarrationCode, isSafeHttpUrl } from '@/lib/format';
import { isValidHostname } from '@/lib/host-agent';
import type { HostEgressMode, HostRuntimeType, HostStackType } from '@/lib/types';
import {
  countPendingHostingByUser,
  createHostingRequest,
  getBankTransferConfig,
  getHostingRequestByPaymentReference,
} from '@/lib/store';
import {
  checkPersistentRateLimit,
  detectBotPayload,
  getClientIp,
  rateLimitHeaders,
} from '@/lib/rate-limit';
import { notifyHostBankTransferToTelegram } from '@/lib/telegram';
import { safeErrorMessage, verifySameOrigin } from '@/lib/security';

const NARRATION_PATTERN = /^HBT-[A-Z0-9]{6,10}$/;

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
      namespace: 'host-bank-submit',
      key: `${ip}:${user.id}`,
      maxRequests: 8,
      windowMs: 15 * 60_000,
    });
    const rlHeaders = rateLimitHeaders(rate);
    if (!rate.allowed) {
      return NextResponse.json(
        {
          success: false,
          error: `Too many transfer submissions. Please wait ${rate.retryAfterSeconds}s and try again.`,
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
    const rawNarration =
      typeof body?.narrationCode === 'string'
        ? body.narrationCode.trim().toUpperCase()
        : '';
    const transferProof =
      typeof body?.transferProof === 'string'
        ? body.transferProof.trim().slice(0, 200)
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

    const bankCfg = await getBankTransferConfig();
    if (!bankCfg.enabled || !bankCfg.bankName || !bankCfg.accountName || !bankCfg.accountNumber) {
      return NextResponse.json(
        {
          success: false,
          error:
            'Direct Bank Transfer is not configured yet. Please enable Bank Transfer in Admin -> Profile & Settings.',
        },
        { status: 400, headers: rlHeaders }
      );
    }

    const pendingBankHosting = await countPendingHostingByUser(user.id, 'Bank Transfer');
    if (pendingBankHosting >= 3) {
      return NextResponse.json(
        {
          success: false,
          error:
            'You already have 3 unpaid Bank Transfer hosting requests awaiting admin verification. Please wait for confirmation before submitting another.',
        },
        { status: 429, headers: rlHeaders }
      );
    }

    let paymentReference = NARRATION_PATTERN.test(rawNarration)
      ? rawNarration
      : generateNarrationCode('HBT');

    if (rawNarration && NARRATION_PATTERN.test(rawNarration)) {
      const existingByRef = await getHostingRequestByPaymentReference(paymentReference);
      if (existingByRef) {
        return NextResponse.json(
          {
            success: false,
            error:
              'This narration code was already used for another deployment. Click "New Code" to generate a fresh code.',
          },
          { status: 409, headers: rlHeaders }
        );
      }
    } else {
      while (await getHostingRequestByPaymentReference(paymentReference)) {
        paymentReference = generateNarrationCode('HBT');
      }
    }

    let hostRequest;
    try {
      hostRequest = await createHostingRequest({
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
        paymentMethod: 'Bank Transfer',
        ...(transferProof ? { transferProof } : {}),
        paymentReference,
      });
    } catch (insertErr: unknown) {
      const mongoErr = insertErr as { code?: number } | null;
      if (mongoErr?.code === 11000) {
        return NextResponse.json(
          {
            success: false,
            error:
              'This narration code was already used for another deployment. Click "New Code" to generate a fresh code.',
          },
          { status: 409, headers: rlHeaders }
        );
      }
      throw insertErr;
    }

    await notifyHostBankTransferToTelegram(hostRequest);

    return NextResponse.json(
      { success: true, request: hostRequest },
      { headers: rlHeaders }
    );
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to submit bank transfer request') },
      { status: 500 }
    );
  }
}
