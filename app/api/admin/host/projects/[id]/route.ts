import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '@/lib/auth';
import {
  appendHostAuditEvent,
  deleteHostedProject,
  getHostAgentConfig,
  getHostedProjectById,
  updateHostedProject,
} from '@/lib/store';
import {
  callAgentProjectAction,
  fetchAgentProjectEgress,
  fetchAgentProjectLogs,
  isValidAppPort,
  isValidHostname,
} from '@/lib/host-agent';
import { lookupGeoIp } from '@/lib/geoip';
import { safeErrorMessage, verifySameOrigin } from '@/lib/security';

export const dynamic = 'force-dynamic';

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const csrfError = verifySameOrigin(request);
    if (csrfError) {
      return NextResponse.json({ success: false, error: csrfError }, { status: 403 });
    }
    if (!(await isAdminAuthenticated())) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const { id } = await params;
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const updates: Parameters<typeof updateHostedProject>[1] = {};

    if (typeof body?.name === 'string' && body.name.trim()) {
      updates.name = body.name.trim().slice(0, 100);
    }
    if (body?.internalPort !== undefined) {
      const p = Number(body.internalPort);
      if (!isValidAppPort(p)) {
        return NextResponse.json(
          { success: false, error: 'Port must be an integer between 1024 and 65535.' },
          { status: 400 }
        );
      }
      updates.internalPort = p;
    }
    if (typeof body?.publicHostname === 'string') {
      const h = body.publicHostname.trim().toLowerCase();
      if (h && !isValidHostname(h)) {
        return NextResponse.json({ success: false, error: 'Invalid public hostname.' }, { status: 400 });
      }
      updates.publicHostname = h;
    }
    if (typeof body?.ownerNote === 'string') {
      updates.ownerNote = body.ownerNote.trim().slice(0, 500);
    }

    const res = await updateHostedProject(id, updates);
    if (res.error || !res.project) {
      return NextResponse.json({ success: false, error: res.error || 'Not found' }, { status: 400 });
    }

    await appendHostAuditEvent({
      action: 'project.update',
      targetType: 'project',
      targetId: id,
      result: 'success',
      summary: `Updated metadata for ${res.project.name}.`,
    });

    return NextResponse.json({ success: true, project: res.project });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to update project') },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const csrfError = verifySameOrigin(request);
    if (csrfError) {
      return NextResponse.json({ success: false, error: csrfError }, { status: 403 });
    }
    if (!(await isAdminAuthenticated())) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const { id } = await params;
    const url = new URL(request.url);
    const confirmProtected = url.searchParams.get('confirmProtected') === 'true';

    const res = await deleteHostedProject(id, confirmProtected);
    if (!res.ok) {
      await appendHostAuditEvent({
        action: 'project.delete',
        targetType: 'project',
        targetId: id,
        result: 'blocked',
        summary: res.error || 'Delete blocked.',
      });
      return NextResponse.json({ success: false, error: res.error || 'Could not delete project.' }, { status: 400 });
    }

    await appendHostAuditEvent({
      action: 'project.delete',
      targetType: 'project',
      targetId: id,
      result: 'success',
      summary: `Removed project ${id} from registry (host containers/files untouched).`,
    });

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to delete project') },
      { status: 500 }
    );
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const csrfError = verifySameOrigin(request);
    if (csrfError) {
      return NextResponse.json({ success: false, error: csrfError }, { status: 403 });
    }
    if (!(await isAdminAuthenticated())) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const { id } = await params;
    const project = await getHostedProjectById(id);
    if (!project) {
      return NextResponse.json({ success: false, error: 'Hosted project not found.' }, { status: 404 });
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const action = typeof body?.action === 'string' ? body.action.trim() : '';
    const confirmProtected = Boolean(body?.confirmProtected);
    const agentCfg = await getHostAgentConfig();
    const target =
      project.runtimeType === 'systemd'
        ? project.systemdUnit || `${project.slug}.service`
        : project.containerName || project.slug;

    if (action === 'logs') {
      const lines = Number(body?.lines) || 80;
      const res = await fetchAgentProjectLogs(agentCfg, {
        target,
        runtimeType: project.runtimeType,
        lines,
      });
      if (!res.ok || !res.data) {
        return NextResponse.json(
          { success: false, error: res.error || 'Failed to load logs from Ubuntu Host Agent.' },
          { status: res.status || 502 }
        );
      }
      return NextResponse.json({ success: true, logs: res.data.logs });
    }

    if (action === 'egress-check') {
      if (project.runtimeType !== 'docker') {
        return NextResponse.json(
          {
            success: false,
            error: 'Inside-container egress IP verification applies to Docker container projects.',
          },
          { status: 400 }
        );
      }
      const res = await fetchAgentProjectEgress(agentCfg, target);
      const geo = res.ok && res.data?.exitIp ? await lookupGeoIp(res.data.exitIp) : null;
      await appendHostAuditEvent({
        action: 'project.egress_check',
        targetType: 'project',
        targetId: project.id,
        result: res.ok ? 'success' : 'error',
        summary: res.ok
          ? `Verified egress for ${project.name}: IP ${res.data?.exitIp}${geo?.locationLabel ? ` — ${geo.locationLabel}` : ''}`
          : res.error || 'Egress check failed.',
      });
      if (!res.ok || !res.data) {
        return NextResponse.json(
          { success: false, error: res.error || 'Failed to verify project egress IP.' },
          { status: res.status || 502 }
        );
      }
      return NextResponse.json({
        success: true,
        egress: {
          ...res.data,
          ...(geo ? { geo } : {}),
        },
      });
    }

    if (action === 'start' || action === 'stop' || action === 'restart') {
      if (project.protectedService && !confirmProtected) {
        await appendHostAuditEvent({
          action: `project.${action}`,
          targetType: 'project',
          targetId: project.id,
          result: 'blocked',
          summary: `Blocked ${action} on protected workload "${project.name}" without explicit confirmation.`,
        });
        return NextResponse.json(
          {
            success: false,
            error: `"${project.name}" is a protected production service. Confirm explicitly before executing ${action}.`,
          },
          { status: 403 }
        );
      }

      const res = await callAgentProjectAction(agentCfg, {
        target,
        runtimeType: project.runtimeType,
        action,
        vpnProfile: project.egressMode === 'vpn' ? project.vpnProfile : undefined,
        confirmProtected,
      });

      await appendHostAuditEvent({
        action: `project.${action}`,
        targetType: 'project',
        targetId: project.id,
        result: res.ok ? 'success' : 'error',
        summary: res.ok
          ? res.data?.message || `Executed ${action} on ${project.name}.`
          : res.error || `${action} failed on ${project.name}.`,
      });

      if (!res.ok) {
        return NextResponse.json(
          { success: false, error: res.error || `Failed to ${action} ${project.name}.` },
          { status: res.status || 502 }
        );
      }

      await updateHostedProject(project.id, {
        status: action === 'stop' ? 'stopped' : 'running',
      });

      return NextResponse.json({
        success: true,
        message: res.data?.message || `Executed ${action} on ${project.name}.`,
      });
    }

    return NextResponse.json({ success: false, error: 'Unsupported project action.' }, { status: 400 });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Project control action failed') },
      { status: 500 }
    );
  }
}
