import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '@/lib/auth';
import {
  appendHostAuditEvent,
  deleteCloudflareAccount,
  getCloudflareAccountSecretById,
  getHostAgentConfig,
  listCloudflareAccounts,
  listHostPoolDomains,
  setCloudflareExcludedDomain,
  updateHostPoolDomainHealth,
  upsertCloudflareAccount,
  upsertHostPoolDomain,
} from '@/lib/store';
import {
  autoRouteDomainInCloudflare,
  buildCloudflareTokenPopupUrl,
  decryptCloudflareToken,
  encryptCloudflareToken,
  ensureAccountTunnelAndToken,
  listZonesForAccount,
  maskTokenHint,
  verifyAndDiscoverCloudflareAccount,
} from '@/lib/cloudflare';
import { callHostAgent } from '@/lib/host-agent';
import { probeSinglePoolDomain } from '@/lib/domain-health';
import { safeErrorMessage, verifySameOrigin } from '@/lib/security';
import type { HostPoolDomainMode } from '@/lib/types';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    if (!(await isAdminAuthenticated())) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const accountId = (searchParams.get('accountId') || '').trim();
    const accounts = await listCloudflareAccounts();
    const popupUrl = buildCloudflareTokenPopupUrl();

    if (accountId) {
      const secretDoc = await getCloudflareAccountSecretById(accountId);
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
          {
            success: false,
            error: discovered.error || 'Could not list domains from Cloudflare.',
            accounts,
            popupUrl,
          },
          { status: 502 }
        );
      }
      return NextResponse.json({
        success: true,
        accounts,
        popupUrl,
        zones: discovered.zones,
        tunnels: discovered.tunnels,
      });
    }

    return NextResponse.json({
      success: true,
      accounts,
      popupUrl,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to load Cloudflare accounts') },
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
    if (!(await isAdminAuthenticated())) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const action = typeof body?.action === 'string' ? body.action.trim() : '';

    // 1. Connect & verify a Cloudflare account via API token
    if (action === 'connect') {
      const token = typeof body?.apiToken === 'string' ? body.apiToken.trim() : '';
      const label = typeof body?.label === 'string' ? body.label.trim() : '';
      const isPrimaryHostTunnel = Boolean(body?.isPrimaryHostTunnel);

      if (token.length < 20) {
        return NextResponse.json(
          { success: false, error: 'Please paste a valid Cloudflare API Token.' },
          { status: 400 }
        );
      }

      const discovery = await verifyAndDiscoverCloudflareAccount(token);
      if (!discovery.ok || discovery.accounts.length === 0) {
        return NextResponse.json(
          { success: false, error: discovery.error || 'Could not verify Cloudflare token.' },
          { status: 400 }
        );
      }

      const cfAcct = discovery.accounts[0];
      const acctZones = discovery.zones.filter(
        z => !z.accountId || z.accountId === cfAcct.id
      );
      const healthyTunnel =
        discovery.tunnels.find(t => t.status === 'healthy') || discovery.tunnels[0];

      const saved = await upsertCloudflareAccount({
        label: label || cfAcct.name || 'Cloudflare Account',
        cfAccountId: cfAcct.id,
        cfAccountName: cfAcct.name,
        encryptedToken: encryptCloudflareToken(token),
        tokenHint: maskTokenHint(token),
        tunnelId: healthyTunnel?.id,
        tunnelName: healthyTunnel?.name,
        isPrimaryHostTunnel: isPrimaryHostTunnel || healthyTunnel?.status === 'healthy',
        zonesCount: acctZones.length,
      });

      await appendHostAuditEvent({
        actor: 'admin',
        action: 'cloudflare.connect',
        targetType: 'domain',
        targetId: saved.cfAccountName,
        result: 'success',
        summary: `Connected Cloudflare account "${saved.label}" (${acctZones.length} domain(s) discovered).`,
      }).catch(() => {});

      const accounts = await listCloudflareAccounts();
      return NextResponse.json({
        success: true,
        account: saved,
        accounts,
        zones: acctZones,
        tunnels: discovery.tunnels,
      });
    }

    // 2. Select an existing tunnel on a connected account
    if (action === 'select_tunnel') {
      const accountId = typeof body?.accountId === 'string' ? body.accountId.trim() : '';
      const tunnelId = typeof body?.tunnelId === 'string' ? body.tunnelId.trim() : '';
      const tunnelName = typeof body?.tunnelName === 'string' ? body.tunnelName.trim() : '';
      const secretDoc = await getCloudflareAccountSecretById(accountId);
      if (!secretDoc) {
        return NextResponse.json({ success: false, error: 'Account not found.' }, { status: 404 });
      }
      const updated = await upsertCloudflareAccount({
        ...secretDoc,
        tunnelId,
        tunnelName,
      });
      return NextResponse.json({ success: true, account: updated });
    }

    // 3. Provision & start an isolated extra-account cloudflared connector container on Ubuntu
    if (action === 'provision_tunnel') {
      const accountId = typeof body?.accountId === 'string' ? body.accountId.trim() : '';
      const secretDoc = await getCloudflareAccountSecretById(accountId);
      if (!secretDoc) {
        return NextResponse.json({ success: false, error: 'Account not found.' }, { status: 404 });
      }
      const agentCfg = await getHostAgentConfig();
      if (!agentCfg.enabled || !agentCfg.baseUrl) {
        return NextResponse.json(
          { success: false, error: 'Ubuntu Host Agent is not connected.' },
          { status: 503 }
        );
      }

      const token = decryptCloudflareToken(secretDoc.encryptedToken);
      const ensured = await ensureAccountTunnelAndToken({
        token,
        cfAccountId: secretDoc.cfAccountId,
        existingTunnelId: secretDoc.tunnelId,
        tunnelName: `ish-pool-${secretDoc.id.toLowerCase().slice(-6)}`,
      });
      if (!ensured.ok || !ensured.tunnelId || !ensured.connectorToken) {
        return NextResponse.json(
          { success: false, error: ensured.error || 'Could not provision Cloudflare Tunnel.' },
          { status: 502 }
        );
      }

      const agentRes = await callHostAgent<{ success: boolean; containerName?: string; error?: string }>(
        agentCfg,
        'POST',
        '/api/tunnels/connect',
        {
          accountKey: secretDoc.id.toLowerCase().replace(/[^a-z0-9]/g, '').slice(-12),
          tunnelToken: ensured.connectorToken,
        },
        95_000
      );
      if (!agentRes.ok || !agentRes.data?.containerName) {
        return NextResponse.json(
          {
            success: false,
            error:
              agentRes.error ||
              'Failed to start extra cloudflared container on Ubuntu (ensure updated server.mjs is pushed).',
          },
          { status: 502 }
        );
      }

      const updated = await upsertCloudflareAccount({
        ...secretDoc,
        tunnelId: ensured.tunnelId,
        tunnelName: ensured.tunnelName,
        connectorContainer: agentRes.data.containerName,
      });

      await appendHostAuditEvent({
        actor: 'admin',
        action: 'cloudflare.provision_tunnel',
        targetType: 'domain',
        targetId: updated.cfAccountName,
        result: 'success',
        summary: `Started Ubuntu connector "${agentRes.data.containerName}" for Cloudflare account "${updated.label}".`,
      }).catch(() => {});

      const accounts = await listCloudflareAccounts();
      return NextResponse.json({ success: true, account: updated, accounts });
    }

    // 4. Import a Cloudflare zone into host_domain_pool + auto-configure Tunnel ingress & DNS CNAME
    if (action === 'import_route') {
      const accountId = typeof body?.accountId === 'string' ? body.accountId.trim() : '';
      const zoneId = typeof body?.zoneId === 'string' ? body.zoneId.trim() : '';
      const domain = typeof body?.domain === 'string' ? body.domain.trim().toLowerCase() : '';
      const mode: HostPoolDomainMode =
        body?.mode === 'exclusive_apex' ? 'exclusive_apex' : 'shared_subdomains';
      const addonFee = Math.max(0, Number(body?.addonFee ?? 0) || 0);
      const expiresAt = typeof body?.expiresAt === 'string' ? body.expiresAt.trim() : '';

      const secretDoc = await getCloudflareAccountSecretById(accountId);
      if (!secretDoc) {
        return NextResponse.json(
          { success: false, error: 'Connected Cloudflare account not found.' },
          { status: 404 }
        );
      }
      if (!zoneId || !domain) {
        return NextResponse.json(
          { success: false, error: 'zoneId and domain are required.' },
          { status: 400 }
        );
      }

      const token = decryptCloudflareToken(secretDoc.encryptedToken);
      let tunnelId = secretDoc.tunnelId || '';

      // If this account has no tunnel yet, or is a secondary account without a running Ubuntu connector,
      // automatically create/reuse its tunnel and start the isolated cf-pool-<key> connector on Ubuntu!
      const needsConnector =
        !tunnelId || (!secretDoc.isPrimaryHostTunnel && !secretDoc.connectorContainer);
      if (needsConnector) {
        const agentCfg = await getHostAgentConfig();
        const ensured = await ensureAccountTunnelAndToken({
          token,
          cfAccountId: secretDoc.cfAccountId,
          existingTunnelId: tunnelId || undefined,
          tunnelName: `ish-pool-${secretDoc.id.toLowerCase().slice(-6)}`,
        });
        if (!ensured.ok || !ensured.tunnelId || !ensured.connectorToken) {
          return NextResponse.json(
            { success: false, error: ensured.error || 'Could not auto-provision tunnel for this account.' },
            { status: 502 }
          );
        }
        tunnelId = ensured.tunnelId;
        let containerName = secretDoc.connectorContainer;
        if (agentCfg.enabled && agentCfg.baseUrl) {
          const agentRes = await callHostAgent<{ success: boolean; containerName?: string }>(
            agentCfg,
            'POST',
            '/api/tunnels/connect',
            {
              accountKey: secretDoc.id.toLowerCase().replace(/[^a-z0-9]/g, '').slice(-12),
              tunnelToken: ensured.connectorToken,
            },
            95_000
          );
          if (agentRes.ok && agentRes.data?.containerName) {
            containerName = agentRes.data.containerName;
          }
        }
        await upsertCloudflareAccount({
          ...secretDoc,
          tunnelId,
          tunnelName: ensured.tunnelName || secretDoc.tunnelName,
          connectorContainer: containerName,
        });
      }

      const routed = await autoRouteDomainInCloudflare({
        token,
        cfAccountId: secretDoc.cfAccountId,
        tunnelId,
        zoneId,
        domain,
        mode,
        targetService: 'http://127.0.0.1:4191',
      });

      if (!routed.ok) {
        return NextResponse.json(
          { success: false, error: routed.error || 'Cloudflare auto-routing failed.' },
          { status: 502 }
        );
      }

      const saved = await upsertHostPoolDomain({
        domain,
        cloudflareZoneId: zoneId,
        cloudflareAccountId: secretDoc.id,
        autoRouted: true,
        mode,
        status: 'active',
        addonFee,
        ...(expiresAt ? { expiresAt } : {}),
      });

      // Give Cloudflare ~1.5s to propagate the newly written CNAME + tunnel ingress before first probe
      await new Promise(resolve => setTimeout(resolve, 1500));
      const probe = await probeSinglePoolDomain(saved.domain);
      const stillPropagating = probe.nextStatus !== 'active' && !probe.error?.includes('expired');
      const finalHealth = await updateHostPoolDomainHealth({
        id: saved.domain.id,
        status: stillPropagating ? 'active' : probe.nextStatus,
        dnsResolved: probe.dnsResolved,
        httpStatus: probe.httpStatus,
        lastHealthError: stillPropagating
          ? 'Cloudflare route configured — DNS/SSL propagating (auto-verifies shortly).'
          : probe.error,
        consecutiveFailures: stillPropagating ? 0 : probe.consecutiveFailures,
        lastCheckedAt: new Date().toISOString(),
      });

      await appendHostAuditEvent({
        actor: 'admin',
        action: 'cloudflare.import_route',
        targetType: 'domain',
        targetId: domain,
        result: 'success',
        summary: `Auto-routed ${routed.routedHostname} -> 127.0.0.1:4191 via account "${secretDoc.label}" (status: ${stillPropagating ? 'active (propagating)' : probe.nextStatus}).`,
      }).catch(() => {});

      return NextResponse.json({
        success: true,
        routedHostname: routed.routedHostname,
        propagating: stillPropagating,
        domain: finalHealth.domain || saved.domain,
      });
    }

    // 4b. Bulk import & auto-route ALL non-excluded active zones (for one account or across all connected accounts)
    if (action === 'import_all') {
      const requestedAccountId =
        typeof body?.accountId === 'string' ? body.accountId.trim() : '';
      const mode: HostPoolDomainMode =
        body?.mode === 'exclusive_apex' ? 'exclusive_apex' : 'shared_subdomains';

      const allAccounts = await listCloudflareAccounts();
      const targetAccounts = requestedAccountId
        ? allAccounts.filter(a => a.id === requestedAccountId)
        : allAccounts;

      if (targetAccounts.length === 0) {
        return NextResponse.json(
          { success: false, error: 'No connected Cloudflare accounts found.' },
          { status: 404 }
        );
      }

      const existingPool = await listHostPoolDomains(false);
      const existingByDomain = new Map(existingPool.map(d => [d.domain.toLowerCase(), d]));
      const agentCfg = await getHostAgentConfig();

      const importedDomains: string[] = [];
      const skippedDomains: string[] = [];
      const errors: string[] = [];

      for (const pubAcct of targetAccounts) {
        const secretDoc = await getCloudflareAccountSecretById(pubAcct.id);
        if (!secretDoc) continue;

        let token: string;
        try {
          token = decryptCloudflareToken(secretDoc.encryptedToken);
        } catch {
          errors.push(`${secretDoc.label}: could not decrypt saved token.`);
          continue;
        }

        const discovered = await listZonesForAccount(token, secretDoc.cfAccountId);
        if (!discovered.ok) {
          errors.push(`${secretDoc.label}: ${discovered.error || 'failed to list zones'}`);
          continue;
        }

        const excluded = new Set((secretDoc.excludedDomains || []).map(d => d.toLowerCase()));
        const shareableZones = discovered.zones.filter(
          z => z.status === 'active' && !excluded.has(z.name.toLowerCase())
        );

        if (shareableZones.length === 0) continue;

        let tunnelId = secretDoc.tunnelId || '';
        const needsConnector =
          !tunnelId || (!secretDoc.isPrimaryHostTunnel && !secretDoc.connectorContainer);
        if (needsConnector) {
          const ensured = await ensureAccountTunnelAndToken({
            token,
            cfAccountId: secretDoc.cfAccountId,
            existingTunnelId: tunnelId || undefined,
            tunnelName: `ish-pool-${secretDoc.id.toLowerCase().slice(-6)}`,
          });
          if (!ensured.ok || !ensured.tunnelId || !ensured.connectorToken) {
            errors.push(`${secretDoc.label}: ${ensured.error || 'tunnel provisioning failed'}`);
            continue;
          }
          tunnelId = ensured.tunnelId;
          let containerName = secretDoc.connectorContainer;
          if (agentCfg.enabled && agentCfg.baseUrl) {
            const agentRes = await callHostAgent<{ success: boolean; containerName?: string }>(
              agentCfg,
              'POST',
              '/api/tunnels/connect',
              {
                accountKey: secretDoc.id.toLowerCase().replace(/[^a-z0-9]/g, '').slice(-12),
                tunnelToken: ensured.connectorToken,
              },
              95_000
            );
            if (agentRes.ok && agentRes.data?.containerName) {
              containerName = agentRes.data.containerName;
            }
          }
          await upsertCloudflareAccount({
            ...secretDoc,
            tunnelId,
            tunnelName: ensured.tunnelName || secretDoc.tunnelName,
            connectorContainer: containerName,
            zonesCount: discovered.zones.length,
          });
        }

        for (const z of shareableZones) {
          const domain = z.name.toLowerCase();
          const prev = existingByDomain.get(domain);
          const domainMode: HostPoolDomainMode = prev?.mode || mode;

          const routed = await autoRouteDomainInCloudflare({
            token,
            cfAccountId: secretDoc.cfAccountId,
            tunnelId,
            zoneId: z.id,
            domain,
            mode: domainMode,
            targetService: 'http://127.0.0.1:4191',
          });

          if (!routed.ok) {
            errors.push(`${domain}: ${routed.error || 'routing failed'}`);
            continue;
          }

          await upsertHostPoolDomain({
            id: prev?.id,
            domain,
            cloudflareZoneId: z.id,
            cloudflareAccountId: secretDoc.id,
            autoRouted: true,
            mode: domainMode,
            status: 'active',
            addonFee: prev?.addonFee ?? 0,
            ...(prev?.expiresAt ? { expiresAt: prev.expiresAt } : {}),
            ...(prev?.replacementDomain ? { replacementDomain: prev.replacementDomain } : {}),
            ...(prev?.notes ? { notes: prev.notes } : {}),
          });
          importedDomains.push(domain);
        }

        for (const z of discovered.zones) {
          if (excluded.has(z.name.toLowerCase()) || z.status !== 'active') {
            skippedDomains.push(z.name.toLowerCase());
          }
        }
      }

      await appendHostAuditEvent({
        actor: 'admin',
        action: 'cloudflare.import_all',
        targetType: 'domain',
        targetId: requestedAccountId || 'all_accounts',
        result: errors.length > 0 && importedDomains.length === 0 ? 'error' : 'success',
        summary: `Published ${importedDomains.length} Cloudflare domain(s) to Domain Pool (${skippedDomains.length} excluded/inactive skipped${errors.length > 0 ? `, ${errors.length} error(s)` : ''}).`,
      }).catch(() => {});

      const accounts = await listCloudflareAccounts();
      return NextResponse.json({
        success: importedDomains.length > 0 || errors.length === 0,
        importedCount: importedDomains.length,
        importedDomains,
        skippedCount: skippedDomains.length,
        errors,
        accounts,
      });
    }

    // 5. Exclude / restore a detected domain that Admin does not want to share with users
    if (action === 'exclude_domain' || action === 'restore_domain') {
      const accountId = typeof body?.accountId === 'string' ? body.accountId.trim() : '';
      const domain = typeof body?.domain === 'string' ? body.domain.trim().toLowerCase() : '';
      if (!accountId || !domain) {
        return NextResponse.json(
          { success: false, error: 'accountId and domain are required.' },
          { status: 400 }
        );
      }

      const exclude = action === 'exclude_domain';
      const result = await setCloudflareExcludedDomain(accountId, domain, exclude);
      if (!result.account) {
        return NextResponse.json({ success: false, error: 'Account not found.' }, { status: 404 });
      }

      await appendHostAuditEvent({
        actor: 'admin',
        action: exclude ? 'cloudflare.exclude_domain' : 'cloudflare.restore_domain',
        targetType: 'domain',
        targetId: domain,
        result: 'success',
        summary: exclude
          ? `Excluded ${domain} from sharing${result.removedFromPool ? ' (also removed from active Domain Pool)' : ''}.`
          : `Restored ${domain} to detected Cloudflare domains list.`,
      }).catch(() => {});

      const accounts = await listCloudflareAccounts();
      return NextResponse.json({
        success: true,
        account: result.account,
        accounts,
        removedFromPool: result.removedFromPool,
      });
    }

    return NextResponse.json({ success: false, error: 'Unknown Cloudflare action.' }, { status: 400 });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Cloudflare operation failed') },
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
    if (!(await isAdminAuthenticated())) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const id = (searchParams.get('id') || '').trim();
    if (!id) {
      return NextResponse.json({ success: false, error: 'Missing account id.' }, { status: 400 });
    }

    await deleteCloudflareAccount(id);
    await appendHostAuditEvent({
      actor: 'admin',
      action: 'cloudflare.disconnect',
      targetType: 'domain',
      targetId: id,
      result: 'success',
      summary: `Disconnected Cloudflare account ${id} from control panel (remote DNS/tunnels untouched).`,
    }).catch(() => {});

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to disconnect Cloudflare account') },
      { status: 500 }
    );
  }
}
