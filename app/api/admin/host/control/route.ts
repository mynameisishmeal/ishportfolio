import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '@/lib/auth';
import {
  appendHostAuditEvent,
  getHostAgentConfig,
  getStoredHostAgentConfig,
  listDomainRoutes,
  listHostAuditEvents,
  listHostedProjects,
  listVpnProfiles,
  updateHostAgentConfig,
} from '@/lib/store';
import { resolveHostAgentConfigWithEnv } from '@/lib/data';
import {
  buildCloudflareTunnelPreview,
  fetchAgentHealth,
  fetchAgentInventory,
  fetchAgentVpnGateways,
  fetchAgentVpnProfiles,
  maskAgentSecret,
  RESERVED_HOST_PORTS,
} from '@/lib/host-agent';
import { isSafeHttpUrl } from '@/lib/format';
import { safeErrorMessage, verifySameOrigin } from '@/lib/security';

export const dynamic = 'force-dynamic';

function toSafeAgentMeta(
  stored: Awaited<ReturnType<typeof getStoredHostAgentConfig>>,
  resolved: ReturnType<typeof resolveHostAgentConfigWithEnv>
) {
  return {
    enabled: stored.enabled,
    baseUrl: stored.baseUrl,
    hasAuthToken: Boolean(stored.authToken),
    maskedAuthToken: maskAgentSecret(stored.authToken),
    hasSigningSecret: Boolean(stored.signingSecret),
    maskedSigningSecret: maskAgentSecret(stored.signingSecret),
    fromEnv: resolved.fromEnv,
    activeConfigured: Boolean(
      resolved.config.enabled &&
        resolved.config.baseUrl &&
        resolved.config.authToken &&
        resolved.config.signingSecret
    ),
    activeBaseUrl: resolved.config.baseUrl,
  };
}

export async function GET() {
  try {
    if (!(await isAdminAuthenticated())) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const [storedAgent, projects, vpnProfiles, domains, auditEvents] = await Promise.all([
      getStoredHostAgentConfig(),
      listHostedProjects(),
      listVpnProfiles(),
      listDomainRoutes(),
      listHostAuditEvents(80),
    ]);

    const resolvedAgent = resolveHostAgentConfigWithEnv(storedAgent);
    const activeCfg = resolvedAgent.config;
    const isConfigured = Boolean(
      activeCfg.enabled && activeCfg.baseUrl && activeCfg.authToken && activeCfg.signingSecret
    );

    let liveHealth = null;
    let liveInventory = null;
    let liveVpnProfiles = null;
    let liveVpnGateways = null;
    let agentConnected = false;
    let agentError = '';

    if (isConfigured) {
      const [healthRes, invRes, vpnRes, gwRes] = await Promise.all([
        fetchAgentHealth(activeCfg),
        fetchAgentInventory(activeCfg),
        fetchAgentVpnProfiles(activeCfg),
        fetchAgentVpnGateways(activeCfg),
      ]);
      if (healthRes.ok && healthRes.data) {
        agentConnected = true;
        liveHealth = healthRes.data;
      } else {
        agentError = healthRes.error || 'Unable to reach Ubuntu Host Agent.';
      }
      if (invRes.ok && invRes.data) {
        liveInventory = invRes.data;
      }
      if (vpnRes.ok && vpnRes.data) {
        liveVpnProfiles = vpnRes.data.profiles;
      }
      if (gwRes.ok && gwRes.data) {
        liveVpnGateways = gwRes.data;
      }
    }

    return NextResponse.json({
      success: true,
      agent: {
        ...toSafeAgentMeta(storedAgent, resolvedAgent),
        connected: agentConnected,
        error: agentError,
        health: liveHealth,
        inventory: liveInventory,
        liveVpnProfiles,
        liveVpnGateways,
      },
      projects,
      vpnProfiles,
      domains,
      cloudflarePreview: buildCloudflareTunnelPreview(domains),
      reservedPorts: RESERVED_HOST_PORTS,
      auditEvents,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to load Ubuntu hosting control plane') },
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
    const current = await getStoredHostAgentConfig();

    const clearSecrets = Boolean(body?.clearSecrets);
    const nextEnabled =
      typeof body?.enabled === 'boolean' ? body.enabled : current.enabled;
    const rawUrl =
      typeof body?.baseUrl === 'string' ? body.baseUrl.trim().replace(/\/+$/, '') : current.baseUrl;
    const incomingToken = typeof body?.authToken === 'string' ? body.authToken.trim() : '';
    const incomingSecret =
      typeof body?.signingSecret === 'string' ? body.signingSecret.trim() : '';

    const nextToken = clearSecrets ? '' : incomingToken || current.authToken;
    const nextSecret = clearSecrets ? '' : incomingSecret || current.signingSecret;

    if (rawUrl && !isSafeHttpUrl(rawUrl)) {
      return NextResponse.json(
        { success: false, error: 'Host Agent URL must be a valid http:// or https:// URL.' },
        { status: 400 }
      );
    }

    if (nextEnabled && (!rawUrl || !nextToken || !nextSecret)) {
      return NextResponse.json(
        {
          success: false,
          error: 'Host Agent URL, Bearer Token, and HMAC Signing Secret are required to enable.',
        },
        { status: 400 }
      );
    }

    const saved = await updateHostAgentConfig({
      enabled: clearSecrets ? false : nextEnabled,
      baseUrl: rawUrl,
      authToken: nextToken,
      signingSecret: nextSecret,
    });

    await appendHostAuditEvent({
      action: clearSecrets ? 'agent.clear_secrets' : 'agent.update_config',
      targetType: 'agent',
      targetId: rawUrl || 'ubuntu-host-agent',
      result: 'success',
      summary: clearSecrets
        ? 'Cleared stored Host Agent credentials and disabled Admin fallback.'
        : `Updated Host Agent fallback configuration (enabled=${saved.enabled}).`,
    });

    const active = await getHostAgentConfig();
    const resolved = resolveHostAgentConfigWithEnv(saved);

    return NextResponse.json({
      success: true,
      agent: {
        ...toSafeAgentMeta(saved, resolved),
        activeBaseUrl: active.baseUrl,
      },
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to save Host Agent settings') },
      { status: 500 }
    );
  }
}
