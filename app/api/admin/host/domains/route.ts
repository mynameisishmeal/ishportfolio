import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '@/lib/auth';
import {
  appendHostAuditEvent,
  createDomainRoute,
  deleteDomainRoute,
  getHostAgentConfig,
  listDomainRoutes,
  updateDomainRouteStatus,
} from '@/lib/store';
import {
  buildCloudflareTunnelPreview,
  isValidAppPort,
  isValidHostname,
  probeAgentLocalOrigin,
} from '@/lib/host-agent';
import { safeErrorMessage, verifySameOrigin } from '@/lib/security';
import type { DomainRouteStatus } from '@/lib/types';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    if (!(await isAdminAuthenticated())) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }
    const domains = await listDomainRoutes();
    return NextResponse.json({
      success: true,
      domains,
      cloudflarePreview: buildCloudflareTunnelPreview(domains),
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to load domain routes') },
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

    // Action: live loopback health probe before publishing to Cloudflare Tunnel
    if (body?.action === 'probe') {
      const id = typeof body?.id === 'string' ? body.id.trim() : '';
      const port = Number(body?.port);
      if (!isValidAppPort(port)) {
        return NextResponse.json(
          { success: false, error: 'Port must be an integer between 1024 and 65535.' },
          { status: 400 }
        );
      }
      const agentCfg = await getHostAgentConfig();
      const probe = await probeAgentLocalOrigin(agentCfg, port);
      if (!probe.ok || !probe.data) {
        return NextResponse.json(
          { success: false, error: probe.error || 'Could not probe local origin.' },
          { status: probe.status || 502 }
        );
      }
      const nextStatus: DomainRouteStatus = probe.data.reachable ? 'healthy' : 'unreachable';
      if (id) {
        await updateDomainRouteStatus(id, {
          routeStatus: nextStatus,
          lastHttpStatus: probe.data.httpStatus,
        });
      }
      await appendHostAuditEvent({
        action: 'domain.probe',
        targetType: 'domain',
        targetId: id || `127.0.0.1:${port}`,
        result: probe.data.reachable ? 'success' : 'error',
        summary: probe.data.reachable
          ? `Loopback http://127.0.0.1:${port} responded HTTP ${probe.data.httpStatus} (${probe.data.latencyMs}ms).`
          : `Loopback http://127.0.0.1:${port} is unreachable.`,
      });
      return NextResponse.json({ success: true, probe: probe.data });
    }

    const hostname = typeof body?.hostname === 'string' ? body.hostname.trim().toLowerCase() : '';
    const internalPort = Number(body?.internalPort);
    const projectId = typeof body?.projectId === 'string' ? body.projectId.trim() : undefined;
    const notes = typeof body?.notes === 'string' ? body.notes.trim() : undefined;

    if (!isValidHostname(hostname)) {
      return NextResponse.json(
        { success: false, error: 'Enter a valid public hostname (e.g. app.yourdomain.com).' },
        { status: 400 }
      );
    }
    if (!isValidAppPort(internalPort)) {
      return NextResponse.json(
        { success: false, error: 'Local origin port must be an integer between 1024 and 65535.' },
        { status: 400 }
      );
    }

    const created = await createDomainRoute({ projectId, hostname, internalPort, notes });
    if (created.error || !created.route) {
      return NextResponse.json(
        { success: false, error: created.error || 'Could not add domain route.' },
        { status: 400 }
      );
    }

    await appendHostAuditEvent({
      action: 'domain.create',
      targetType: 'domain',
      targetId: created.route.id,
      result: 'success',
      summary: `Planned Cloudflare Tunnel route ${created.route.hostname} -> ${created.route.localOrigin}.`,
    });

    const domains = await listDomainRoutes();
    return NextResponse.json({
      success: true,
      route: created.route,
      cloudflarePreview: buildCloudflareTunnelPreview(domains),
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to process domain route') },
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
    const url = new URL(request.url);
    const id = url.searchParams.get('id')?.trim() || '';
    if (!id) {
      return NextResponse.json({ success: false, error: 'Route ID is required.' }, { status: 400 });
    }
    const ok = await deleteDomainRoute(id);
    if (!ok) {
      return NextResponse.json({ success: false, error: 'Domain route not found.' }, { status: 404 });
    }
    await appendHostAuditEvent({
      action: 'domain.delete',
      targetType: 'domain',
      targetId: id,
      result: 'success',
      summary: `Removed planned domain route ${id} (live Cloudflare Tunnel config untouched).`,
    });
    const domains = await listDomainRoutes();
    return NextResponse.json({
      success: true,
      cloudflarePreview: buildCloudflareTunnelPreview(domains),
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to delete domain route') },
      { status: 500 }
    );
  }
}
