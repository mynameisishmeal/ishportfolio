import { NextResponse } from 'next/server';
import { getHostAgentConfig, getHostingConfig } from '@/lib/store';
import { callHostAgent } from '@/lib/host-agent';
import { DEFAULT_HOSTING_CONFIG } from '@/lib/data';

export const dynamic = 'force-dynamic';

export interface VpnRegionOption {
  id: string;
  country: string;
  label: string;
}

let serverRegionsCache: {
  items: VpnRegionOption[];
  live: boolean;
  expiresAt: number;
} | null = null;

function fallbackFromConfig(countries?: string[]): VpnRegionOption[] {
  const list =
    Array.isArray(countries) && countries.length > 0
      ? countries
      : DEFAULT_HOSTING_CONFIG.availableVpnCountries || ['Italy', 'USA', 'UK', 'Germany', 'Netherlands', 'Canada'];
  return list.map(name => {
    const clean = name.trim();
    const id = clean.toLowerCase().replace(/\s+/g, '-');
    return { id, country: clean, label: clean };
  });
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const forceRefresh = searchParams.get('refresh') === '1';

    if (!forceRefresh && serverRegionsCache && serverRegionsCache.expiresAt > Date.now()) {
      return NextResponse.json({
        success: true,
        live: serverRegionsCache.live,
        count: serverRegionsCache.items.length,
        regions: serverRegionsCache.items,
      });
    }

    const agentCfg = await getHostAgentConfig();
    if (agentCfg.enabled && agentCfg.baseUrl) {
      const res = await callHostAgent<{
        success?: boolean;
        regions?: VpnRegionOption[];
      }>(
        agentCfg,
        'GET',
        `/api/vpn/regions${forceRefresh ? '?refresh=1' : ''}`,
        undefined,
        12_000
      );

      if (res.ok && Array.isArray(res.data?.regions) && res.data.regions.length > 0) {
        const sanitized: VpnRegionOption[] = res.data.regions
          .filter(r => r && typeof r.id === 'string' && typeof r.label === 'string')
          .map(r => ({
            id: r.id.trim().toLowerCase(),
            country: (r.country || 'Other').trim(),
            label: r.label.trim(),
          }));

        if (sanitized.length > 0) {
          serverRegionsCache = {
            items: sanitized,
            live: true,
            expiresAt: Date.now() + 10 * 60 * 1000,
          };
          return NextResponse.json({
            success: true,
            live: true,
            count: sanitized.length,
            regions: sanitized,
          });
        }
      }
    }

    // Graceful fallback if Ubuntu agent is offline or older server.mjs is still running
    const cfg = await getHostingConfig().catch(() => DEFAULT_HOSTING_CONFIG);
    const fallback = fallbackFromConfig(cfg.availableVpnCountries);
    serverRegionsCache = {
      items: fallback,
      live: false,
      expiresAt: Date.now() + 60 * 1000,
    };

    return NextResponse.json({
      success: true,
      live: false,
      count: fallback.length,
      regions: fallback,
    });
  } catch {
    const fallback = fallbackFromConfig();
    return NextResponse.json({
      success: true,
      live: false,
      count: fallback.length,
      regions: fallback,
    });
  }
}
