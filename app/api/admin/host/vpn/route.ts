import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '@/lib/auth';
import {
  appendHostAuditEvent,
  deleteVpnProfileRecord,
  getHostAgentConfig,
  listHostedProjects,
  listVpnProfiles,
  upsertVpnProfile,
} from '@/lib/store';
import {
  callAgentVpnConnect,
  callAgentVpnCreate,
  callAgentVpnDelete,
  callAgentVpnLogin,
  callAgentVpnLogout,
  fetchAgentVpnProfiles,
  isValidVpnProfileName,
  isValidVpnRegion,
} from '@/lib/host-agent';
import { safeErrorMessage, verifySameOrigin } from '@/lib/security';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    if (!(await isAdminAuthenticated())) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }
    const [records, projects, agentCfg] = await Promise.all([
      listVpnProfiles(),
      listHostedProjects(),
      getHostAgentConfig(),
    ]);
    const liveRes = await fetchAgentVpnProfiles(agentCfg);
    return NextResponse.json({
      success: true,
      records,
      projects,
      liveConnected: liveRes.ok,
      liveProfiles: liveRes.ok ? liveRes.data?.profiles || [] : [],
      liveError: liveRes.ok ? '' : liveRes.error || '',
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to load VPN profiles') },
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
    const profile = typeof body?.profile === 'string' ? body.profile.trim().toLowerCase() : '';
    const region = typeof body?.region === 'string' ? body.region.trim().toLowerCase() : '';

    if (!isValidVpnProfileName(profile)) {
      return NextResponse.json(
        { success: false, error: 'Invalid VPN profile name (use lowercase letters/numbers/hyphens, e.g. italy).' },
        { status: 400 }
      );
    }

    const agentCfg = await getHostAgentConfig();

    if (action === 'create') {
      if (!isValidVpnRegion(region)) {
        return NextResponse.json(
          { success: false, error: 'Valid ExpressVPN region slug is required (e.g. italy-milan, uk-london).' },
          { status: 400 }
        );
      }
      const res = await callAgentVpnCreate(agentCfg, { profile, region });
      await appendHostAuditEvent({
        action: 'vpn.create',
        targetType: 'vpn',
        targetId: profile,
        result: res.ok ? 'success' : 'error',
        summary: res.ok ? `Created VPN profile "${profile}" (${region}).` : res.error || 'Create failed.',
      });
      if (!res.ok) {
        return NextResponse.json({ success: false, error: res.error }, { status: res.status || 502 });
      }
      const record = await upsertVpnProfile({ name: profile, region, status: 'not_logged_in' });
      return NextResponse.json({ success: true, record, message: res.data?.message });
    }

    if (action === 'login') {
      const activationCode = typeof body?.activationCode === 'string' ? body.activationCode.trim() : '';
      if (!activationCode || activationCode.length < 10) {
        return NextResponse.json(
          { success: false, error: 'Enter a valid ExpressVPN activation code.' },
          { status: 400 }
        );
      }
      // Activation code is NEVER stored in DB or written to audit logs!
      const res = await callAgentVpnLogin(agentCfg, { profile, activationCode });
      await appendHostAuditEvent({
        action: 'vpn.login',
        targetType: 'vpn',
        targetId: profile,
        result: res.ok ? 'success' : 'error',
        summary: res.ok
          ? `Authenticated ExpressVPN profile "${profile}" (activation code not stored).`
          : `Authentication failed for "${profile}".`,
      });
      if (!res.ok) {
        return NextResponse.json({ success: false, error: res.error }, { status: res.status || 502 });
      }
      await upsertVpnProfile({ name: profile, region: region || profile, status: 'disconnected' });
      return NextResponse.json({ success: true, message: res.data?.message });
    }

    if (action === 'connect') {
      if (!isValidVpnRegion(region)) {
        return NextResponse.json(
          { success: false, error: 'Valid ExpressVPN region slug is required (e.g. germany-frankfurt).' },
          { status: 400 }
        );
      }
      const res = await callAgentVpnConnect(agentCfg, { profile, region });
      await appendHostAuditEvent({
        action: 'vpn.connect',
        targetType: 'vpn',
        targetId: profile,
        result: res.ok ? 'success' : 'error',
        summary: res.ok
          ? `Connected "${profile}" to ${region}${res.data?.exitIp ? ` (exit IP ${res.data.exitIp})` : ''}.`
          : res.error || 'Connect failed.',
      });
      if (!res.ok) {
        return NextResponse.json({ success: false, error: res.error }, { status: res.status || 502 });
      }
      const record = await upsertVpnProfile({
        name: profile,
        region,
        status: 'connected',
        lastKnownExitIp: res.data?.exitIp || '',
      });
      return NextResponse.json({ success: true, record, message: res.data?.message });
    }

    if (action === 'logout') {
      if (profile === 'italy') {
        await appendHostAuditEvent({
          action: 'vpn.logout',
          targetType: 'vpn',
          targetId: profile,
          result: 'blocked',
          summary: 'Blocked logout of protected profile "italy" (Mailbox Scanner dependency).',
        });
        return NextResponse.json(
          {
            success: false,
            error: 'Profile "italy" is protected because Mailbox Scanner depends on expressvpn-italy.',
          },
          { status: 403 }
        );
      }
      const res = await callAgentVpnLogout(agentCfg, profile);
      await appendHostAuditEvent({
        action: 'vpn.logout',
        targetType: 'vpn',
        targetId: profile,
        result: res.ok ? 'success' : 'error',
        summary: res.ok ? `Logged out VPN profile "${profile}".` : res.error || 'Logout failed.',
      });
      if (!res.ok) {
        return NextResponse.json({ success: false, error: res.error }, { status: res.status || 502 });
      }
      await upsertVpnProfile({ name: profile, region: region || profile, status: 'not_logged_in', lastKnownExitIp: '' });
      return NextResponse.json({ success: true, message: res.data?.message });
    }

    if (action === 'delete') {
      // Dependency & Italy guard checked in BOTH DB registry and Ubuntu host agent!
      const dbGuard = await deleteVpnProfileRecord(profile);
      if (!dbGuard.ok) {
        await appendHostAuditEvent({
          action: 'vpn.delete',
          targetType: 'vpn',
          targetId: profile,
          result: 'blocked',
          summary: dbGuard.error || 'VPN profile deletion blocked.',
        });
        return NextResponse.json({ success: false, error: dbGuard.error }, { status: 409 });
      }

      if (agentCfg.enabled && agentCfg.baseUrl && agentCfg.authToken && agentCfg.signingSecret) {
        const res = await callAgentVpnDelete(agentCfg, profile);
        await appendHostAuditEvent({
          action: 'vpn.delete',
          targetType: 'vpn',
          targetId: profile,
          result: res.ok ? 'success' : 'error',
          summary: res.ok ? res.data?.message || `Deleted expressvpn-${profile}.` : res.error || 'Delete failed.',
        });
        if (!res.ok) {
          return NextResponse.json({ success: false, error: res.error }, { status: res.status || 502 });
        }
        return NextResponse.json({ success: true, message: res.data?.message });
      }

      await appendHostAuditEvent({
        action: 'vpn.delete',
        targetType: 'vpn',
        targetId: profile,
        result: 'success',
        summary: `Removed VPN profile "${profile}" from registry.`,
      });
      return NextResponse.json({ success: true, message: `Removed "${profile}" from registry.` });
    }

    return NextResponse.json({ success: false, error: 'Unsupported VPN action.' }, { status: 400 });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'VPN control action failed') },
      { status: 500 }
    );
  }
}
