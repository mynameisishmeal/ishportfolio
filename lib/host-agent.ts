import crypto from 'crypto';
import { isSafeHttpUrl } from './format';
import { DomainRouteRecord, HostAgentConfig, HostRuntimeType } from './types';

// Reserved host ports documented in ubuntu-hosting-platform-ai-handover.md (Section 6.4)
export const RESERVED_HOST_PORTS: { port: number; service: string }[] = [
  { port: 22, service: 'SSH' },
  { port: 80, service: 'Nginx' },
  { port: 3000, service: 'Kopi (Next.js systemd)' },
  { port: 4190, service: 'Ubuntu Host Management Agent' },
  { port: 5001, service: 'Mailbox Scanner (host origin -> container 5000)' },
  { port: 8085, service: 'Broker container (mapped 8080)' },
  { port: 9085, service: 'Broker container (mapped 8081)' },
];

export const PROTECTED_WORKLOAD_NAMES = new Set([
  'kopi',
  'kopi.service',
  'nginx',
  'nginx.service',
  'ssh',
  'sshd',
  'cloudflared',
  'cloudflared.service',
  'mailbox-scanner',
  'mailbox-scanner.service',
  'expressvpn-italy',
  'italy',
]);

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/;
const PROFILE_RE = /^[a-z][a-z0-9-]{1,24}$/;
const REGION_RE = /^[a-z0-9][a-z0-9()-]{1,64}$/;
const CONTAINER_OR_UNIT_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}$/;
const HOSTNAME_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

export function isValidSlug(value: string): boolean {
  return SLUG_RE.test(value.trim());
}

export function isValidVpnProfileName(value: string): boolean {
  return PROFILE_RE.test(value.trim().toLowerCase());
}

export function isValidVpnRegion(value: string): boolean {
  return REGION_RE.test(value.trim().toLowerCase());
}

export function isValidTargetName(value: string): boolean {
  return CONTAINER_OR_UNIT_RE.test(value.trim());
}

export function isValidHostname(value: string): boolean {
  return HOSTNAME_RE.test(value.trim());
}

export function isProtectedWorkload(name?: string | null): boolean {
  if (!name) return false;
  const clean = name.trim().toLowerCase();
  return PROTECTED_WORKLOAD_NAMES.has(clean);
}

export function isReservedHostPort(port: number): { reserved: boolean; service?: string } {
  const hit = RESERVED_HOST_PORTS.find(item => item.port === port);
  return hit ? { reserved: true, service: hit.service } : { reserved: false };
}

export function isValidAppPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1024 && port <= 65535;
}

export function maskAgentSecret(value: string): string {
  const clean = value.trim();
  if (!clean) return '';
  if (clean.length <= 8) return '••••••••';
  return `${clean.slice(0, 4)}••••••${clean.slice(-4)}`;
}

export function signAgentRequest(input: {
  signingSecret: string;
  timestamp: string;
  method: string;
  path: string;
  body: string;
}): string {
  const bodyHash = crypto.createHash('sha256').update(input.body, 'utf8').digest('hex');
  const canonical = `${input.timestamp}.${input.method.toUpperCase()}.${input.path}.${bodyHash}`;
  return crypto
    .createHmac('sha256', input.signingSecret.trim())
    .update(canonical, 'utf8')
    .digest('hex');
}

export function verifyAgentSignature(input: {
  signingSecret: string;
  timestamp: string;
  method: string;
  path: string;
  body: string;
  providedSignature: string;
  nowSeconds?: number;
  maxSkewSeconds?: number;
}): boolean {
  const tsNum = Number(input.timestamp);
  const nowSec = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const maxSkew = input.maxSkewSeconds ?? 60;
  if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > maxSkew) {
    return false;
  }
  const expected = signAgentRequest({
    signingSecret: input.signingSecret,
    timestamp: input.timestamp,
    method: input.method,
    path: input.path,
    body: input.body,
  });
  const a = Buffer.from(input.providedSignature.trim().toLowerCase(), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function buildCloudflareTunnelPreview(routes: DomainRouteRecord[]): string {
  const lines = [
    '# Preview only — review carefully before applying to Cloudflare Tunnel.',
    '# Existing protected workloads are preserved and NEVER modified automatically.',
    'ingress:',
    '  # Preserved existing route (Mailbox Scanner -> Italy VPN container):',
    '  - hostname: s.0uth.com',
    '    service: http://127.0.0.1:5001',
  ];

  const seen = new Set<string>(['s.0uth.com']);
  for (const r of routes) {
    const host = r.hostname.trim().toLowerCase();
    if (!host || seen.has(host)) continue;
    seen.add(host);
    lines.push(`  - hostname: ${host}`);
    lines.push(`    service: ${r.localOrigin}`);
  }
  lines.push('  - service: http_status:404');
  return lines.join('\n');
}

export interface AgentCallResult<T = unknown> {
  ok: boolean;
  configured: boolean;
  status: number;
  data?: T;
  error?: string;
}

export async function callHostAgent<T = unknown>(
  cfg: HostAgentConfig,
  method: 'GET' | 'POST' | 'DELETE',
  endpointPath: string,
  payload?: Record<string, unknown>,
  timeoutMs = 12000
): Promise<AgentCallResult<T>> {
  if (!cfg.enabled || !cfg.baseUrl || !cfg.authToken || !cfg.signingSecret) {
    return {
      ok: false,
      configured: false,
      status: 503,
      error: 'Ubuntu Host Management Agent is not connected yet.',
    };
  }

  if (!isSafeHttpUrl(cfg.baseUrl)) {
    return {
      ok: false,
      configured: false,
      status: 400,
      error: 'Host Agent Base URL must be a valid http:// or https:// URL.',
    };
  }

  const normalizedPath = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
  const url = `${cfg.baseUrl.replace(/\/+$/, '')}${normalizedPath}`;
  const bodyStr = payload ? JSON.stringify(payload) : '';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = signAgentRequest({
    signingSecret: cfg.signingSecret,
    timestamp,
    method,
    path: normalizedPath,
    body: bodyStr,
  });

  try {
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${cfg.authToken.trim()}`,
        'X-Agent-Timestamp': timestamp,
        'X-Agent-Signature': signature,
        ...(bodyStr ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(bodyStr ? { body: bodyStr } : {}),
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });

    const json = (await res.json().catch(() => null)) as {
      success?: boolean;
      error?: string;
    } & T | null;

    if (!res.ok || !json || json.success === false) {
      return {
        ok: false,
        configured: true,
        status: res.status,
        data: json || undefined,
        error: json?.error || `Host agent returned HTTP ${res.status}.`,
      };
    }

    return {
      ok: true,
      configured: true,
      status: res.status,
      data: json,
    };
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : 'Host agent unreachable.';
    return {
      ok: false,
      configured: true,
      status: 502,
      error: `Could not reach Ubuntu Host Agent: ${reason}`,
    };
  }
}

export interface AgentHealthResponse {
  success: boolean;
  hostname?: string;
  os?: string;
  kernel?: string;
  arch?: string;
  uptimeSeconds?: number;
  loadAvg?: number[];
  memory?: { totalMb: number; usedMb: number; freeMb: number; percent: number };
  disk?: { totalGb: string; usedGb: string; availGb: string; percent: string };
  battery?: {
    present: boolean;
    percent: number | null;
    status: string;
    acOnline: boolean | null;
    name?: string;
  };
  docker?: { available: boolean; runningContainers: number; totalContainers: number };
  coreServices?: { name: string; active: string; subState: string }[];
  checkedAt?: string;
}

export interface AgentInventoryResponse {
  success: boolean;
  containers?: { name: string; status: string; state: string; image: string; ports: string }[];
  volumes?: string[];
  services?: { name: string; active: string; subState: string }[];
  vpnCliAvailable?: boolean;
  checkedAt?: string;
}

export interface AgentVpnProfileLive {
  name: string;
  containerName: string;
  containerState: string;
  status: 'connected' | 'disconnected' | 'not_logged_in' | 'stopped' | 'unknown';
  region: string;
  exitIp: string;
  networkLock: string;
  dependentContainers: string[];
  protectedProfile: boolean;
}

export interface AgentVpnGatewaySlot {
  slot: number;
  name: string;
  containerName: string;
  tenantNetwork: string;
  transitNetwork: string;
  subnet: string;
  gatewayIp: string;
  containerState: string;
  status: 'connected' | 'disconnected' | 'not_logged_in' | 'connecting' | 'stopped' | 'unknown';
  loggedIn: boolean;
  region: string;
  exitIp: string;
  tunUp: boolean;
  dnsServer: string;
  attachedTenants: string[];
}

export interface AgentVpnGatewayInventory {
  slots: AgentVpnGatewaySlot[];
  totalSlots: number;
  loggedInSlots: number;
  connectedSlots: number;
  freeSlots: number;
  activeRegions: string[];
  checkedAt?: string;
}

export async function fetchAgentVpnGateways(cfg: HostAgentConfig) {
  return callHostAgent<{ success: boolean } & AgentVpnGatewayInventory>(
    cfg,
    'GET',
    '/api/vpn-gateways',
    undefined,
    12000
  );
}

export async function callAgentVpnGatewayLogin(
  cfg: HostAgentConfig,
  input: { slot: number; activationCode: string }
) {
  return callHostAgent<{ success: boolean; message?: string; slot?: AgentVpnGatewaySlot }>(
    cfg,
    'POST',
    `/api/vpn-gateways/${encodeURIComponent(String(input.slot))}/login`,
    { activationCode: input.activationCode },
    30000
  );
}

export async function callAgentVpnGatewayConnect(
  cfg: HostAgentConfig,
  input: { slot: number; region: string; force?: boolean }
) {
  return callHostAgent<{ success: boolean; message?: string; slot?: AgentVpnGatewaySlot }>(
    cfg,
    'POST',
    `/api/vpn-gateways/${encodeURIComponent(String(input.slot))}/connect`,
    { region: input.region, ...(input.force ? { force: true } : {}) },
    45000
  );
}

export async function callAgentVpnGatewayDisconnect(
  cfg: HostAgentConfig,
  input: { slot: number; force?: boolean }
) {
  return callHostAgent<{ success: boolean; message?: string; slot?: AgentVpnGatewaySlot }>(
    cfg,
    'POST',
    `/api/vpn-gateways/${encodeURIComponent(String(input.slot))}/disconnect`,
    { ...(input.force ? { force: true } : {}) },
    20000
  );
}

export async function callAgentVpnGatewayLogout(cfg: HostAgentConfig, slot: number) {
  return callHostAgent<{ success: boolean; message?: string; slot?: AgentVpnGatewaySlot }>(
    cfg,
    'POST',
    `/api/vpn-gateways/${encodeURIComponent(String(slot))}/logout`,
    {},
    20000
  );
}

export async function fetchAgentHealth(cfg: HostAgentConfig) {
  return callHostAgent<AgentHealthResponse>(cfg, 'GET', '/api/health', undefined, 8000);
}

export async function fetchAgentInventory(cfg: HostAgentConfig) {
  return callHostAgent<AgentInventoryResponse>(cfg, 'GET', '/api/inventory', undefined, 10000);
}

export async function fetchAgentVpnProfiles(cfg: HostAgentConfig) {
  return callHostAgent<{ success: boolean; profiles: AgentVpnProfileLive[]; checkedAt?: string }>(
    cfg,
    'GET',
    '/api/vpn/profiles',
    undefined,
    12000
  );
}

export async function callAgentVpnCreate(
  cfg: HostAgentConfig,
  input: { profile: string; region: string }
) {
  return callHostAgent<{ success: boolean; message?: string }>(cfg, 'POST', '/api/vpn/profiles', input, 25000);
}

export async function callAgentVpnLogin(
  cfg: HostAgentConfig,
  input: { profile: string; activationCode: string }
) {
  return callHostAgent<{ success: boolean; message?: string }>(
    cfg,
    'POST',
    `/api/vpn/profiles/${encodeURIComponent(input.profile)}/login`,
    { activationCode: input.activationCode },
    25000
  );
}

export async function callAgentVpnConnect(
  cfg: HostAgentConfig,
  input: { profile: string; region: string }
) {
  return callHostAgent<{ success: boolean; message?: string; exitIp?: string }>(
    cfg,
    'POST',
    `/api/vpn/profiles/${encodeURIComponent(input.profile)}/connect`,
    { region: input.region },
    25000
  );
}

export async function callAgentVpnLogout(cfg: HostAgentConfig, profile: string) {
  return callHostAgent<{ success: boolean; message?: string }>(
    cfg,
    'POST',
    `/api/vpn/profiles/${encodeURIComponent(profile)}/logout`,
    {},
    15000
  );
}

export async function callAgentVpnDelete(cfg: HostAgentConfig, profile: string) {
  return callHostAgent<{ success: boolean; message?: string }>(
    cfg,
    'DELETE',
    `/api/vpn/profiles/${encodeURIComponent(profile)}`,
    undefined,
    20000
  );
}

export async function callAgentProjectAction(
  cfg: HostAgentConfig,
  input: {
    target: string;
    runtimeType: HostRuntimeType;
    action: 'start' | 'stop' | 'restart';
    vpnProfile?: string;
    confirmProtected?: boolean;
  }
) {
  return callHostAgent<{ success: boolean; message?: string }>(
    cfg,
    'POST',
    `/api/projects/${encodeURIComponent(input.target)}/${input.action}`,
    {
      runtimeType: input.runtimeType,
      ...(input.vpnProfile ? { vpnProfile: input.vpnProfile } : {}),
      ...(input.confirmProtected ? { confirmProtected: true } : {}),
    },
    20000
  );
}

export async function fetchAgentProjectLogs(
  cfg: HostAgentConfig,
  input: { target: string; runtimeType: HostRuntimeType; lines?: number }
) {
  const safeLines = Math.max(10, Math.min(200, Math.floor(input.lines || 80)));
  return callHostAgent<{ success: boolean; logs: string }>(
    cfg,
    'GET',
    `/api/projects/${encodeURIComponent(input.target)}/logs?runtimeType=${encodeURIComponent(
      input.runtimeType
    )}&lines=${safeLines}`,
    undefined,
    12000
  );
}

export async function fetchAgentProjectEgress(cfg: HostAgentConfig, containerName: string) {
  return callHostAgent<{
    success: boolean;
    containerName: string;
    exitIp: string;
    networkMode: string;
    checkedAt: string;
  }>(cfg, 'GET', `/api/projects/${encodeURIComponent(containerName)}/egress-check`, undefined, 15000);
}

export async function probeAgentLocalOrigin(cfg: HostAgentConfig, port: number) {
  return callHostAgent<{
    success: boolean;
    port: number;
    reachable: boolean;
    httpStatus?: number;
    latencyMs?: number;
  }>(cfg, 'POST', '/api/domains/probe', { port }, 10000);
}
