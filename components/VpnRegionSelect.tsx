'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';

export interface VpnRegionOption {
  id: string;
  country: string;
  label: string;
}

export interface VpnGatewaySummary {
  totalSlots: number;
  loggedInSlots: number;
  connectedSlots: number;
  freeSlots: number;
  activeRegions: string[];
}

let clientRegionCache: {
  items: VpnRegionOption[];
  live: boolean;
  gatewaySummary: VpnGatewaySummary | null;
  fetchedAt: number;
} | null = null;
let inflightPromise: Promise<{
  items: VpnRegionOption[];
  live: boolean;
  gatewaySummary: VpnGatewaySummary | null;
}> | null = null;

async function fetchRegionsShared(force = false): Promise<{
  items: VpnRegionOption[];
  live: boolean;
  gatewaySummary: VpnGatewaySummary | null;
}> {
  if (!force && clientRegionCache && Date.now() - clientRegionCache.fetchedAt < 2 * 60 * 1000) {
    return {
      items: clientRegionCache.items,
      live: clientRegionCache.live,
      gatewaySummary: clientRegionCache.gatewaySummary,
    };
  }
  if (!force && inflightPromise) return inflightPromise;

  const p = fetch(`/api/host/vpn-regions${force ? '?refresh=1' : ''}`, { cache: 'no-store' })
    .then(r => r.json())
    .then(d => {
      const items: VpnRegionOption[] = Array.isArray(d?.regions) ? d.regions : [];
      const live = Boolean(d?.live);
      const gatewaySummary: VpnGatewaySummary | null = d?.gatewaySummary ?? null;
      clientRegionCache = { items, live, gatewaySummary, fetchedAt: Date.now() };
      return { items, live, gatewaySummary };
    })
    .catch(() => ({
      items: clientRegionCache?.items || [],
      live: false,
      gatewaySummary: clientRegionCache?.gatewaySummary || null,
    }))
    .finally(() => {
      inflightPromise = null;
    });

  if (!force) inflightPromise = p;
  return p;
}

export function useVpnRegions() {
  const [regions, setRegions] = useState<VpnRegionOption[]>(clientRegionCache?.items || []);
  const [live, setLive] = useState<boolean>(clientRegionCache?.live || false);
  const [gatewaySummary, setGatewaySummary] = useState<VpnGatewaySummary | null>(
    clientRegionCache?.gatewaySummary || null
  );
  const [loading, setLoading] = useState<boolean>(!clientRegionCache);

  useEffect(() => {
    let active = true;
    void fetchRegionsShared(false).then(res => {
      if (!active) return;
      setRegions(res.items);
      setLive(res.live);
      setGatewaySummary(res.gatewaySummary);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, []);

  return { regions, live, gatewaySummary, loading };
}

/**
 * Searchable live ExpressVPN region picker grouped by country.
 * Ensures users and admins can only pick real, verified server locations.
 */
export default function VpnRegionSelect({
  value,
  onChange,
  ariaLabel = 'Select Server Location',
  placeholder = 'Search location (e.g. italy, uk, usa)...',
  className = '',
  compact = false,
  disabled = false,
  excludeSmart = false,
}: {
  value: string;
  onChange: (regionId: string) => void;
  ariaLabel?: string;
  placeholder?: string;
  className?: string;
  compact?: boolean;
  disabled?: boolean;
  excludeSmart?: boolean;
}) {
  const { regions, live, gatewaySummary, loading } = useVpnRegions();
  const [query, setQuery] = useState('');

  const activeRegionSet = useMemo(
    () => new Set((gatewaySummary?.activeRegions || []).map(r => r.trim().toLowerCase())),
    [gatewaySummary]
  );

  const available = useMemo(
    () => (excludeSmart ? regions.filter(r => r.id !== 'smart') : regions),
    [regions, excludeSmart]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return available;
    return available.filter(
      r =>
        r.label.toLowerCase().includes(q) ||
        r.id.toLowerCase().includes(q) ||
        r.country.toLowerCase().includes(q)
    );
  }, [available, query]);

  const activeFiltered = useMemo(
    () => filtered.filter(r => activeRegionSet.has(r.id)),
    [filtered, activeRegionSet]
  );

  const grouped = useMemo(() => {
    const map = new Map<string, VpnRegionOption[]>();
    for (const r of filtered) {
      const list = map.get(r.country) || [];
      list.push(r);
      map.set(r.country, list);
    }
    return Array.from(map.entries());
  }, [filtered]);

  // If current value doesn't match exact id yet (e.g. "Italy" -> "italy-naples"), auto-resolve cleanly once loaded
  useEffect(() => {
    if (available.length === 0) return;
    const clean = (value || '').trim().toLowerCase();
    if (!clean) {
      onChange(available[0].id);
      return;
    }
    if (available.some(r => r.id === clean)) return;
    const prefix = available.find(
      r => r.id.startsWith(`${clean}-`) || r.country.toLowerCase() === clean
    );
    if (prefix) onChange(prefix.id);
  }, [available, value, onChange]);

  const cleanValue = (value || '').trim().toLowerCase();
  const currentInFiltered = filtered.some(r => r.id === cleanValue);
  const currentFull = available.find(r => r.id === cleanValue);

  return (
    <div className={`space-y-1.5 ${className}`.trim()}>
      {available.length > 10 ? (
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-zinc-500" />
          <input
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            disabled={disabled}
            placeholder={
              live ? `${placeholder} (${available.length} live)` : placeholder
            }
            className={`w-full rounded-lg border border-white/10 bg-zinc-950 pl-7 pr-2.5 text-zinc-100 placeholder-zinc-500 outline-none focus:border-amber-400/60 ${
              compact ? 'py-1 text-[11px]' : 'py-1.5 text-xs'
            }`}
          />
        </div>
      ) : null}

      <select
        value={cleanValue}
        onChange={e => onChange(e.target.value)}
        aria-label={ariaLabel}
        disabled={disabled || loading}
        className={`w-full rounded-xl border border-white/15 bg-zinc-950 px-3 text-zinc-100 outline-none focus:border-amber-400/60 ${
          compact ? 'py-1.5 text-xs' : 'py-2 text-xs'
        }`}
      >
        {loading && available.length === 0 ? (
          <option value={cleanValue}>Loading live locations...</option>
        ) : (
          <>
            {!currentInFiltered && currentFull ? (
              <option value={currentFull.id}>{currentFull.label}</option>
            ) : null}
            {grouped.length === 0 ? (
              <option value={cleanValue} disabled>
                No matching locations
              </option>
            ) : (
              <>
                {activeFiltered.length > 0 ? (
                  <optgroup label="Instant Live Regions">
                    {activeFiltered.map(r => (
                      <option key={`live-${r.id}`} value={r.id}>
                        ● {r.label} (Live Now)
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                {grouped.map(([country, items]) => (
                  <optgroup key={country} label={country}>
                    {items.map(r => (
                      <option key={r.id} value={r.id}>
                        {r.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </>
            )}
          </>
        )}
      </select>
    </div>
  );
}
