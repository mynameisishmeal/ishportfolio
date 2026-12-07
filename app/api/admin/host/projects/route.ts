import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '@/lib/auth';
import {
  appendHostAuditEvent,
  createHostedProject,
  listHostedProjects,
} from '@/lib/store';
import {
  isValidAppPort,
  isValidHostname,
  isValidSlug,
  isValidTargetName,
  isValidVpnProfileName,
} from '@/lib/host-agent';
import { safeErrorMessage, verifySameOrigin } from '@/lib/security';
import type { HostEgressMode, HostRuntimeType, HostStackType } from '@/lib/types';

export const dynamic = 'force-dynamic';

const VALID_STACKS: HostStackType[] = ['nodejs', 'nextjs', 'php', 'docker', 'python', 'static'];

export async function GET() {
  try {
    if (!(await isAdminAuthenticated())) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }
    const projects = await listHostedProjects();
    return NextResponse.json({ success: true, projects });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to load hosted projects') },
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
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    const rawSlug =
      typeof body?.slug === 'string' && body.slug.trim()
        ? body.slug.trim().toLowerCase()
        : name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 48);

    const runtimeType: HostRuntimeType = body?.runtimeType === 'systemd' ? 'systemd' : 'docker';
    const rawStack = typeof body?.stackType === 'string' ? body.stackType.trim().toLowerCase() : '';
    const stackType: HostStackType = VALID_STACKS.includes(rawStack as HostStackType)
      ? (rawStack as HostStackType)
      : 'nodejs';
    const internalPort = Number(body?.internalPort);
    const bindAddress =
      typeof body?.bindAddress === 'string' && body.bindAddress.trim()
        ? body.bindAddress.trim().slice(0, 64)
        : '127.0.0.1';
    const publicHostname =
      typeof body?.publicHostname === 'string' ? body.publicHostname.trim().toLowerCase() : '';
    const egressMode: HostEgressMode = body?.egressMode === 'vpn' ? 'vpn' : 'direct';
    const vpnProfile =
      typeof body?.vpnProfile === 'string' ? body.vpnProfile.trim().toLowerCase() : '';
    const containerName =
      typeof body?.containerName === 'string' ? body.containerName.trim() : '';
    const systemdUnit =
      typeof body?.systemdUnit === 'string' ? body.systemdUnit.trim() : '';
    const sourcePath =
      typeof body?.sourcePath === 'string' ? body.sourcePath.trim() : '';
    const image = typeof body?.image === 'string' ? body.image.trim() : '';
    const ownerNote = typeof body?.ownerNote === 'string' ? body.ownerNote.trim() : '';
    const linkedRequestId =
      typeof body?.linkedRequestId === 'string' ? body.linkedRequestId.trim() : '';
    const protectedService = Boolean(body?.protectedService);

    if (!name || !isValidSlug(rawSlug)) {
      return NextResponse.json(
        {
          success: false,
          error: 'Project name and valid lowercase slug (3-50 chars, a-z/0-9/hyphens) are required.',
        },
        { status: 400 }
      );
    }

    if (!isValidAppPort(internalPort)) {
      return NextResponse.json(
        { success: false, error: 'Internal port must be an integer between 1024 and 65535.' },
        { status: 400 }
      );
    }

    if (publicHostname && !isValidHostname(publicHostname)) {
      return NextResponse.json(
        { success: false, error: 'Public hostname must be a valid domain (e.g. app.example.com).' },
        { status: 400 }
      );
    }

    if (containerName && !isValidTargetName(containerName)) {
      return NextResponse.json(
        { success: false, error: 'Invalid Docker container name.' },
        { status: 400 }
      );
    }

    if (systemdUnit && !isValidTargetName(systemdUnit)) {
      return NextResponse.json(
        { success: false, error: 'Invalid systemd service unit name.' },
        { status: 400 }
      );
    }

    if (egressMode === 'vpn') {
      if (runtimeType !== 'docker') {
        return NextResponse.json(
          {
            success: false,
            error:
              'Host/systemd services cannot automatically attach to a Docker VPN namespace. Use Docker runtime for VPN egress.',
          },
          { status: 400 }
        );
      }
      if (!vpnProfile || !isValidVpnProfileName(vpnProfile)) {
        return NextResponse.json(
          { success: false, error: 'Valid VPN profile name (e.g. italy) is required for VPN egress.' },
          { status: 400 }
        );
      }
    }

    const created = await createHostedProject({
      name,
      slug: rawSlug,
      runtimeType,
      stackType,
      sourcePath,
      image,
      containerName,
      systemdUnit,
      internalPort,
      bindAddress,
      publicHostname,
      egressMode,
      vpnProfile,
      protectedService,
      ownerNote,
      linkedRequestId,
    });

    if (created.error || !created.project) {
      await appendHostAuditEvent({
        action: 'project.create',
        targetType: 'project',
        targetId: rawSlug,
        result: 'blocked',
        summary: created.error || 'Project creation blocked.',
      });
      return NextResponse.json(
        { success: false, error: created.error || 'Could not register project.' },
        { status: 400 }
      );
    }

    await appendHostAuditEvent({
      action: 'project.create',
      targetType: 'project',
      targetId: created.project.id,
      result: 'success',
      summary: `Registered ${created.project.name} (${created.project.runtimeType}, port ${created.project.internalPort}, egress=${created.project.egressMode}${created.project.vpnProfile ? `:${created.project.vpnProfile}` : ''}).`,
    });

    return NextResponse.json({ success: true, project: created.project });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to register hosted project') },
      { status: 500 }
    );
  }
}
