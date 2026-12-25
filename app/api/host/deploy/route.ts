import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '@/lib/auth';
import { getAuthenticatedHostUser } from '@/lib/host-auth';
import {
  getCloudflareAccountSecretById,
  getHostAgentConfig,
  getHostingRequestById,
  getUserCloudflareAccountSecret,
  listCloudflareAccounts,
  readHostingZipBuffer,
  updateHostingRequestAdmin,
  updateHostingRequestCustomDomain,
  upsertUserCloudflareAccount,
} from '@/lib/store';
import {
  autoRouteDomainInCloudflare,
  decryptCloudflareToken,
  ensureAccountTunnelAndToken,
} from '@/lib/cloudflare';
import { callHostAgent } from '@/lib/host-agent';
import { deployToWasmerFallbackWorker } from '@/lib/wasmer-fallback';
import { validateZipSecurity } from '@/lib/zip-security';
import { safeErrorMessage, verifySameOrigin } from '@/lib/security';

export async function POST(request: Request) {
  try {
    const csrfError = verifySameOrigin(request);
    if (csrfError) {
      return NextResponse.json({ success: false, error: csrfError }, { status: 403 });
    }

    const [user, isAdmin] = await Promise.all([
      getAuthenticatedHostUser(request),
      isAdminAuthenticated(),
    ]);
    if (!user && !isAdmin) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const requestId = typeof body?.requestId === 'string' ? body.requestId.trim() : '';
    const envText = typeof body?.envText === 'string' ? body.envText : undefined;
    if (!requestId) {
      return NextResponse.json({ success: false, error: 'Missing requestId.' }, { status: 400 });
    }

    const reqDoc = await getHostingRequestById(requestId);
    if (!reqDoc || (!isAdmin && reqDoc.userId !== user?.id)) {
      return NextResponse.json({ success: false, error: 'Hosting request not found.' }, { status: 404 });
    }
    if (reqDoc.paymentStatus !== 'paid') {
      return NextResponse.json(
        { success: false, error: 'Payment must be confirmed before deploying.' },
        { status: 400 }
      );
    }
    if (!reqDoc.zipFileId) {
      return NextResponse.json(
        { success: false, error: 'Upload a .zip file before deploying.' },
        { status: 400 }
      );
    }

    const zipBuffer = await readHostingZipBuffer(reqDoc.zipFileId);
    if (!zipBuffer) {
      return NextResponse.json(
        { success: false, error: 'Uploaded ZIP not found in storage.' },
        { status: 404 }
      );
    }

    const sec = validateZipSecurity(zipBuffer);
    if (!sec.ok) {
      return NextResponse.json(
        { success: false, error: sec.error || 'ZIP failed security validation.' },
        { status: 400 }
      );
    }

    // Build a globally unique slug per hosting request so tenants can never overwrite each other
    const nameSlug = reqDoc.projectName
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24) || 'app';
    const idSuffix = reqDoc.id
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(-8);
    const slug = `${nameSlug}-${idSuffix}`.slice(0, 40);

    const engine = reqDoc.engine || 'offshore';
    const stackType = reqDoc.stackType || sec.inspection.detectedStack || 'static';
    const hostname = reqDoc.customDomain || reqDoc.assignedHostname || '';
    const agentCfg = await getHostAgentConfig();
    const zipBase64 = zipBuffer.toString('base64');

    // Auto-wire custom domain in Cloudflare (user's Cloudflare Connect or managed Nameservers) when deploying!
    if (reqDoc.domainMode === 'custom_domain' && reqDoc.customDomain && agentCfg.enabled && agentCfg.baseUrl) {
      try {
        if (
          reqDoc.customDomainMethod === 'cloudflare_connect' &&
          reqDoc.customDomainCfAccountId &&
          reqDoc.customDomainCfZoneId
        ) {
          const userCf = await getUserCloudflareAccountSecret(
            reqDoc.userId,
            reqDoc.customDomainCfAccountId
          );
          if (userCf) {
            const token = decryptCloudflareToken(userCf.encryptedToken);
            let tunnelId = userCf.tunnelId || '';
            let containerName = userCf.connectorContainer || '';
            if (!tunnelId || !containerName) {
              const ensured = await ensureAccountTunnelAndToken({
                token,
                cfAccountId: userCf.cfAccountId,
                existingTunnelId: tunnelId || undefined,
                tunnelName: `ish-user-${userCf.id.toLowerCase().slice(-6)}`,
              });
              if (ensured.ok && ensured.tunnelId && ensured.connectorToken) {
                tunnelId = ensured.tunnelId;
                const connRes = await callHostAgent<{ success: boolean; containerName?: string }>(
                  agentCfg,
                  'POST',
                  '/api/tunnels/connect',
                  {
                    accountKey: `u-${userCf.id.toLowerCase().replace(/[^a-z0-9]/g, '').slice(-10)}`,
                    tunnelToken: ensured.connectorToken,
                  },
                  95_000
                );
                if (connRes.ok && connRes.data?.containerName) {
                  containerName = connRes.data.containerName;
                }
                await upsertUserCloudflareAccount({
                  ...userCf,
                  tunnelId,
                  tunnelName: ensured.tunnelName || userCf.tunnelName,
                  connectorContainer: containerName || undefined,
                });
              }
            }
            if (tunnelId) {
              const routed = await autoRouteDomainInCloudflare({
                token,
                cfAccountId: userCf.cfAccountId,
                tunnelId,
                zoneId: reqDoc.customDomainCfZoneId,
                domain: reqDoc.customDomain,
                mode: 'exclusive_apex',
                targetService: 'http://127.0.0.1:4191',
              });
              if (routed.ok) {
                await updateHostingRequestCustomDomain(reqDoc.userId, reqDoc.id, {
                  customDomainVerified: true,
                });
              }
            }
          }
        } else if (reqDoc.customDomainMethod === 'nameservers' && reqDoc.customDomainCfZoneId) {
          const adminAccts = await listCloudflareAccounts();
          if (adminAccts[0]) {
            const secret = await getCloudflareAccountSecretById(adminAccts[0].id);
            if (secret?.tunnelId) {
              const token = decryptCloudflareToken(secret.encryptedToken);
              await autoRouteDomainInCloudflare({
                token,
                cfAccountId: secret.cfAccountId,
                tunnelId: secret.tunnelId,
                zoneId: reqDoc.customDomainCfZoneId,
                domain: reqDoc.customDomain,
                mode: 'exclusive_apex',
                targetService: 'http://127.0.0.1:4191',
              });
            }
          }
        }
      } catch {
        // Non-fatal: container deployment still proceeds and user can re-trigger routing anytime
      }
    }

    if (agentCfg.enabled && agentCfg.baseUrl) {
      const agentRes = await callHostAgent<{
        success?: boolean;
        ok?: boolean;
        url?: string;
        engine?: 'ubuntu_wasmer_cli' | 'ubuntu_docker';
        vpnAttached?: boolean;
        vpnSlot?: number | null;
        vpnRegion?: string;
        vpnExitIp?: string;
        buildPlan?: import('@/lib/types').HostBuildPlan;
        buildLog?: string;
        error?: string;
      }>(
        agentCfg,
        'POST',
        '/api/deploy/zip',
        {
          slug,
          engine,
          stackType,
          zipBase64,
          hostname,
          ...(envText !== undefined ? { envText } : {}),
          vpnRegion: reqDoc.egressMode === 'vpn' ? (reqDoc.vpnCountry || '').toLowerCase() : '',
          vpnProfile: reqDoc.egressMode === 'vpn' ? (reqDoc.vpnCountry || '').toLowerCase() : '',
        },
        300_000
      );

      if (agentRes.ok && agentRes.data) {
        const buildPlan = agentRes.data.buildPlan;
        const hasPublicLiveUrl = Boolean(
          agentRes.data.url &&
            /^https?:\/\//i.test(agentRes.data.url) &&
            !agentRes.data.url.includes('127.0.0.1') &&
            !/^http:\/\/172\./i.test(agentRes.data.url)
        );
        if (hasPublicLiveUrl && agentRes.data.url) {
          const updated = await updateHostingRequestAdmin(reqDoc.id, {
            hostingStatus: 'live',
            liveUrl: agentRes.data.url,
            ...(buildPlan ? { buildPlan } : {}),
            deploymentError: '',
          });
          return NextResponse.json({
            success: true,
            deployEngineUsed:
              agentRes.data.engine || (engine === 'onshore' ? 'ubuntu_wasmer_cli' : 'ubuntu_docker'),
            url: agentRes.data.url,
            vpnAttached: Boolean(agentRes.data.vpnAttached),
            vpnRegion: agentRes.data.vpnRegion || '',
            buildPlan,
            request: updated,
          });
        }
        if (agentRes.data.vpnAttached) {
          const updated = await updateHostingRequestAdmin(reqDoc.id, {
            hostingStatus: 'in_review',
            ...(buildPlan ? { buildPlan } : {}),
            deploymentError: '',
          });
          return NextResponse.json({
            success: true,
            queued: true,
            deployEngineUsed: 'ubuntu_docker',
            buildPlan,
            message:
              'Container built & started on dedicated location profile; finalizing public HTTPS route.',
            request: updated,
          });
        }
        const updated = await updateHostingRequestAdmin(reqDoc.id, {
          hostingStatus: 'in_review',
          ...(buildPlan ? { buildPlan } : {}),
          deploymentError: '',
        });
        return NextResponse.json({
          success: true,
          queued: true,
          deployEngineUsed:
            agentRes.data.engine || (engine === 'onshore' ? 'ubuntu_wasmer_cli' : 'ubuntu_docker'),
          buildPlan,
          message: 'Container built & deployed on host; public HTTPS domain binding is pending verification.',
          request: updated,
        });
      }

      // Surface Offshore build / validation errors directly instead of pretending the host is offline
      if (engine === 'offshore' && agentRes.status >= 400) {
        const errMsg = agentRes.data?.error || agentRes.error || 'Offshore build/deployment failed.';
        await updateHostingRequestAdmin(reqDoc.id, {
          ...(agentRes.data?.buildPlan ? { buildPlan: agentRes.data.buildPlan } : {}),
          deploymentError: errMsg,
        }).catch(() => {});
        return NextResponse.json(
          {
            success: false,
            error: errMsg,
            ...(agentRes.data?.buildPlan ? { buildPlan: agentRes.data.buildPlan } : {}),
            ...(agentRes.data?.buildLog ? { buildLog: agentRes.data.buildLog } : {}),
          },
          { status: agentRes.status >= 500 ? 502 : agentRes.status }
        );
      }
    }

    // Fallback runner for Onshore (Wasmer) if Ubuntu is offline
    if (engine === 'onshore') {
      const fallback = await deployToWasmerFallbackWorker({
        slug,
        stackType,
        zipBase64,
        hostname,
      });
      if (fallback.ok && fallback.url) {
        const updated = await updateHostingRequestAdmin(reqDoc.id, {
          hostingStatus: 'live',
          liveUrl: fallback.url,
        });
        return NextResponse.json({
          success: true,
          deployEngineUsed: 'wasmer_graphql_fallback',
          url: fallback.url,
          request: updated,
        });
      }
      return NextResponse.json(
        {
          success: false,
          queued: Boolean(fallback.queued),
          error: fallback.error || 'Onshore deployment queued.',
        },
        { status: fallback.queued ? 202 : 502 }
      );
    }

    return NextResponse.json(
      {
        success: false,
        queued: true,
        error:
          'Host server is currently offline. Your ZIP is safely saved and queued for Offshore deployment.',
      },
      { status: 202 }
    );
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Auto-deploy failed') },
      { status: 500 }
    );
  }
}
