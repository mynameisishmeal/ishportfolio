import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import { NextResponse } from 'next/server';
import { getAuthenticatedHostUser } from '@/lib/host-auth';
import {
  deleteUserCloudflareAccount,
  deleteUserCustomDomain,
  getCloudflareAccountSecretById,
  getHostAgentConfig,
  getHostingConfig,
  getHostingRequestById,
  getUserCloudflareAccountSecret,
  listCloudflareAccounts,
  listUserCloudflareAccounts,
  listUserCustomDomains,
  updateHostingRequestCustomDomain,
  upsertUserCloudflareAccount,
  upsertUserCustomDomain,
} from '@/lib/store';
import {
  autoRouteDomainInCloudflare,
  buildCloudflareTokenPopupUrl,
  createOrFindZoneInAccount,
  decryptCloudflareToken,
  encryptCloudflareToken,
  ensureAccountTunnelAndToken,
  extractApexDomain,
  listZonesForAccount,
  maskTokenHint,
  verifyAndDiscoverCloudflareAccount,
} from '@/lib/cloudflare';
import { callHostAgent } from '@/lib/host-agent';
import { safeErrorMessage, verifySameOrigin } from '@/lib/security';

export const dynamic = 'force-dynamic';

const HOSTNAME_RE =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

function isValidHostname(host: string): boolean {
  return HOSTNAME_RE.test(host.trim());
}

/**
 * Fresh public DNS resolver (1.1.1.1 & 8.8.8.8) so newly added DNS/NS records
 * verify in seconds instead of waiting on stale local ISP negative caches.
 */
function createFreshDnsResolver(): dns.Resolver {
  const resolver = new dns.Resolver({ timeout: 3500, tries: 2 });
  resolver.setServers(['1.1.1.1', '8.8.8.8']);
  return resolver;
}

let cachedPlatformNs: { nameservers: string[]; expiresAt: number } | null = null;

function userVerifyToken(userId: string): string {
  const hash = crypto.createHash('sha256').update(`ish-dns:${userId}`).digest('hex').slice(0, 16);
  return `ish-verify=${hash}`;
}

async function resolvePlatformDnsMeta(): Promise<{
  cnameTarget: string;
  nameservers: string[];
  popupUrl: string;
}> {
  const cfg = await getHostingConfig().catch(() => null);
  const base = (cfg?.platformSubdomainBase || '0uth.com').trim().toLowerCase();
  const cnameTarget = (cfg?.customDomainCnameTarget || `edge.${base}`).trim().toLowerCase();
  const popupUrl = buildCloudflareTokenPopupUrl('Custom Domain Auto-Connect');

  if (Array.isArray(cfg?.customDomainNameservers) && cfg.customDomainNameservers.length >= 2) {
    return { cnameTarget, nameservers: cfg.customDomainNameservers.slice(0, 2), popupUrl };
  }

  if (cachedPlatformNs && cachedPlatformNs.expiresAt > Date.now()) {
    return { cnameTarget, nameservers: cachedPlatformNs.nameservers, popupUrl };
  }

  // Auto-discover real Cloudflare nameservers from the Admin's connected Cloudflare account
  const adminAccounts = await listCloudflareAccounts().catch(() => []);
  for (const pub of adminAccounts) {
    const secret = await getCloudflareAccountSecretById(pub.id).catch(() => null);
    if (!secret) continue;
    try {
      const token = decryptCloudflareToken(secret.encryptedToken);
      const listed = await listZonesForAccount(token, secret.cfAccountId);
      const ns = listed.zones.find(z => z.nameServers.length >= 2)?.nameServers;
      if (ns && ns.length >= 2) {
        cachedPlatformNs = { nameservers: ns.slice(0, 2), expiresAt: Date.now() + 5 * 60 * 1000 };
        return { cnameTarget, nameservers: ns.slice(0, 2), popupUrl };
      }
    } catch {
      // Try next account
    }
  }

  return { cnameTarget, nameservers: [], popupUrl };
}

export async function GET(request: Request) {
  try {
    const user = await getAuthenticatedHostUser(request);
    const meta = await resolvePlatformDnsMeta();

    if (!user) {
      return NextResponse.json({
        success: true,
        authenticated: false,
        accounts: [],
        savedDomains: [],
        ...meta,
        verifyToken: '',
      });
    }

    const { searchParams } = new URL(request.url);
    const accountId = (searchParams.get('accountId') || '').trim();
    const [accounts, savedDomains] = await Promise.all([
      listUserCloudflareAccounts(user.id),
      listUserCustomDomains(user.id),
    ]);
    const verifyToken = userVerifyToken(user.id);

    if (accountId) {
      const secretDoc = await getUserCloudflareAccountSecret(user.id, accountId);
      if (!secretDoc) {
        return NextResponse.json(
          { success: false, error: 'Connected Cloudflare account not found.' },
          { status: 404 }
        );
      }
      const token = decryptCloudflareToken(secretDoc.encryptedToken);
      const discovered = await listZonesForAccount(token, secretDoc.cfAccountId);
      if (!discovered.ok) {
        return NextResponse.json(
          { success: false, error: discovered.error || 'Could not load your Cloudflare domains.' },
          { status: 502 }
        );
      }
      return NextResponse.json({
        success: true,
        authenticated: true,
        accounts,
        savedDomains,
        zones: discovered.zones,
        ...meta,
        verifyToken,
      });
    }

    return NextResponse.json({
      success: true,
      authenticated: true,
      accounts,
      savedDomains,
      ...meta,
      verifyToken,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to load custom domain settings') },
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
        { success: false, error: 'Sign in first to configure a custom domain.' },
        { status: 401 }
      );
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const action = typeof body?.action === 'string' ? body.action.trim() : '';

    // 1. Connect user's own Cloudflare account via pre-filled API token popup
    if (action === 'connect_cloudflare') {
      const apiToken = typeof body?.apiToken === 'string' ? body.apiToken.trim() : '';
      const label = typeof body?.label === 'string' ? body.label.trim() : '';
      if (apiToken.length < 20) {
        return NextResponse.json(
          { success: false, error: 'Please paste a valid Cloudflare API token.' },
          { status: 400 }
        );
      }

      const discovery = await verifyAndDiscoverCloudflareAccount(apiToken);
      if (!discovery.ok || discovery.accounts.length === 0) {
        return NextResponse.json(
          { success: false, error: discovery.error || 'Could not verify your Cloudflare token.' },
          { status: 400 }
        );
      }

      const cfAcct = discovery.accounts[0];
      const acctZones = discovery.zones.filter(
        z => !z.accountId || z.accountId === cfAcct.id
      );

      const saved = await upsertUserCloudflareAccount({
        userId: user.id,
        label: label || cfAcct.name || 'My Cloudflare',
        cfAccountId: cfAcct.id,
        cfAccountName: cfAcct.name,
        encryptedToken: encryptCloudflareToken(apiToken),
        tokenHint: maskTokenHint(apiToken),
        zonesCount: acctZones.length,
      });

      const accounts = await listUserCloudflareAccounts(user.id);
      return NextResponse.json({
        success: true,
        account: saved,
        accounts,
        zones: acctZones,
      });
    }

    // 2. Method 2: Verify user's CNAME / A + TXT DNS records pointing to our server
    if (action === 'verify_dns') {
      const rawDomain = typeof body?.domain === 'string' ? body.domain.trim().toLowerCase() : '';
      if (!isValidHostname(rawDomain)) {
        return NextResponse.json(
          { success: false, error: 'Enter a valid domain name (e.g. app.yourdomain.com).' },
          { status: 400 }
        );
      }
      const meta = await resolvePlatformDnsMeta();
      const expectedToken = userVerifyToken(user.id);
      const freshDns = createFreshDnsResolver();

      const [cnamesRes, aRes, aaaaRes, txtSubRes, txtRootRes] = await Promise.allSettled([
        freshDns.resolveCname(rawDomain),
        freshDns.resolve4(rawDomain),
        freshDns.resolve6(rawDomain),
        freshDns.resolveTxt(`_ish-verify.${rawDomain}`),
        freshDns.resolveTxt(rawDomain),
      ]);

      const cnames =
        cnamesRes.status === 'fulfilled'
          ? cnamesRes.value.map(c => c.toLowerCase().replace(/\.$/, ''))
          : [];
      const aRecords = aRes.status === 'fulfilled' ? aRes.value : [];
      const aaaaRecords = aaaaRes.status === 'fulfilled' ? aaaaRes.value : [];
      const txtRecords = [
        ...(txtSubRes.status === 'fulfilled' ? txtSubRes.value.map(r => r.join('')) : []),
        ...(txtRootRes.status === 'fulfilled' ? txtRootRes.value.map(r => r.join('')) : []),
      ];

      const cleanTarget = meta.cnameTarget.replace(/\.$/, '');
      const cnameMatched =
        cnames.some(c => c === cleanTarget || c.endsWith('.cfargotunnel.com')) ||
        (aRecords.length > 0 && cnames.length === 0 && cleanTarget.includes('.'));
      const txtMatched = txtRecords.some(t => t.includes(expectedToken));
      const verified =
        cnames.some(c => c === cleanTarget || c.endsWith('.cfargotunnel.com')) ||
        (txtMatched && (aRecords.length > 0 || aaaaRecords.length > 0 || cnames.length > 0));

      let savedDomain = null;
      if (verified) {
        savedDomain = await upsertUserCustomDomain({
          userId: user.id,
          domain: rawDomain,
          method: 'dns_records',
          verifyToken: expectedToken,
          verified: true,
        });
      }
      const savedDomains = await listUserCustomDomains(user.id);

      return NextResponse.json({
        success: true,
        domain: rawDomain,
        verified,
        cnameMatched,
        txtMatched,
        savedDomain,
        savedDomains,
        detected: { cnames, aRecords, txtCount: txtRecords.length },
        message: verified
          ? `DNS verified and saved ${rawDomain} to your account!`
          : !cnameMatched && !txtMatched
            ? `Not detected yet. Point CNAME -> ${meta.cnameTarget} and add TXT _ish-verify -> ${expectedToken}, then re-check.`
            : !txtMatched
              ? `Domain resolves, add TXT record _ish-verify.${rawDomain} = "${expectedToken}" to verify ownership.`
              : `Ownership TXT verified! Point your CNAME record to ${meta.cnameTarget} to finish.`,
      });
    }

    // 2b. Save a user's selected Cloudflare domain to their account
    if (action === 'save_domain') {
      const rawDomain = typeof body?.domain === 'string' ? body.domain.trim().toLowerCase() : '';
      const method =
        body?.method === 'cloudflare_connect' ||
        body?.method === 'nameservers' ||
        body?.method === 'dns_records'
          ? body.method
          : 'cloudflare_connect';
      if (!isValidHostname(rawDomain)) {
        return NextResponse.json(
          { success: false, error: 'Enter a valid domain name.' },
          { status: 400 }
        );
      }
      const savedDomain = await upsertUserCustomDomain({
        userId: user.id,
        domain: rawDomain,
        method,
        cfAccountId: typeof body?.cfAccountId === 'string' ? body.cfAccountId : undefined,
        cfZoneId: typeof body?.cfZoneId === 'string' ? body.cfZoneId : undefined,
        nameservers: Array.isArray(body?.nameservers)
          ? body.nameservers.filter((n): n is string => typeof n === 'string')
          : undefined,
        verified: Boolean(body?.verified),
      });
      const savedDomains = await listUserCustomDomains(user.id);
      return NextResponse.json({ success: true, savedDomain, savedDomains });
    }

    // 3. Method 3: Get / provision our Cloudflare Nameservers for a user's domain
    if (action === 'setup_nameservers') {
      const rawDomain = typeof body?.domain === 'string' ? body.domain.trim().toLowerCase() : '';
      if (!isValidHostname(rawDomain)) {
        return NextResponse.json(
          { success: false, error: 'Enter a valid domain name (e.g. yourdomain.com).' },
          { status: 400 }
        );
      }

      const apex = extractApexDomain(rawDomain);
      const adminAccounts = await listCloudflareAccounts();
      let nameservers: string[] = [];
      let zoneId = '';
      let zoneStatus = 'pending';
      let autoProvisioned = false;

      if (adminAccounts.length > 0) {
        const primarySecret = await getCloudflareAccountSecretById(adminAccounts[0].id);
        if (primarySecret) {
          const token = decryptCloudflareToken(primarySecret.encryptedToken);
          const provisioned = await createOrFindZoneInAccount({
            token,
            cfAccountId: primarySecret.cfAccountId,
            domain: apex,
          });
          nameservers = provisioned.nameServers;
          zoneId = provisioned.zoneId || '';
          zoneStatus = provisioned.status || 'pending';
          autoProvisioned = provisioned.ok;
        }
      }

      if (nameservers.length < 2) {
        const meta = await resolvePlatformDnsMeta();
        nameservers = meta.nameservers;
      }

      if (nameservers.length < 2) {
        return NextResponse.json(
          {
            success: false,
            error:
              'Platform nameservers are not configured yet. Please use "Connect Cloudflare" or "Point DNS" instead.',
          },
          { status: 503 }
        );
      }

      const savedDomain = await upsertUserCustomDomain({
        userId: user.id,
        domain: rawDomain,
        method: 'nameservers',
        cfZoneId: zoneId || undefined,
        nameservers: nameservers.slice(0, 2),
        verified: zoneStatus === 'active',
      });
      const savedDomains = await listUserCustomDomains(user.id);

      return NextResponse.json({
        success: true,
        apexDomain: apex,
        nameservers: nameservers.slice(0, 2),
        zoneId,
        zoneStatus,
        autoProvisioned,
        savedDomain,
        savedDomains,
      });
    }

    // 4. Method 3 Verify: Live NS lookup against our assigned nameservers
    if (action === 'verify_nameservers') {
      const rawDomain = typeof body?.domain === 'string' ? body.domain.trim().toLowerCase() : '';
      if (!isValidHostname(rawDomain)) {
        return NextResponse.json(
          { success: false, error: 'Enter a valid domain name.' },
          { status: 400 }
        );
      }
      const apex = extractApexDomain(rawDomain);
      const expected = Array.isArray(body?.expectedNameservers)
        ? body.expectedNameservers
            .filter((n): n is string => typeof n === 'string' && n.trim().length > 0)
            .map(n => n.trim().toLowerCase().replace(/\.$/, ''))
        : (await resolvePlatformDnsMeta()).nameservers.map(n => n.toLowerCase().replace(/\.$/, ''));

      let detected: string[] = [];
      const freshDns = createFreshDnsResolver();
      try {
        detected = (await freshDns.resolveNs(apex)).map(n => n.toLowerCase().replace(/\.$/, ''));
      } catch {
        detected = [];
      }

      const verified =
        expected.length >= 2 &&
        expected.every(ns => detected.includes(ns));

      if (verified) {
        await upsertUserCustomDomain({
          userId: user.id,
          domain: rawDomain,
          method: 'nameservers',
          nameservers: expected.slice(0, 2),
          verified: true,
        });
      }
      const savedDomains = await listUserCustomDomains(user.id);

      return NextResponse.json({
        success: true,
        apexDomain: apex,
        verified,
        savedDomains,
        detectedNameservers: detected,
        expectedNameservers: expected,
        message: verified
          ? `Nameservers verified and saved ${rawDomain} to your account!`
          : detected.length > 0
            ? `Currently seeing: ${detected.join(', ')}. Update your registrar NS records to ${expected.join(' & ')} and retry (can take a few minutes).`
            : `No NS records detected for ${apex} yet. Update your registrar nameservers and retry.`,
      });
    }

    // 5. Auto-route a PAID request's custom domain (Cloudflare Connect or Nameservers)
    if (action === 'route_paid_domain') {
      const requestId = typeof body?.requestId === 'string' ? body.requestId.trim() : '';
      const reqDoc = await getHostingRequestById(requestId);
      if (!reqDoc || reqDoc.userId !== user.id) {
        return NextResponse.json({ success: false, error: 'Hosting request not found.' }, { status: 404 });
      }
      if (reqDoc.paymentStatus !== 'paid') {
        return NextResponse.json(
          { success: false, error: 'Complete payment before activating automatic domain routing.' },
          { status: 400 }
        );
      }
      if (!reqDoc.customDomain) {
        return NextResponse.json(
          { success: false, error: 'This request has no custom domain configured.' },
          { status: 400 }
        );
      }

      if (
        reqDoc.customDomainMethod === 'cloudflare_connect' &&
        reqDoc.customDomainCfAccountId &&
        reqDoc.customDomainCfZoneId
      ) {
        const userCf = await getUserCloudflareAccountSecret(
          user.id,
          reqDoc.customDomainCfAccountId
        );
        if (!userCf) {
          return NextResponse.json(
            { success: false, error: 'Your connected Cloudflare account was disconnected. Reconnect it first.' },
            { status: 404 }
          );
        }

        const token = decryptCloudflareToken(userCf.encryptedToken);
        const agentCfg = await getHostAgentConfig();
        let tunnelId = userCf.tunnelId || '';
        let containerName = userCf.connectorContainer || '';

        if (!tunnelId || !containerName) {
          const ensured = await ensureAccountTunnelAndToken({
            token,
            cfAccountId: userCf.cfAccountId,
            existingTunnelId: tunnelId || undefined,
            tunnelName: `ish-user-${userCf.id.toLowerCase().slice(-6)}`,
          });
          if (!ensured.ok || !ensured.tunnelId || !ensured.connectorToken) {
            return NextResponse.json(
              { success: false, error: ensured.error || 'Could not create Cloudflare Tunnel.' },
              { status: 502 }
            );
          }
          tunnelId = ensured.tunnelId;
          if (agentCfg.enabled && agentCfg.baseUrl) {
            const agentRes = await callHostAgent<{ success: boolean; containerName?: string }>(
              agentCfg,
              'POST',
              '/api/tunnels/connect',
              {
                accountKey: `u-${userCf.id.toLowerCase().replace(/[^a-z0-9]/g, '').slice(-10)}`,
                tunnelToken: ensured.connectorToken,
              },
              95_000
            );
            if (agentRes.ok && agentRes.data?.containerName) {
              containerName = agentRes.data.containerName;
            }
          }
          await upsertUserCloudflareAccount({
            ...userCf,
            tunnelId,
            tunnelName: ensured.tunnelName || userCf.tunnelName,
            connectorContainer: containerName || undefined,
          });
        }

        const routed = await autoRouteDomainInCloudflare({
          token,
          cfAccountId: userCf.cfAccountId,
          tunnelId,
          zoneId: reqDoc.customDomainCfZoneId,
          domain: reqDoc.customDomain,
          mode: 'exclusive_apex',
          targetService: 'http://127.0.0.1:4191',
        });
        if (!routed.ok) {
          return NextResponse.json(
            { success: false, error: routed.error || 'Could not configure Cloudflare DNS/Tunnel.' },
            { status: 502 }
          );
        }

        const updated = await updateHostingRequestCustomDomain(user.id, reqDoc.id, {
          customDomainVerified: true,
        });
        return NextResponse.json({
          success: true,
          routedHostname: routed.routedHostname,
          request: updated,
        });
      }

      return NextResponse.json(
        { success: false, error: 'Use DNS or Nameserver verification for this domain setup mode.' },
        { status: 400 }
      );
    }

    return NextResponse.json({ success: false, error: 'Unknown custom domain action.' }, { status: 400 });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Custom domain request failed') },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  try {
    const csrfError = verifySameOrigin(request);
    if (csrfError) {
      return NextResponse.json({ success: false, error: csrfError }, { status: 403 });
    }
    const user = await getAuthenticatedHostUser(request);
    if (!user) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }
    const { searchParams } = new URL(request.url);
    const domainId = (searchParams.get('domainId') || '').trim();
    if (domainId) {
      await deleteUserCustomDomain(user.id, domainId);
      const savedDomains = await listUserCustomDomains(user.id);
      return NextResponse.json({ success: true, savedDomains });
    }

    const id = (searchParams.get('id') || '').trim();
    if (!id) {
      return NextResponse.json({ success: false, error: 'Missing id.' }, { status: 400 });
    }
    await deleteUserCloudflareAccount(user.id, id);
    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to disconnect Cloudflare account') },
      { status: 500 }
    );
  }
}
