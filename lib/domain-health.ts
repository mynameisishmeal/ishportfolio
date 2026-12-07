import dns from 'node:dns/promises';
import {
  appendHostAuditEvent,
  listHostPoolDomains,
  updateHostPoolDomainHealth,
} from '@/lib/store';
import type { HostPoolDomain, HostPoolDomainStatus } from '@/lib/types';

const DEFAULT_RECHECK_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes
const PROBE_TIMEOUT_MS = 4500;
const EXPIRING_SOON_DAYS = 14;

function createFreshDnsResolver(): dns.Resolver {
  const resolver = new dns.Resolver({ timeout: 3500, tries: 2 });
  resolver.setServers(['1.1.1.1', '8.8.8.8']);
  return resolver;
}

let lastGlobalCheckAt = 0;
let activeCheckPromise: Promise<DomainPoolCheckSummary> | null = null;

export interface SingleDomainCheckResult {
  id: string;
  domain: string;
  previousStatus: HostPoolDomainStatus;
  nextStatus: HostPoolDomainStatus;
  dnsResolved: boolean;
  httpStatus?: number;
  error?: string;
  flippedInactive: boolean;
  notifiedUsers: number;
}

export interface DomainPoolCheckSummary {
  checkedAt: string;
  checkedCount: number;
  activeCount: number;
  inactiveCount: number;
  skippedByTtl: boolean;
  results: SingleDomainCheckResult[];
}

function isDomainNameSafe(domain: string): boolean {
  return /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(
    domain.trim()
  );
}

/**
 * Checks live DNS resolution (NS / A / AAAA / CNAME) + HTTPS reachability + expiry date.
 * - Never auto-reactivates manually `retired` domains.
 * - Automatically marks DNS-dead or expired domains as `inactive` / `expired` so public users cannot pick them.
 * - Automatically restores `inactive` domains back to `active` if DNS & expiry recover after renewal.
 */
export async function probeSinglePoolDomain(doc: HostPoolDomain): Promise<{
  nextStatus: HostPoolDomainStatus;
  dnsResolved: boolean;
  httpStatus?: number;
  error?: string;
  consecutiveFailures: number;
}> {
  if (doc.status === 'retired') {
    return {
      nextStatus: 'retired',
      dnsResolved: Boolean(doc.dnsResolved),
      httpStatus: doc.httpStatus,
      error: doc.lastHealthError || 'Manually retired by admin.',
      consecutiveFailures: doc.consecutiveFailures || 0,
    };
  }

  // 1. Check configured expiration date first
  const nowMs = Date.now();
  let expiryState: 'ok' | 'expiring_soon' | 'expired' = 'ok';
  if (doc.expiresAt) {
    const expMs = Date.parse(doc.expiresAt);
    if (Number.isFinite(expMs)) {
      if (expMs <= nowMs) {
        return {
          nextStatus: 'expired',
          dnsResolved: false,
          error: `Domain expired on ${doc.expiresAt}. Renew and update expiry date.`,
          consecutiveFailures: (doc.consecutiveFailures || 0) + 1,
        };
      }
      const daysLeft = (expMs - nowMs) / (1000 * 60 * 60 * 24);
      if (daysLeft <= EXPIRING_SOON_DAYS) {
        expiryState = 'expiring_soon';
      }
    }
  }

  const domain = doc.domain.trim().toLowerCase();
  if (!isDomainNameSafe(domain)) {
    return {
      nextStatus: 'inactive',
      dnsResolved: false,
      error: 'Invalid hostname syntax.',
      consecutiveFailures: (doc.consecutiveFailures || 0) + 1,
    };
  }

  // 2. Live DNS check: Shared Subdomains MUST have working wildcard DNS (*.domain); Exclusive Apex MUST have apex DNS
  let dnsResolved = false;
  let dnsError = '';
  const freshDns = createFreshDnsResolver();
  try {
    if (doc.mode === 'shared_subdomains') {
      const [ns, wA, wAaaa, wCname] = await Promise.allSettled([
        freshDns.resolveNs(domain),
        freshDns.resolve4(`healthcheck-probe.${domain}`),
        freshDns.resolve6(`healthcheck-probe.${domain}`),
        freshDns.resolveCname(`healthcheck-probe.${domain}`),
      ]);
      const hasNs = ns.status === 'fulfilled' && ns.value.length > 0;
      const hasWildcard =
        (wA.status === 'fulfilled' && wA.value.length > 0) ||
        (wAaaa.status === 'fulfilled' && wAaaa.value.length > 0) ||
        (wCname.status === 'fulfilled' && wCname.value.length > 0);

      dnsResolved = hasNs && hasWildcard;
      if (!dnsResolved) {
        dnsError = !hasNs
          ? 'DNS NXDOMAIN / no nameservers found (domain expired or unregistered).'
          : `Wildcard *.${domain} does not resolve (add *.${domain} -> 127.0.0.1:4191 in Cloudflare Tunnel).`;
      }
    } else {
      const [ns, a, aaaa, cname] = await Promise.allSettled([
        freshDns.resolveNs(domain),
        freshDns.resolve4(domain),
        freshDns.resolve6(domain),
        freshDns.resolveCname(domain),
      ]);
      const hasNs = ns.status === 'fulfilled' && ns.value.length > 0;
      const hasApex =
        (a.status === 'fulfilled' && a.value.length > 0) ||
        (aaaa.status === 'fulfilled' && aaaa.value.length > 0) ||
        (cname.status === 'fulfilled' && cname.value.length > 0);
      dnsResolved = hasApex;
      if (!dnsResolved) {
        dnsError = hasNs
          ? `No A/AAAA/CNAME record found on ${domain}.`
          : 'DNS NXDOMAIN / no nameservers found (domain expired or unregistered).';
      }
    }
  } catch (err: unknown) {
    dnsError = err instanceof Error ? err.message : 'DNS lookup failed.';
  }

  if (!dnsResolved) {
    return {
      nextStatus: 'inactive',
      dnsResolved: false,
      error: dnsError || 'DNS lookup failed.',
      consecutiveFailures: (doc.consecutiveFailures || 0) + 1,
    };
  }

  // 3. Live HTTPS verification: prove the domain actually routes to our Ubuntu tenant router (127.0.0.1:4191)
  let httpStatus: number | undefined;
  let httpError = '';
  const probeHost = doc.mode === 'shared_subdomains' ? `healthcheck-probe.${domain}` : domain;
  try {
    const res = await fetch(`https://${probeHost}/__ish_domain_health`, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    httpStatus = res.status;
    const routerHeader = res.headers.get('x-host-router');
    if (res.status === 522 || res.status === 523 || res.status === 525 || res.status === 526 || res.status === 530) {
      httpError = `Cloudflare edge error HTTP ${res.status} on ${probeHost} (tunnel or SSL issue).`;
    } else if (doc.mode === 'shared_subdomains' && routerHeader !== 'ish-tenant-router') {
      httpError = `*.${domain} resolved HTTP ${res.status}, but did not reach your Ubuntu tenant router (127.0.0.1:4191). Check Cloudflare Tunnel route.`;
    }
  } catch {
    httpError = `HTTPS check failed for https://${probeHost}/__ish_domain_health (not routed to Cloudflare Tunnel yet).`;
  }

  if (httpError) {
    return {
      nextStatus: 'inactive',
      dnsResolved: true,
      httpStatus,
      error: httpError,
      consecutiveFailures: (doc.consecutiveFailures || 0) + 1,
    };
  }

  return {
    nextStatus: expiryState === 'expiring_soon' ? 'expiring_soon' : 'active',
    dnsResolved: true,
    httpStatus,
    error: '',
    consecutiveFailures: 0,
  };
}

/**
 * Checks all domains in `host_domain_pool`.
 * Uses a 10-minute in-memory TTL lock unless `force: true` is passed (e.g. Admin button or Cron).
 */
export async function checkAllPoolDomains(opts?: {
  force?: boolean;
  actor?: string;
}): Promise<DomainPoolCheckSummary> {
  const force = Boolean(opts?.force);
  const now = Date.now();

  if (!force && activeCheckPromise) {
    return activeCheckPromise;
  }

  if (!force && now - lastGlobalCheckAt < DEFAULT_RECHECK_INTERVAL_MS) {
    const domains = await listHostPoolDomains(false);
    return {
      checkedAt: new Date(lastGlobalCheckAt || now).toISOString(),
      checkedCount: 0,
      activeCount: domains.filter(d => d.status === 'active').length,
      inactiveCount: domains.filter(d => d.status !== 'active').length,
      skippedByTtl: true,
      results: [],
    };
  }

  const run = (async (): Promise<DomainPoolCheckSummary> => {
    const checkedAt = new Date().toISOString();
    const domains = await listHostPoolDomains(false);
    const results: SingleDomainCheckResult[] = [];

    // Probe in small concurrent batches (up to 6 at a time)
    const batchSize = 6;
    const graceWindowMs = 3 * 60 * 1000; // 3-minute DNS/SSL propagation grace for freshly auto-routed domains
    for (let i = 0; i < domains.length; i += batchSize) {
      const slice = domains.slice(i, i + batchSize);
      const batchOut = await Promise.all(
        slice.map(async doc => {
          const probe = await probeSinglePoolDomain(doc);
          const ageMs = Date.now() - Date.parse(doc.updatedAt || doc.createdAt || '');
          const inPropagationGrace =
            !force &&
            Boolean(doc.autoRouted) &&
            doc.status === 'active' &&
            probe.nextStatus === 'inactive' &&
            Number.isFinite(ageMs) &&
            ageMs >= 0 &&
            ageMs < graceWindowMs;
          const effectiveStatus = inPropagationGrace ? 'active' : probe.nextStatus;
          const persisted = await updateHostPoolDomainHealth({
            id: doc.id,
            status: effectiveStatus,
            dnsResolved: probe.dnsResolved,
            httpStatus: probe.httpStatus,
            lastHealthError: inPropagationGrace
              ? 'Cloudflare route configured — waiting for DNS/SSL propagation.'
              : probe.error,
            consecutiveFailures: inPropagationGrace ? 0 : probe.consecutiveFailures,
            lastCheckedAt: checkedAt,
          });
          return {
            id: doc.id,
            domain: doc.domain,
            previousStatus: doc.status,
            nextStatus: effectiveStatus,
            dnsResolved: probe.dnsResolved,
            httpStatus: probe.httpStatus,
            error: inPropagationGrace ? '' : probe.error,
            flippedInactive: persisted.flippedInactive,
            notifiedUsers: persisted.notifiedUsers,
          };
        })
      );
      results.push(...batchOut);
    }

    lastGlobalCheckAt = Date.now();
    const activeCount = results.filter(r => r.nextStatus === 'active').length;
    const inactiveCount = results.length - activeCount;
    const flipped = results.filter(r => r.flippedInactive);

    if (flipped.length > 0 || force) {
      await appendHostAuditEvent({
        actor: opts?.actor || 'health-monitor',
        action: 'domain_pool.health_check',
        targetType: 'domain',
        targetId: 'host_domain_pool',
        result: flipped.length > 0 ? 'blocked' : 'success',
        summary: `Checked ${results.length} pool domain(s): ${activeCount} active, ${inactiveCount} inactive/needs renewal.${
          flipped.length > 0
            ? ` Auto-hidden from users: ${flipped.map(f => f.domain).join(', ')}.`
            : ''
        }`,
      }).catch(() => {});
    }

    return {
      checkedAt,
      checkedCount: results.length,
      activeCount,
      inactiveCount,
      skippedByTtl: false,
      results,
    };
  })();

  activeCheckPromise = run;
  try {
    return await run;
  } finally {
    if (activeCheckPromise === run) activeCheckPromise = null;
  }
}
