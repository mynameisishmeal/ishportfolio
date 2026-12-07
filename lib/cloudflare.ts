import crypto from 'node:crypto';
import type { HostPoolDomainMode } from '@/lib/types';

const CF_API = 'https://api.cloudflare.com/client/v4';

/**
 * Official Cloudflare pre-filled API Token creation popup URL.
 * Pre-selects minimal permissions: Zone:Read, DNS:Edit, Cloudflare Tunnel:Edit.
 */
export function buildCloudflareTokenPopupUrl(tokenName = 'iabraham Hosting Auto-Router'): string {
  const perms = [
    { key: 'zone', type: 'read' },
    { key: 'dns', type: 'edit' },
    { key: 'argotunnel', type: 'edit' },
  ];
  const params = new URLSearchParams({
    permissionGroupKeys: JSON.stringify(perms),
    accountId: '*',
    zoneId: 'all',
    name: tokenName,
  });
  return `https://dash.cloudflare.com/profile/api-tokens?${params.toString()}`;
}

function getEncryptionKey(): Buffer {
  const rawSecret =
    process.env.CLOUDFLARE_TOKEN_ENCRYPTION_KEY ||
    process.env.ADMIN_SESSION_SECRET ||
    process.env.HOST_AUTH_SECRET ||
    process.env.UBUNTU_HOST_AGENT_SECRET ||
    'dev-fallback-cf-enc-key-change-in-prod';
  return crypto.createHash('sha256').update(rawSecret, 'utf8').digest();
}

export function encryptCloudflareToken(plaintext: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext.trim(), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

export function decryptCloudflareToken(ciphertext: string): string {
  const parts = String(ciphertext || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Invalid encrypted Cloudflare token format.');
  }
  const key = getEncryptionKey();
  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  const enc = Buffer.from(parts[3], 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

export function maskTokenHint(token: string): string {
  const clean = token.trim();
  if (clean.length <= 8) return '••••';
  return `${clean.slice(0, 4)}…${clean.slice(-4)}`;
}

async function cfFetch<T>(
  token: string,
  endpoint: string,
  init?: RequestInit
): Promise<{ ok: boolean; result?: T; error?: string; status: number }> {
  try {
    const res = await fetch(`${CF_API}${endpoint}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token.trim()}`,
        'Content-Type': 'application/json',
        ...(init?.headers || {}),
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => null)) as {
      success?: boolean;
      result?: T;
      errors?: Array<{ message?: string; code?: number }>;
    } | null;

    if (!res.ok || !json?.success) {
      const msg =
        json?.errors?.[0]?.message || `Cloudflare API returned HTTP ${res.status}.`;
      return { ok: false, error: msg, status: res.status };
    }
    return { ok: true, result: json.result, status: res.status };
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Cloudflare API request failed.',
      status: 502,
    };
  }
}

export interface CfZoneSummary {
  id: string;
  name: string;
  status: string;
  accountId: string;
  accountName: string;
  nameServers: string[];
}

export interface CfTunnelSummary {
  id: string;
  name: string;
  status: string;
}

export interface CfVerifyDiscoveryResult {
  ok: boolean;
  error?: string;
  accounts: Array<{ id: string; name: string }>;
  zones: CfZoneSummary[];
  tunnels: CfTunnelSummary[];
}

/**
 * Verifies a Cloudflare API token and discovers all accessible accounts, zones (domains), and tunnels.
 */
export async function verifyAndDiscoverCloudflareAccount(
  token: string
): Promise<CfVerifyDiscoveryResult> {
  const verify = await cfFetch<{ status?: string }>(token, '/user/tokens/verify');
  if (!verify.ok) {
    return {
      ok: false,
      error: verify.error || 'Cloudflare API token is invalid or expired.',
      accounts: [],
      zones: [],
      tunnels: [],
    };
  }

  const [acctRes, zoneRes] = await Promise.all([
    cfFetch<Array<{ id: string; name: string }>>(token, '/accounts?per_page=20'),
    cfFetch<
      Array<{
        id: string;
        name: string;
        status: string;
        account?: { id?: string; name?: string };
        name_servers?: string[];
      }>
    >(token, '/zones?per_page=50'),
  ]);

  const zones: CfZoneSummary[] = (zoneRes.result || []).map(z => ({
    id: z.id,
    name: z.name.toLowerCase(),
    status: z.status || 'unknown',
    accountId: z.account?.id || '',
    accountName: z.account?.name || '',
    nameServers: Array.isArray(z.name_servers) ? z.name_servers : [],
  }));

  const acctMap = new Map<string, string>();
  for (const a of acctRes.result || []) {
    if (a?.id) acctMap.set(a.id, a.name || a.id);
  }
  for (const z of zones) {
    if (z.accountId && !acctMap.has(z.accountId)) {
      acctMap.set(z.accountId, z.accountName || z.accountId);
    }
  }

  const accounts = Array.from(acctMap.entries()).map(([id, name]) => ({ id, name }));
  if (accounts.length === 0) {
    return {
      ok: false,
      error:
        'Token verified, but no Cloudflare accounts or zones were accessible. Ensure Zone:Read + DNS:Edit + Cloudflare Tunnel:Edit permissions are enabled.',
      accounts: [],
      zones: [],
      tunnels: [],
    };
  }

  // Discover existing tunnels in the first account
  const primaryAccountId = accounts[0].id;
  const tunRes = await cfFetch<Array<{ id: string; name: string; status?: string }>>(
    token,
    `/accounts/${encodeURIComponent(primaryAccountId)}/cfd_tunnel?is_deleted=false&per_page=50`
  );
  const tunnels: CfTunnelSummary[] = (tunRes.result || []).map(t => ({
    id: t.id,
    name: t.name,
    status: t.status || 'inactive',
  }));

  return { ok: true, accounts, zones, tunnels };
}

export async function listZonesForAccount(
  token: string,
  cfAccountId: string
): Promise<{ ok: boolean; zones: CfZoneSummary[]; tunnels: CfTunnelSummary[]; error?: string }> {
  const [zoneRes, tunRes] = await Promise.all([
    cfFetch<
      Array<{
        id: string;
        name: string;
        status: string;
        account?: { id?: string; name?: string };
        name_servers?: string[];
      }>
    >(token, `/zones?account.id=${encodeURIComponent(cfAccountId)}&per_page=50&page=1`),
    cfFetch<Array<{ id: string; name: string; status?: string }>>(
      token,
      `/accounts/${encodeURIComponent(cfAccountId)}/cfd_tunnel?is_deleted=false&per_page=50`
    ),
  ]);

  if (!zoneRes.ok) {
    return { ok: false, zones: [], tunnels: [], error: zoneRes.error };
  }

  const allRawZones = [...(zoneRes.result || [])];
  // Fetch up to 2 extra pages (150 domains total) if the first page was full
  if (allRawZones.length === 50) {
    for (let page = 2; page <= 3; page++) {
      const nextPage = await cfFetch<
        Array<{
          id: string;
          name: string;
          status: string;
          account?: { id?: string; name?: string };
          name_servers?: string[];
        }>
      >(token, `/zones?account.id=${encodeURIComponent(cfAccountId)}&per_page=50&page=${page}`);
      if (!nextPage.ok || !nextPage.result || nextPage.result.length === 0) break;
      allRawZones.push(...nextPage.result);
      if (nextPage.result.length < 50) break;
    }
  }

  return {
    ok: true,
    zones: allRawZones.map(z => ({
      id: z.id,
      name: z.name.toLowerCase(),
      status: z.status || 'unknown',
      accountId: z.account?.id || cfAccountId,
      accountName: z.account?.name || '',
      nameServers: Array.isArray(z.name_servers) ? z.name_servers : [],
    })),
    tunnels: (tunRes.result || []).map(t => ({
      id: t.id,
      name: t.name,
      status: t.status || 'inactive',
    })),
  };
}

/**
 * Creates (or reuses) a remotely-managed Cloudflare Tunnel inside a connected Cloudflare account
 * and returns its connector token for running an isolated cloudflared container on Ubuntu.
 */
export async function ensureAccountTunnelAndToken(input: {
  token: string;
  cfAccountId: string;
  existingTunnelId?: string;
  tunnelName: string;
}): Promise<{ ok: boolean; tunnelId?: string; tunnelName?: string; connectorToken?: string; error?: string }> {
  let tunnelId = input.existingTunnelId?.trim() || '';
  let tunnelName = input.tunnelName;

  if (!tunnelId) {
    const createRes = await cfFetch<{ id: string; name: string; token?: string }>(
      input.token,
      `/accounts/${encodeURIComponent(input.cfAccountId)}/cfd_tunnel`,
      {
        method: 'POST',
        body: JSON.stringify({
          name: tunnelName.slice(0, 60),
          config_src: 'cloudflare',
        }),
      }
    );
    if (!createRes.ok || !createRes.result?.id) {
      return {
        ok: false,
        error: createRes.error || 'Could not create Cloudflare Tunnel. Check Cloudflare Tunnel:Edit permission.',
      };
    }
    tunnelId = createRes.result.id;
    tunnelName = createRes.result.name || tunnelName;
    if (createRes.result.token) {
      return { ok: true, tunnelId, tunnelName, connectorToken: createRes.result.token };
    }
  }

  const tokRes = await cfFetch<string>(
    input.token,
    `/accounts/${encodeURIComponent(input.cfAccountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}/token`
  );
  if (!tokRes.ok || !tokRes.result) {
    return {
      ok: false,
      error: tokRes.error || 'Could not retrieve Cloudflare Tunnel connector token.',
    };
  }
  return { ok: true, tunnelId, tunnelName, connectorToken: tokRes.result };
}

export interface TunnelIngressRule {
  hostname?: string;
  path?: string;
  service: string;
  originRequest?: Record<string, unknown>;
}

/**
 * Pure helper: safely merges a new wildcard/apex route into an existing Tunnel ingress list.
 * - ALWAYS keeps exact/specific hostnames (like s.0uth.com, agent.0uth.com, Kopi) ABOVE wildcard rules.
 * - ALWAYS preserves the final catch-all rule (`{ service: 'http_status:404' }`) at the bottom.
 */
export function mergeTunnelIngressRules(
  existingIngress: TunnelIngressRule[],
  targetHostname: string,
  targetService = 'http://127.0.0.1:4191'
): TunnelIngressRule[] {
  const cleanTarget = targetHostname.trim().toLowerCase();
  const specific: TunnelIngressRule[] = [];
  const wildcards: TunnelIngressRule[] = [];
  let catchAll: TunnelIngressRule = { service: 'http_status:404' };

  for (const rule of existingIngress) {
    if (!rule?.hostname) {
      catchAll = rule;
      continue;
    }
    const h = rule.hostname.trim().toLowerCase();
    if (h === cleanTarget) continue; // replace with updated rule below
    if (h.startsWith('*.')) wildcards.push(rule);
    else specific.push(rule);
  }

  const newRule: TunnelIngressRule = { hostname: cleanTarget, service: targetService };
  if (cleanTarget.startsWith('*.')) {
    wildcards.push(newRule);
  } else {
    specific.push(newRule);
  }

  return [...specific, ...wildcards, catchAll];
}

/**
 * Automatically creates/updates BOTH:
 * 1. Tunnel ingress rule (`*.domain` or `domain` -> `http://127.0.0.1:4191`), preserving all existing routes above wildcards.
 * 2. Proxied Cloudflare DNS CNAME (`*` or `@` -> `<tunnelId>.cfargotunnel.com`).
 */
export async function autoRouteDomainInCloudflare(input: {
  token: string;
  cfAccountId: string;
  tunnelId: string;
  zoneId: string;
  domain: string;
  mode: HostPoolDomainMode;
  targetService?: string;
}): Promise<{ ok: boolean; routedHostname?: string; error?: string }> {
  const domain = input.domain.trim().toLowerCase();
  const isWildcard = input.mode === 'shared_subdomains';
  const routedHostname = isWildcard ? `*.${domain}` : domain;
  const service = input.targetService || 'http://127.0.0.1:4191';

  // 1. Read existing tunnel configuration so we NEVER wipe s.0uth.com / agent / Kopi!
  const cfgPath = `/accounts/${encodeURIComponent(input.cfAccountId)}/cfd_tunnel/${encodeURIComponent(
    input.tunnelId
  )}/configurations`;
  const existingCfg = await cfFetch<{ config?: { ingress?: TunnelIngressRule[]; [k: string]: unknown } }>(
    input.token,
    cfgPath
  );
  if (!existingCfg.ok) {
    return {
      ok: false,
      error: `Could not read existing tunnel routes (${existingCfg.error || `HTTP ${existingCfg.status}`}). Aborted to protect existing hostnames.`,
    };
  }
  const currentConfig = existingCfg.result?.config || {};
  const currentIngress = Array.isArray(currentConfig.ingress) ? currentConfig.ingress : [];
  const nextIngress = mergeTunnelIngressRules(currentIngress, routedHostname, service);

  const putRes = await cfFetch(input.token, cfgPath, {
    method: 'PUT',
    body: JSON.stringify({
      config: {
        ...currentConfig,
        ingress: nextIngress,
      },
    }),
  });
  if (!putRes.ok) {
    return {
      ok: false,
      error: `Tunnel ingress update failed: ${putRes.error || 'Unknown error'}`,
    };
  }

  // 2. Upsert proxied DNS CNAME pointing to `<tunnelId>.cfargotunnel.com`
  const dnsRecordName = routedHostname;
  const targetCname = `${input.tunnelId}.cfargotunnel.com`;
  const listDns = await cfFetch<Array<{ id: string; type: string; name: string; content: string }>>(
    input.token,
    `/zones/${encodeURIComponent(input.zoneId)}/dns_records?name=${encodeURIComponent(dnsRecordName)}`
  );

  const existingRecords = listDns.result || [];
  const matchingCname = existingRecords.find(r => r.type === 'CNAME');
  const conflictingA = existingRecords.filter(r => r.type === 'A' || r.type === 'AAAA');

  // Remove conflicting A/AAAA on exact target hostname before setting CNAME
  for (const rec of conflictingA) {
    await cfFetch(
      input.token,
      `/zones/${encodeURIComponent(input.zoneId)}/dns_records/${encodeURIComponent(rec.id)}`,
      { method: 'DELETE' }
    );
  }

  const dnsPayload = {
    type: 'CNAME',
    name: dnsRecordName,
    content: targetCname,
    proxied: true,
    ttl: 1,
    comment: 'Auto-managed by iabraham Hosting Domain Pool',
  };

  const dnsSave = matchingCname
    ? await cfFetch(
        input.token,
        `/zones/${encodeURIComponent(input.zoneId)}/dns_records/${encodeURIComponent(matchingCname.id)}`,
        { method: 'PATCH', body: JSON.stringify(dnsPayload) }
      )
    : await cfFetch(
        input.token,
        `/zones/${encodeURIComponent(input.zoneId)}/dns_records`,
        { method: 'POST', body: JSON.stringify(dnsPayload) }
      );

  if (!dnsSave.ok) {
    return {
      ok: false,
      error: `DNS CNAME update failed for ${dnsRecordName}: ${dnsSave.error || 'Unknown error'}`,
    };
  }

  return { ok: true, routedHostname };
}

/**
 * Extracts the registrable apex domain for NS onboarding (supports common 2-label TLDs like .co.uk, .com.ng).
 */
export function extractApexDomain(hostname: string): string {
  const clean = hostname.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.$/, '');
  const parts = clean.split('.').filter(Boolean);
  if (parts.length <= 2) return clean;
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  const multiPartTlds = new Set(['co.uk', 'org.uk', 'com.ng', 'org.ng', 'com.au', 'co.za', 'com.br', 'co.in']);
  if (multiPartTlds.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return parts.slice(-2).join('.');
}

/**
 * Finds an existing Cloudflare zone in an account or creates one (`type: 'full'`) to obtain real Cloudflare nameservers.
 */
export async function createOrFindZoneInAccount(input: {
  token: string;
  cfAccountId: string;
  domain: string;
}): Promise<{
  ok: boolean;
  zoneId?: string;
  domain: string;
  status?: string;
  nameServers: string[];
  created?: boolean;
  permissionLimited?: boolean;
  error?: string;
}> {
  const apex = extractApexDomain(input.domain);

  const existing = await cfFetch<
    Array<{ id: string; name: string; status?: string; name_servers?: string[] }>
  >(
    input.token,
    `/zones?name=${encodeURIComponent(apex)}&account.id=${encodeURIComponent(input.cfAccountId)}`
  );

  if (existing.ok && existing.result && existing.result.length > 0) {
    const z = existing.result[0];
    return {
      ok: true,
      zoneId: z.id,
      domain: z.name.toLowerCase(),
      status: z.status || 'pending',
      nameServers: Array.isArray(z.name_servers) ? z.name_servers : [],
      created: false,
    };
  }

  const createRes = await cfFetch<{
    id: string;
    name: string;
    status?: string;
    name_servers?: string[];
  }>(input.token, '/zones', {
    method: 'POST',
    body: JSON.stringify({
      name: apex,
      account: { id: input.cfAccountId },
      type: 'full',
      jump_start: false,
    }),
  });

  if (createRes.ok && createRes.result?.id) {
    return {
      ok: true,
      zoneId: createRes.result.id,
      domain: createRes.result.name.toLowerCase(),
      status: createRes.result.status || 'pending',
      nameServers: Array.isArray(createRes.result.name_servers) ? createRes.result.name_servers : [],
      created: true,
    };
  }

  // Fallback: read the Cloudflare account's assigned nameservers from an existing zone in the account
  const sampleZones = await listZonesForAccount(input.token, input.cfAccountId);
  const fallbackNs =
    sampleZones.zones.find(z => z.nameServers.length >= 2)?.nameServers || [];

  return {
    ok: false,
    domain: apex,
    nameServers: fallbackNs,
    permissionLimited: createRes.status === 403 || createRes.status === 401,
    error: createRes.error || 'Could not auto-create Cloudflare zone.',
  };
}
