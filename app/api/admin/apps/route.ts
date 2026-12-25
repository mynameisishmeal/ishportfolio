import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '@/lib/auth';
import {
  appendHostAuditEvent,
  deleteAdminDeployedApp,
  getHostAgentConfig,
  getHostingConfig,
  listAdminDeployedApps,
  listHostPoolDomains,
  updateAdminDeployedAppEnvMeta,
  upsertAdminDeployedApp,
} from '@/lib/store';
import { callHostAgent, isValidHostname } from '@/lib/host-agent';
import { lookupGeoIp } from '@/lib/geoip';
import { validateZipSecurity } from '@/lib/zip-security';
import { safeErrorMessage, verifySameOrigin } from '@/lib/security';
import type { HostBuildPlan } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_ADMIN_ZIP_BYTES = 500 * 1024 * 1024; // 500 MB (chunked straight to Ubuntu 70 GB SSD)
const MAX_CHUNK_BYTES = 4 * 1024 * 1024; // Fits safely under Vercel's 4.5 MB body limit
const UPLOAD_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const JOB_ID_RE = /^job-[a-z0-9-]{8,48}$/;

interface AgentBuildJob {
  id: string;
  kind: string;
  appId: string;
  title: string;
  status: 'running' | 'done' | 'failed';
  stage: string;
  message: string;
  error: string;
  log: string;
  result?: Record<string, unknown> | null;
  meta?: Record<string, unknown> | null;
  startedAt: string;
  finishedAt?: string | null;
}

export async function GET(request: Request) {
  try {
    if (!(await isAdminAuthenticated())) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const url = new URL(request.url);
    const jobId = (url.searchParams.get('jobId') || '').trim();
    if (jobId) {
      if (!JOB_ID_RE.test(jobId)) {
        return NextResponse.json({ success: false, error: 'Invalid jobId.' }, { status: 400 });
      }
      const agentCfg = await getHostAgentConfig();
      if (!agentCfg.enabled || !agentCfg.baseUrl) {
        return NextResponse.json(
          { success: false, error: 'Ubuntu Host Agent is not connected.' },
          { status: 503 }
        );
      }

      const jobRes = await callHostAgent<{
        success?: boolean;
        job?: AgentBuildJob;
        shouldPersist?: boolean;
        error?: string;
      }>(agentCfg, 'GET', `/api/jobs/${encodeURIComponent(jobId)}?claim=1`, undefined, 15_000);

      if (!jobRes.ok || !jobRes.data?.job) {
        return NextResponse.json(
          {
            success: false,
            error:
              jobRes.status === 404
                ? 'Build job not found (if Ubuntu Host Agent was restarted, check app status).'
                : jobRes.data?.error || jobRes.error || 'Could not poll build job status.',
          },
          { status: jobRes.status >= 400 ? jobRes.status : 502 }
        );
      }

      const job = jobRes.data.job;
      let savedApp = null;

      if (jobRes.data.shouldPersist && job.status !== 'running') {
        const meta = (job.meta || {}) as Record<string, unknown>;
        const result = (job.result || {}) as Record<string, unknown>;

        if (job.kind === 'custom_deploy' && job.status === 'done' && result.ok) {
          const slug = String(meta.slug || job.appId || '').trim().toLowerCase();
          const name = String(meta.name || slug || 'Admin App').trim();
          const existingId = typeof meta.existingId === 'string' ? meta.existingId.trim() : '';
          const hostname = typeof meta.hostname === 'string' ? meta.hostname.trim().toLowerCase() : '';
          const vpnProfile = typeof meta.vpnProfile === 'string' ? meta.vpnProfile.trim().toLowerCase() : '';
          const buildPlan = (result.buildPlan || undefined) as HostBuildPlan | undefined;

          savedApp = await upsertAdminDeployedApp({
            ...(existingId ? { id: existingId } : {}),
            name,
            slug,
            containerName:
              typeof result.containerName === 'string' && result.containerName
                ? result.containerName
                : `tenant-${slug}`,
            hostname: hostname || undefined,
            url: typeof result.url === 'string' ? result.url : undefined,
            internalPort: typeof result.internalPort === 'number' ? result.internalPort : null,
            egressMode: vpnProfile ? 'vpn' : 'direct',
            vpnProfile: vpnProfile || undefined,
            envCount: typeof result.envCount === 'number' ? result.envCount : undefined,
            envKeys: Array.isArray(result.envKeys) ? (result.envKeys as string[]) : undefined,
            buildPlan,
          }).catch(() => null);
        }

        const auditAction =
          job.kind === 'custom_deploy'
            ? meta.existingId
              ? 'admin_app.custom_redeploy'
              : 'admin_app.custom_deploy'
            : job.kind === 'admin_git_update'
              ? 'admin_app.git_update'
              : job.kind === 'admin_rebuild'
                ? 'admin_app.rebuild'
                : 'admin_app.zip_update';

        await appendHostAuditEvent({
          actor: 'admin',
          action: auditAction,
          targetType: 'project',
          targetId: job.appId || 'admin-app',
          result: job.status === 'done' ? 'success' : 'error',
          summary:
            job.status === 'done'
              ? job.message || `Completed ${job.title}.`
              : `Failed ${job.title}: ${job.error || 'build error'}`,
        }).catch(() => {});
      }

      return NextResponse.json({ success: true, job, ...(savedApp ? { app: savedApp } : {}) });
    }

    const [agentCfg, deployedApps, poolDomains, hostingCfg] = await Promise.all([
      getHostAgentConfig(),
      listAdminDeployedApps().catch(() => []),
      listHostPoolDomains(true).catch(() => []),
      getHostingConfig().catch(() => null),
    ]);
    const availableDomains = Array.from(
      new Set([
        ...poolDomains.map(d => d.domain.toLowerCase()),
        (hostingCfg?.platformSubdomainBase || '0uth.com').trim().toLowerCase(),
      ])
    ).filter(Boolean);

    if (!agentCfg.enabled || !agentCfg.baseUrl) {
      return NextResponse.json({
        success: true,
        connected: false,
        deployedApps,
        availableDomains,
        error: 'Ubuntu Host Agent is not connected.',
      });
    }

    const res = await callHostAgent<Record<string, unknown>>(
      agentCfg,
      'GET',
      '/api/admin-apps',
      undefined,
      15_000
    );

    if (!res.ok || !res.data) {
      return NextResponse.json({
        success: true,
        connected: res.status === 404,
        upgradeRequired: res.status === 404,
        deployedApps,
        availableDomains,
        error:
          res.status === 404
            ? 'Ubuntu Host Agent needs the updated server.mjs pushed to enable My Server Apps.'
            : res.error || 'Could not reach Ubuntu Host Agent.',
      });
    }

    const appsObj = (res.data.apps || {}) as Record<string, Record<string, unknown>>;
    const customContainers = Array.isArray(res.data.customContainers)
      ? (res.data.customContainers as Array<{
          name: string;
          state: string;
          status: string;
          image: string;
          ports: string;
          envCount?: number;
          envKeys?: string[];
        }>)
      : [];
    const availableTenantVpns = Array.isArray(res.data.availableTenantVpns)
      ? (res.data.availableTenantVpns as string[])
      : [];

    const enrichedDeployed = deployedApps.map(app => {
      const live = customContainers.find(c => c.name === app.containerName);
      return {
        ...app,
        liveState: live?.state || 'stopped',
        liveStatus: live?.status || 'Not running',
        envCount: typeof live?.envCount === 'number' ? live.envCount : (app.envCount ?? 0),
        envKeys: Array.isArray(live?.envKeys) ? live.envKeys : (app.envKeys ?? []),
      };
    });

    const italyIp =
      typeof appsObj?.expressvpnItaly?.exitIp === 'string' ? appsObj.expressvpnItaly.exitIp : '';
    const mailboxIp =
      typeof appsObj?.mailboxScanner?.vpnExitIp === 'string'
        ? appsObj.mailboxScanner.vpnExitIp
        : italyIp;
    const sharedGeo = italyIp ? await lookupGeoIp(italyIp) : mailboxIp ? await lookupGeoIp(mailboxIp) : null;
    if (sharedGeo) {
      if (appsObj.expressvpnItaly) appsObj.expressvpnItaly.geo = sharedGeo;
      if (appsObj.mailboxScanner) appsObj.mailboxScanner.geo = sharedGeo;
    }

    return NextResponse.json({
      success: true,
      connected: true,
      upgradeRequired: false,
      checkedAt: res.data.checkedAt,
      apps: appsObj,
      deployedApps: enrichedDeployed,
      availableDomains,
      availableTenantVpns,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to load admin apps') },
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

    const agentCfg = await getHostAgentConfig();
    if (!agentCfg.enabled || !agentCfg.baseUrl) {
      return NextResponse.json(
        { success: false, error: 'Ubuntu Host Agent is not connected.' },
        { status: 503 }
      );
    }

    const contentType = (request.headers.get('content-type') || '').toLowerCase();

    // 1. Multipart upload: either a <= 4 MB chunk OR a direct small .zip upload
    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      const mode = String(form.get('mode') || '').trim();

      // 1.0 Chunked upload (<= 4 MB per chunk — works on Vercel's 4.5 MB limit for ZIPs up to 500 MB)
      if (mode === 'upload_chunk') {
        const uploadId = String(form.get('uploadId') || '').trim();
        const chunkIndex = Number(form.get('chunkIndex'));
        const totalChunks = Number(form.get('totalChunks'));
        const chunkEntry = form.get('chunk');

        if (!UPLOAD_ID_RE.test(uploadId)) {
          return NextResponse.json({ success: false, error: 'Invalid uploadId.' }, { status: 400 });
        }
        if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > 300) {
          return NextResponse.json({ success: false, error: 'Invalid totalChunks.' }, { status: 400 });
        }
        if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= totalChunks) {
          return NextResponse.json({ success: false, error: 'Invalid chunkIndex.' }, { status: 400 });
        }
        if (!(chunkEntry instanceof Blob) || chunkEntry.size <= 0 || chunkEntry.size > MAX_CHUNK_BYTES) {
          return NextResponse.json(
            { success: false, error: 'Upload chunk must be between 1 byte and 4 MB.' },
            { status: 400 }
          );
        }

        const chunkBuf = Buffer.from(await chunkEntry.arrayBuffer());
        const chunkRes = await callHostAgent<{
          success?: boolean;
          uploadId?: string;
          chunkIndex?: number;
          totalChunks?: number;
          error?: string;
        }>(
          agentCfg,
          'POST',
          '/api/uploads/chunk',
          {
            uploadId,
            chunkIndex,
            totalChunks,
            chunkBase64: chunkBuf.toString('base64'),
          },
          45_000
        );

        if (!chunkRes.ok) {
          const hint =
            chunkRes.status === 404
              ? 'Ubuntu Host Agent needs the latest server.mjs pushed (supports chunked uploads & live builds). Run: scp .\\ubuntu-host-agent\\server.mjs ubuntu-remote:/home/ab/ubuntu-host-agent/server.mjs && ssh -t ubuntu-remote "sudo systemctl restart ish-host-agent"'
              : chunkRes.data?.error || chunkRes.error || `Chunk ${chunkIndex + 1}/${totalChunks} upload failed.`;
          return NextResponse.json(
            { success: false, error: hint, upgradeRequired: chunkRes.status === 404 },
            { status: chunkRes.status >= 400 ? chunkRes.status : 502 }
          );
        }

        return NextResponse.json({
          success: true,
          uploadId,
          chunkIndex,
          totalChunks,
        });
      }

      const appId = String(form.get('appId') || '').trim();
      const file = form.get('file');

      if (!(file instanceof File)) {
        return NextResponse.json(
          { success: false, error: 'Select a .zip file to upload.' },
          { status: 400 }
        );
      }
      if (!file.name.toLowerCase().endsWith('.zip')) {
        return NextResponse.json(
          { success: false, error: 'Only .zip archive files are supported.' },
          { status: 400 }
        );
      }
      if (file.size <= 0 || file.size > MAX_ADMIN_ZIP_BYTES) {
        return NextResponse.json(
          { success: false, error: 'ZIP file must be between 1 byte and 500 MB.' },
          { status: 400 }
        );
      }

      const buf = Buffer.from(await file.arrayBuffer());
      const sec = validateZipSecurity(buf);
      if (!sec.ok) {
        return NextResponse.json(
          { success: false, error: sec.error || 'ZIP failed security check.' },
          { status: 400 }
        );
      }

      // 1a. Deploy new Admin-only project ZIP or redeploy existing custom Admin app
      if (appId === 'new_custom' || appId === 'custom') {
        const rawName = String(form.get('name') || '').trim() || file.name.replace(/\.zip$/i, '');
        const existingId = String(form.get('deployedAppId') || '').trim();
        const existingSlug = String(form.get('slug') || '').trim().toLowerCase();
        const hostname = String(form.get('hostname') || '').trim().toLowerCase();
        const vpnProfile = String(form.get('vpnProfile') || '').trim().toLowerCase();
        const rawEnvText = form.has('envText') ? String(form.get('envText') ?? '') : undefined;

        if (hostname && !isValidHostname(hostname)) {
          return NextResponse.json(
            { success: false, error: 'Invalid public hostname (e.g. tool.fuiio.com).' },
            { status: 400 }
          );
        }

        const safeBase =
          rawName
            .toLowerCase()
            .replace(/[^a-z0-9-]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 26) || 'app';
        const slug =
          existingSlug && /^[a-z0-9][a-z0-9-]{2,46}$/.test(existingSlug)
            ? existingSlug
            : `adm-${safeBase}-${crypto.randomBytes(2).toString('hex')}`.slice(0, 40);

        const deployRes = await callHostAgent<{
          success?: boolean;
          ok?: boolean;
          containerName?: string;
          internalPort?: number | null;
          url?: string;
          envCount?: number;
          envKeys?: string[];
          buildPlan?: HostBuildPlan;
          buildLog?: string;
          error?: string;
        }>(
          agentCfg,
          'POST',
          '/api/deploy/zip',
          {
            slug,
            engine: 'offshore',
            stackType: sec.inspection.detectedStack,
            zipBase64: buf.toString('base64'),
            hostname,
            vpnProfile,
            ...(rawEnvText !== undefined ? { envText: rawEnvText } : {}),
            adminOwned: true,
          },
          300_000
        );

        await appendHostAuditEvent({
          actor: 'admin',
          action: existingSlug ? 'admin_app.custom_redeploy' : 'admin_app.custom_deploy',
          targetType: 'project',
          targetId: slug,
          result: deployRes.ok ? 'success' : 'error',
          summary: deployRes.ok
            ? `Deployed Admin app "${rawName}" (${deployRes.data?.buildPlan?.framework || sec.inspection.detectedStack}) -> ${deployRes.data?.url || slug}`
            : `Failed deploying Admin app "${rawName}": ${deployRes.data?.error || deployRes.error || 'build failed'}`,
        }).catch(() => {});

        if (!deployRes.ok || !deployRes.data?.ok) {
          return NextResponse.json(
            {
              success: false,
              error: deployRes.data?.error || deployRes.error || 'Failed to build & deploy Admin app.',
              output: deployRes.data?.buildLog || '',
              buildPlan: deployRes.data?.buildPlan || sec.inspection.buildPlan,
            },
            { status: deployRes.status >= 400 ? deployRes.status : 502 }
          );
        }

        const saved = await upsertAdminDeployedApp({
          ...(existingId ? { id: existingId } : {}),
          name: rawName,
          slug,
          containerName: deployRes.data.containerName || `tenant-${slug}`,
          hostname: hostname || undefined,
          url: deployRes.data.url || undefined,
          internalPort: deployRes.data.internalPort,
          egressMode: vpnProfile ? 'vpn' : 'direct',
          vpnProfile: vpnProfile || undefined,
          envCount: typeof deployRes.data.envCount === 'number' ? deployRes.data.envCount : undefined,
          envKeys: Array.isArray(deployRes.data.envKeys) ? deployRes.data.envKeys : undefined,
          buildPlan: deployRes.data.buildPlan || sec.inspection.buildPlan,
        });

        return NextResponse.json({
          success: true,
          app: saved,
          buildPlan: saved.buildPlan,
          message: `Deployed "${saved.name}" (${saved.buildPlan?.framework || 'App'} · ${saved.buildPlan?.baseImage || 'Docker'})${saved.url ? ` at ${saved.url}` : ''}!`,
          output: deployRes.data.buildLog || '',
        });
      }

      // 1b. Update existing Kopi or Mailbox Scanner
      if (appId !== 'kopi' && appId !== 'mailbox-scanner') {
        return NextResponse.json(
          { success: false, error: 'Unsupported ZIP update target.' },
          { status: 400 }
        );
      }

      const res = await callHostAgent<{
        success?: boolean;
        message?: string;
        output?: string;
        error?: string;
      }>(
        agentCfg,
        'POST',
        '/api/admin-apps/update',
        { appId, zipBase64: buf.toString('base64') },
        360_000
      );

      await appendHostAuditEvent({
        actor: 'admin',
        action: 'admin_app.zip_update',
        targetType: 'project',
        targetId: appId,
        result: res.ok ? 'success' : 'error',
        summary: res.ok
          ? res.data?.message || `Updated ${appId} from ${file.name}.`
          : `Failed updating ${appId} from ${file.name}: ${res.error || 'build error'}`,
      }).catch(() => {});

      if (!res.ok || !res.data?.success) {
        return NextResponse.json(
          {
            success: false,
            error: res.data?.error || res.error || `Failed to update ${appId}.`,
            output: res.data?.output || '',
          },
          { status: res.status >= 400 ? res.status : 502 }
        );
      }

      return NextResponse.json({
        success: true,
        message: res.data.message || `Updated ${appId} successfully.`,
        output: res.data.output || '',
      });
    }

    // 2. JSON Control / Rebuild / Logs / Git Pull Action
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const appId = typeof body?.appId === 'string' ? body.appId.trim() : '';
    const action = typeof body?.action === 'string' ? body.action.trim() : '';

    if (!appId || !action) {
      return NextResponse.json(
        { success: false, error: 'appId and action are required.' },
        { status: 400 }
      );
    }

    if (action === 'start_zip_update') {
      if (appId !== 'kopi' && appId !== 'mailbox-scanner') {
        return NextResponse.json(
          { success: false, error: 'Unsupported ZIP update target.' },
          { status: 400 }
        );
      }
      const uploadId = typeof body?.uploadId === 'string' ? body.uploadId.trim() : '';
      const fileName = typeof body?.fileName === 'string' ? body.fileName.trim() : 'update.zip';
      if (!UPLOAD_ID_RE.test(uploadId)) {
        return NextResponse.json({ success: false, error: 'Invalid uploadId.' }, { status: 400 });
      }

      const startRes = await callHostAgent<{
        success?: boolean;
        async?: boolean;
        jobId?: string;
        status?: string;
        error?: string;
      }>(
        agentCfg,
        'POST',
        '/api/admin-apps/update',
        { appId, uploadId, async: true, meta: { fileName } },
        25_000
      );

      if (!startRes.ok || !startRes.data?.jobId) {
        return NextResponse.json(
          {
            success: false,
            error:
              startRes.data?.error ||
              startRes.error ||
              `Failed to start ${appId} update job on Ubuntu.`,
          },
          { status: startRes.status >= 400 ? startRes.status : 502 }
        );
      }

      return NextResponse.json({
        success: true,
        async: true,
        jobId: startRes.data.jobId,
        status: startRes.data.status || 'running',
      });
    }

    if (action === 'start_custom_deploy') {
      const uploadId = typeof body?.uploadId === 'string' ? body.uploadId.trim() : '';
      const fileName = typeof body?.fileName === 'string' ? body.fileName.trim() : 'project.zip';
      const rawName =
        (typeof body?.name === 'string' ? body.name.trim() : '') || fileName.replace(/\.zip$/i, '');
      const existingId = typeof body?.deployedAppId === 'string' ? body.deployedAppId.trim() : '';
      const existingSlug =
        typeof body?.slug === 'string' ? body.slug.trim().toLowerCase() : '';
      const hostname =
        typeof body?.hostname === 'string' ? body.hostname.trim().toLowerCase() : '';
      const vpnProfile =
        typeof body?.vpnProfile === 'string' ? body.vpnProfile.trim().toLowerCase() : '';
      const vpnContainer = Boolean(body?.vpnContainer);
      const envText = typeof body?.envText === 'string' ? body.envText : undefined;

      if (!UPLOAD_ID_RE.test(uploadId)) {
        return NextResponse.json({ success: false, error: 'Invalid uploadId.' }, { status: 400 });
      }
      if (hostname && !isValidHostname(hostname)) {
        return NextResponse.json(
          { success: false, error: 'Invalid public hostname (e.g. tool.fuiio.com).' },
          { status: 400 }
        );
      }

      const safeBase =
        rawName
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 26) || 'app';
      const slug =
        existingSlug && /^[a-z0-9][a-z0-9-]{2,46}$/.test(existingSlug)
          ? existingSlug
          : `adm-${safeBase}-${crypto.randomBytes(2).toString('hex')}`.slice(0, 40);

      const startRes = await callHostAgent<{
        success?: boolean;
        ok?: boolean;
        async?: boolean;
        jobId?: string;
        status?: string;
        error?: string;
      }>(
        agentCfg,
        'POST',
        '/api/deploy/zip',
        {
          slug,
          engine: 'offshore',
          uploadId,
          hostname,
          vpnProfile,
          vpnContainer,
          ...(envText !== undefined ? { envText } : {}),
          adminOwned: true,
          async: true,
          meta: { existingId, name: rawName, slug, hostname, vpnProfile, vpnContainer, fileName },
        },
        25_000
      );

      if (!startRes.ok || !startRes.data?.jobId) {
        return NextResponse.json(
          {
            success: false,
            error:
              startRes.data?.error ||
              startRes.error ||
              `Failed to start deploy job for "${rawName}".`,
          },
          { status: startRes.status >= 400 ? startRes.status : 502 }
        );
      }

      return NextResponse.json({
        success: true,
        async: true,
        jobId: startRes.data.jobId,
        slug,
        status: startRes.data.status || 'running',
      });
    }

    if (action === 'git_update') {
      const useAsync = body?.async !== false;
      const res = await callHostAgent<{
        success?: boolean;
        async?: boolean;
        jobId?: string;
        status?: string;
        message?: string;
        output?: string;
        error?: string;
      }>(
        agentCfg,
        'POST',
        '/api/admin-apps/update',
        { appId, gitPull: true, ...(useAsync ? { async: true } : {}) },
        useAsync ? 25_000 : 360_000
      );

      if (useAsync && res.ok && res.data?.jobId) {
        return NextResponse.json({
          success: true,
          async: true,
          jobId: res.data.jobId,
          status: res.data.status || 'running',
        });
      }

      await appendHostAuditEvent({
        actor: 'admin',
        action: 'admin_app.git_update',
        targetType: 'project',
        targetId: appId,
        result: res.ok ? 'success' : 'error',
        summary: res.ok
          ? res.data?.message || `Pulled & rebuilt ${appId}.`
          : res.error || `git update failed for ${appId}.`,
      }).catch(() => {});

      return NextResponse.json(
        {
          success: Boolean(res.ok && res.data?.success),
          message: res.data?.message,
          output: res.data?.output,
          error: res.ok ? undefined : res.data?.error || res.error,
        },
        { status: res.ok ? 200 : res.status >= 400 ? res.status : 502 }
      );
    }

    const isLongOp = action === 'rebuild' || action === 'rebuild_broker_image';
    const useAsyncLongOp = isLongOp && body?.async !== false;
    const res = await callHostAgent<Record<string, unknown>>(
      agentCfg,
      'POST',
      '/api/admin-apps/action',
      useAsyncLongOp ? { ...(body || {}), async: true } : body || {},
      useAsyncLongOp ? 25_000 : isLongOp ? 360_000 : 35_000
    );

    if (useAsyncLongOp && res.ok && typeof res.data?.jobId === 'string') {
      return NextResponse.json({
        success: true,
        async: true,
        jobId: res.data.jobId,
        status: res.data.status || 'running',
      });
    }

    const geo =
      res.ok && typeof res.data?.exitIp === 'string' && res.data.exitIp.trim()
        ? await lookupGeoIp(res.data.exitIp)
        : null;

    if (action !== 'logs' && action !== 'get_env') {
      await appendHostAuditEvent({
        actor: 'admin',
        action: `admin_app.${action}`,
        targetType: 'project',
        targetId:
          typeof body?.containerName === 'string' && body.containerName.trim()
            ? body.containerName.trim()
            : appId,
        result: res.ok ? 'success' : res.status === 409 ? 'blocked' : 'error',
        summary: res.ok
          ? geo?.locationLabel && typeof res.data?.exitIp === 'string'
            ? `Verified egress for ${appId}: ${res.data.exitIp} — ${geo.locationLabel}`
            : String(res.data?.message || `Executed ${action} on ${appId}.`)
          : res.error || `Failed ${action} on ${appId}.`,
      }).catch(() => {});
    }

    if (!res.ok || !res.data) {
      return NextResponse.json(
        {
          success: false,
          error: res.error || `Action "${action}" failed on ${appId}.`,
          output: typeof res.data?.output === 'string' ? res.data.output : undefined,
        },
        { status: res.status >= 400 ? res.status : 502 }
      );
    }

    if (
      appId === 'custom' &&
      action === 'set_env' &&
      typeof body?.deployedAppId === 'string' &&
      body.deployedAppId.trim()
    ) {
      const cnt = typeof res.data.envCount === 'number' ? res.data.envCount : 0;
      const keys = Array.isArray(res.data.envKeys) ? (res.data.envKeys as string[]) : [];
      await updateAdminDeployedAppEnvMeta(body.deployedAppId.trim(), cnt, keys).catch(() => {});
    }

    if (appId === 'custom' && action === 'delete' && typeof body?.deployedAppId === 'string' && body.deployedAppId.trim()) {
      await deleteAdminDeployedApp(body.deployedAppId.trim()).catch(() => {});
    }

    return NextResponse.json({
      success: true,
      ...res.data,
      ...(geo ? { geo } : {}),
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Admin app action failed') },
      { status: 500 }
    );
  }
}
