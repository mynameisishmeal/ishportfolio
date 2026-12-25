import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '@/lib/auth';
import { appendHostAuditEvent, getHostAgentConfig } from '@/lib/store';
import {
  callAgentVpnGatewayConnect,
  callAgentVpnGatewayDisconnect,
  callAgentVpnGatewayLogin,
  callAgentVpnGatewayLogout,
  fetchAgentVpnGateways,
  isValidVpnRegion,
} from '@/lib/host-agent';
import { safeErrorMessage, verifySameOrigin } from '@/lib/security';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    if (!(await isAdminAuthenticated())) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }
    const agentCfg = await getHostAgentConfig();
    const res = await fetchAgentVpnGateways(agentCfg);
    if (!res.ok || !res.data) {
      return NextResponse.json(
        { success: false, error: res.error || 'Could not load VPN gateway slots.' },
        { status: res.status || 502 }
      );
    }
    return NextResponse.json({
      ...res.data,
      success: true,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to load VPN gateway slots') },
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
    const slot = Number(body?.slot);
    if (!Number.isInteger(slot) || slot < 1 || slot > 30) {
      return NextResponse.json(
        { success: false, error: 'Valid gateway slot number (1–30) is required.' },
        { status: 400 }
      );
    }

    const agentCfg = await getHostAgentConfig();

    if (action === 'login') {
      const activationCode = typeof body?.activationCode === 'string' ? body.activationCode.trim() : '';
      if (!activationCode || activationCode.length < 10) {
        return NextResponse.json(
          { success: false, error: 'Enter a valid ExpressVPN activation code.' },
          { status: 400 }
        );
      }
      const res = await callAgentVpnGatewayLogin(agentCfg, { slot, activationCode });
      await appendHostAuditEvent({
        action: 'vpn-gateway.login',
        targetType: 'vpn',
        targetId: `vpn-gw-slot${slot}`,
        result: res.ok ? 'success' : 'error',
        summary: res.ok
          ? `Authenticated gateway slot vpn-gw-slot${slot} (activation code not stored).`
          : `Authentication failed for vpn-gw-slot${slot}.`,
      });
      if (!res.ok) {
        return NextResponse.json({ success: false, error: res.error }, { status: res.status || 502 });
      }
      return NextResponse.json({ success: true, message: res.data?.message, slot: res.data?.slot });
    }

    if (action === 'connect') {
      const region = typeof body?.region === 'string' ? body.region.trim().toLowerCase() : '';
      if (!isValidVpnRegion(region)) {
        return NextResponse.json(
          { success: false, error: 'Valid ExpressVPN region slug is required (e.g. usa-miami).' },
          { status: 400 }
        );
      }
      const res = await callAgentVpnGatewayConnect(agentCfg, {
        slot,
        region,
        force: Boolean(body?.force),
      });
      await appendHostAuditEvent({
        action: 'vpn-gateway.connect',
        targetType: 'vpn',
        targetId: `vpn-gw-slot${slot}`,
        result: res.ok ? 'success' : 'error',
        summary: res.ok
          ? res.data?.message || `Connected vpn-gw-slot${slot} to ${region}.`
          : res.error || 'Gateway connect failed.',
      });
      if (!res.ok) {
        return NextResponse.json({ success: false, error: res.error }, { status: res.status || 502 });
      }
      return NextResponse.json({ success: true, message: res.data?.message, slot: res.data?.slot });
    }

    if (action === 'disconnect') {
      const res = await callAgentVpnGatewayDisconnect(agentCfg, {
        slot,
        force: Boolean(body?.force),
      });
      await appendHostAuditEvent({
        action: 'vpn-gateway.disconnect',
        targetType: 'vpn',
        targetId: `vpn-gw-slot${slot}`,
        result: res.ok ? 'success' : 'error',
        summary: res.ok
          ? res.data?.message || `Disconnected vpn-gw-slot${slot}.`
          : res.error || 'Gateway disconnect failed.',
      });
      if (!res.ok) {
        return NextResponse.json({ success: false, error: res.error }, { status: res.status || 502 });
      }
      return NextResponse.json({ success: true, message: res.data?.message, slot: res.data?.slot });
    }

    if (action === 'logout') {
      const res = await callAgentVpnGatewayLogout(agentCfg, slot);
      await appendHostAuditEvent({
        action: 'vpn-gateway.logout',
        targetType: 'vpn',
        targetId: `vpn-gw-slot${slot}`,
        result: res.ok ? 'success' : 'error',
        summary: res.ok
          ? res.data?.message || `Logged out vpn-gw-slot${slot}.`
          : res.error || 'Gateway logout failed.',
      });
      if (!res.ok) {
        return NextResponse.json({ success: false, error: res.error }, { status: res.status || 502 });
      }
      return NextResponse.json({ success: true, message: res.data?.message, slot: res.data?.slot });
    }

    return NextResponse.json({ success: false, error: 'Unsupported gateway action.' }, { status: 400 });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'VPN gateway action failed') },
      { status: 500 }
    );
  }
}
