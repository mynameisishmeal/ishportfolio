import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '@/lib/auth';
import {
  appendHostAuditEvent,
  deleteHostPoolDomain,
  listHostPoolDomains,
  updateHostPoolDomainHealth,
  upsertHostPoolDomain,
} from '@/lib/store';
import { checkAllPoolDomains, probeSinglePoolDomain } from '@/lib/domain-health';
import { safeErrorMessage, verifySameOrigin } from '@/lib/security';
import type { HostPoolDomainMode, HostPoolDomainStatus } from '@/lib/types';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const isAdmin = await isAdminAuthenticated();
    if (!isAdmin) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }
    const { searchParams } = new URL(request.url);
    const forceCheck = searchParams.get('check') === '1';
    const summary = await checkAllPoolDomains({
      force: forceCheck,
      actor: forceCheck ? 'admin' : 'auto-check',
    }).catch(() => null);

    const domains = await listHostPoolDomains(false);
    return NextResponse.json({
      success: true,
      domains,
      activeCount: domains.filter(d => d.status === 'active').length,
      inactiveCount: domains.filter(d => d.status !== 'active').length,
      checkSummary: summary,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to load domain pool') },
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
    const isAdmin = await isAdminAuthenticated();
    if (!isAdmin) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const action = typeof body?.action === 'string' ? body.action.trim() : '';

    // Action 1: Force live health check across all pool domains
    if (action === 'check_all') {
      const summary = await checkAllPoolDomains({ force: true, actor: 'admin' });
      const domains = await listHostPoolDomains(false);
      return NextResponse.json({ success: true, domains, summary });
    }

    // Action 2: Renew & re-verify an inactive/expired domain
    if (action === 'renew') {
      const id = typeof body?.id === 'string' ? body.id.trim() : '';
      const newExpiresAt = typeof body?.expiresAt === 'string' ? body.expiresAt.trim() : '';
      const domains = await listHostPoolDomains(false);
      const existing = domains.find(d => d.id === id);
      if (!existing) {
        return NextResponse.json({ success: false, error: 'Pool domain not found.' }, { status: 404 });
      }
      const saved = await upsertHostPoolDomain({
        ...existing,
        status: 'active',
        expiresAt: newExpiresAt || undefined,
      });
      const probe = await probeSinglePoolDomain(saved.domain);
      const nowIso = new Date().toISOString();
      const health = await updateHostPoolDomainHealth({
        id: saved.domain.id,
        status: probe.nextStatus,
        dnsResolved: probe.dnsResolved,
        httpStatus: probe.httpStatus,
        lastHealthError: probe.error,
        consecutiveFailures: probe.consecutiveFailures,
        lastCheckedAt: nowIso,
      });

      await appendHostAuditEvent({
        actor: 'admin',
        action: 'domain_pool.renew',
        targetType: 'domain',
        targetId: saved.domain.domain,
        result: probe.nextStatus === 'active' ? 'success' : 'blocked',
        summary: `Renewed ${saved.domain.domain} -> live probe status: ${probe.nextStatus}${
          probe.error ? ` (${probe.error})` : ''
        }.`,
      }).catch(() => {});

      const freshList = await listHostPoolDomains(false);
      return NextResponse.json({
        success: true,
        domain: health.domain || saved.domain,
        domains: freshList,
      });
    }

    // Default Action: Add / update a pool domain + immediate live health check
    const domain = typeof body?.domain === 'string' ? body.domain.trim() : '';
    if (!domain || !domain.includes('.')) {
      return NextResponse.json({ success: false, error: 'Valid domain is required.' }, { status: 400 });
    }

    const mode: HostPoolDomainMode =
      body?.mode === 'exclusive_apex' ? 'exclusive_apex' : 'shared_subdomains';
    const status: HostPoolDomainStatus =
      body?.status === 'expiring_soon' ||
      body?.status === 'inactive' ||
      body?.status === 'expired' ||
      body?.status === 'retired'
        ? body.status
        : 'active';

    const result = await upsertHostPoolDomain({
      id: typeof body?.id === 'string' ? body.id : undefined,
      domain,
      cloudflareZoneId: typeof body?.cloudflareZoneId === 'string' ? body.cloudflareZoneId : undefined,
      mode,
      status,
      expiresAt: typeof body?.expiresAt === 'string' ? body.expiresAt : undefined,
      addonFee: Number(body?.addonFee ?? 0),
      replacementDomain:
        typeof body?.replacementDomain === 'string' ? body.replacementDomain : undefined,
      notes: typeof body?.notes === 'string' ? body.notes : undefined,
    });

    // Run immediate live DNS/HTTPS check when adding or activating a domain
    let finalDomain = result.domain;
    if (status === 'active' || status === 'expiring_soon') {
      const probe = await probeSinglePoolDomain(result.domain);
      const checked = await updateHostPoolDomainHealth({
        id: result.domain.id,
        status: probe.nextStatus,
        dnsResolved: probe.dnsResolved,
        httpStatus: probe.httpStatus,
        lastHealthError: probe.error,
        consecutiveFailures: probe.consecutiveFailures,
        lastCheckedAt: new Date().toISOString(),
      });
      if (checked.domain) finalDomain = checked.domain;
    }

    await appendHostAuditEvent({
      actor: 'admin',
      action: 'domain_pool.upsert',
      targetType: 'domain',
      targetId: finalDomain.domain,
      result: 'success',
      summary: `Saved pool domain ${finalDomain.domain} (${finalDomain.status}), notified ${result.notifiedUsers} user(s).`,
    }).catch(() => {});

    return NextResponse.json({
      success: true,
      domain: finalDomain,
      notifiedUsers: result.notifiedUsers,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to save pool domain') },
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
    const isAdmin = await isAdminAuthenticated();
    if (!isAdmin) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const id = (searchParams.get('id') || '').trim();
    if (!id) {
      return NextResponse.json({ success: false, error: 'Missing domain id.' }, { status: 400 });
    }

    await deleteHostPoolDomain(id);
    await appendHostAuditEvent({
      actor: 'admin',
      action: 'domain_pool.delete',
      targetType: 'domain',
      targetId: id,
      result: 'success',
      summary: `Removed pool domain ${id}.`,
    }).catch(() => {});

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to delete pool domain') },
      { status: 500 }
    );
  }
}
