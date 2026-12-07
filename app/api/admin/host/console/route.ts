import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '@/lib/auth';
import { appendHostAuditEvent, getHostAgentConfig } from '@/lib/store';
import { callHostAgent } from '@/lib/host-agent';
import { checkPersistentRateLimit, getClientIp, rateLimitHeaders } from '@/lib/rate-limit';
import { safeErrorMessage, verifySameOrigin } from '@/lib/security';

export const dynamic = 'force-dynamic';

interface AgentConsoleResponse {
  success?: boolean;
  blocked?: boolean;
  cwd?: string;
  nextCwd?: string;
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  durationMs?: number;
  truncated?: boolean;
  error?: string;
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

    const ip = getClientIp(request);
    const rate = await checkPersistentRateLimit({
      namespace: 'admin-host-console',
      key: ip,
      maxRequests: 30,
      windowMs: 60_000,
    });
    const rlHeaders = rateLimitHeaders(rate);
    if (!rate.allowed) {
      return NextResponse.json(
        {
          success: false,
          error: `Rate limit reached. Please wait ${rate.retryAfterSeconds}s.`,
        },
        { status: 429, headers: rlHeaders }
      );
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const command = typeof body?.command === 'string' ? body.command.trim() : '';
    const cwd = typeof body?.cwd === 'string' ? body.cwd.trim() : '/home/ab';
    const timeoutMs = Math.max(3000, Math.min(60000, Number(body?.timeoutMs) || 25000));

    if (!command) {
      return NextResponse.json(
        { success: false, error: 'Command cannot be empty.' },
        { status: 400, headers: rlHeaders }
      );
    }
    if (command.length > 2000) {
      return NextResponse.json(
        { success: false, error: 'Command exceeds 2000 character limit.' },
        { status: 400, headers: rlHeaders }
      );
    }

    const agentCfg = await getHostAgentConfig();
    if (!agentCfg.enabled || !agentCfg.baseUrl) {
      return NextResponse.json(
        {
          success: false,
          error: 'Ubuntu Host Agent is not connected. Configure it in Node Overview first.',
        },
        { status: 503, headers: rlHeaders }
      );
    }

    const agentRes = await callHostAgent<AgentConsoleResponse>(
      agentCfg,
      'POST',
      '/api/console/exec',
      { command, cwd, timeoutMs },
      timeoutMs + 5000
    );

    const previewCmd = command.length > 140 ? `${command.slice(0, 140)}…` : command;

    if (!agentRes.ok || !agentRes.data) {
      const blocked = agentRes.status === 403 || Boolean(agentRes.data?.blocked);
      await appendHostAuditEvent({
        actor: 'admin',
        action: 'console.exec',
        targetType: 'agent',
        targetId: cwd || '/home/ab',
        result: blocked ? 'blocked' : 'error',
        summary: `${blocked ? 'Blocked' : 'Failed'} remote command: \`${previewCmd}\` (${agentRes.error || `HTTP ${agentRes.status}`})`,
      }).catch(() => {});

      const hint =
        agentRes.status === 404
          ? 'Ubuntu agent does not have /api/console/exec yet. Push updated server.mjs and restart ish-host-agent.'
          : agentRes.error || 'Remote command failed.';

      return NextResponse.json(
        { success: false, blocked, error: hint },
        { status: agentRes.status >= 400 ? agentRes.status : 502, headers: rlHeaders }
      );
    }

    const data = agentRes.data;
    await appendHostAuditEvent({
      actor: 'admin',
      action: 'console.exec',
      targetType: 'agent',
      targetId: data.cwd || cwd || '/home/ab',
      result: data.exitCode === 0 ? 'success' : 'error',
      summary: `Ran \`${previewCmd}\` (exit ${data.exitCode ?? 0}, ${data.durationMs ?? 0}ms)`,
    }).catch(() => {});

    return NextResponse.json(
      {
        success: true,
        cwd: data.cwd || cwd,
        nextCwd: data.nextCwd || data.cwd || cwd,
        exitCode: data.exitCode ?? 0,
        stdout: data.stdout || '',
        stderr: data.stderr || '',
        durationMs: data.durationMs ?? 0,
        truncated: Boolean(data.truncated),
      },
      { headers: rlHeaders }
    );
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Remote command execution failed') },
      { status: 500 }
    );
  }
}
