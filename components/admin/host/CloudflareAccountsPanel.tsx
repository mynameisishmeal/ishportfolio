'use client';

import React, { useCallback, useEffect, useState } from 'react';
import PasswordInput from '@/components/ui/PasswordInput';
import type { HostPoolDomainMode, PublicCloudflareAccount } from '@/lib/types';
import {
  CheckCircle2,
  Cloud,
  ExternalLink,
  Globe,
  KeyRound,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  Trash2,
  X,
} from 'lucide-react';

interface CfZone {
  id: string;
  name: string;
  status: string;
  accountId: string;
  accountName: string;
}

interface CfTunnel {
  id: string;
  name: string;
  status: string;
}

export default function CloudflareAccountsPanel({
  existingPoolDomains,
  onPoolChanged,
}: {
  existingPoolDomains: string[];
  onPoolChanged: () => Promise<void>;
}) {
  const [accounts, setAccounts] = useState<PublicCloudflareAccount[]>([]);
  const [popupUrl, setPopupUrl] = useState('https://dash.cloudflare.com/profile/api-tokens');
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);

  const [labelInput, setLabelInput] = useState('');
  const [tokenInput, setTokenInput] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [modalErr, setModalErr] = useState('');

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loadingZonesId, setLoadingZonesId] = useState<string | null>(null);
  const [zonesByAcct, setZonesByAcct] = useState<Record<string, CfZone[]>>({});
  const [tunnelsByAcct, setTunnelsByAcct] = useState<Record<string, CfTunnel[]>>({});
  const [importMode, setImportMode] = useState<Record<string, HostPoolDomainMode>>({});
  const [importingZoneId, setImportingZoneId] = useState<string | null>(null);
  const [publishingTarget, setPublishingTarget] = useState<string | null>(null);
  const [togglingDomain, setTogglingDomain] = useState<string | null>(null);
  const [showHiddenByAcct, setShowHiddenByAcct] = useState<Record<string, boolean>>({});
  const [provisioningAcctId, setProvisioningAcctId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const existingSet = new Set(existingPoolDomains.map(d => d.toLowerCase()));

  const loadAccounts = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/host/cloudflare', { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        setAccounts(Array.isArray(data.accounts) ? data.accounts : []);
        if (data.popupUrl) setPopupUrl(data.popupUrl);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  const loadAccountZones = async (accountId: string) => {
    setExpandedId(accountId);
    setLoadingZonesId(accountId);
    setStatusMsg(null);
    try {
      const res = await fetch(
        `/api/admin/host/cloudflare?accountId=${encodeURIComponent(accountId)}`,
        { cache: 'no-store' }
      );
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setStatusMsg({ type: 'err', text: data?.error || 'Could not load domains from Cloudflare.' });
      } else {
        setZonesByAcct(prev => ({ ...prev, [accountId]: data.zones || [] }));
        setTunnelsByAcct(prev => ({ ...prev, [accountId]: data.tunnels || [] }));
      }
    } finally {
      setLoadingZonesId(null);
    }
  };

  const handleOpenCloudflarePopup = () => {
    const w = 920;
    const h = 760;
    const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - w) / 2));
    const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - h) / 2));
    window.open(
      popupUrl,
      'cloudflare_token_auth',
      `width=${w},height=${h},left=${left},top=${top},noopener`
    );
  };

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setConnecting(true);
    setModalErr('');
    try {
      const res = await fetch('/api/admin/host/cloudflare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'connect',
          label: labelInput.trim(),
          apiToken: tokenInput.trim(),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setModalErr(data?.error || 'Could not verify Cloudflare API token.');
      } else {
        setAccounts(data.accounts || []);
        if (data.account?.id) {
          setZonesByAcct(prev => ({ ...prev, [data.account.id]: data.zones || [] }));
          setTunnelsByAcct(prev => ({ ...prev, [data.account.id]: data.tunnels || [] }));
          setExpandedId(data.account.id);
        }
        setStatusMsg({
          type: 'ok',
          text: `Connected "${data.account?.label}" (${(data.zones || []).length} domain(s) found).`,
        });
        setLabelInput('');
        setTokenInput('');
        setModalOpen(false);
      }
    } catch {
      setModalErr('Network error verifying Cloudflare token.');
    } finally {
      setConnecting(false);
    }
  };

  const handleSelectTunnel = async (accountId: string, tunnelId: string) => {
    const list = tunnelsByAcct[accountId] || [];
    const found = list.find(t => t.id === tunnelId);
    const res = await fetch('/api/admin/host/cloudflare', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'select_tunnel',
        accountId,
        tunnelId,
        tunnelName: found?.name || '',
      }),
    });
    if (res.ok) {
      await loadAccounts();
      setStatusMsg({ type: 'ok', text: `Bound tunnel "${found?.name || tunnelId}" to account.` });
    }
  };

  const handleProvisionTunnel = async (accountId: string) => {
    setProvisioningAcctId(accountId);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin/host/cloudflare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'provision_tunnel', accountId }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setStatusMsg({ type: 'err', text: data?.error || 'Could not start Ubuntu tunnel connector.' });
      } else {
        setAccounts(data.accounts || []);
        setStatusMsg({
          type: 'ok',
          text: `Ubuntu connector "${data.account?.connectorContainer}" started and linked!`,
        });
      }
    } finally {
      setProvisioningAcctId(null);
    }
  };

  const handleImportAndRoute = async (accountId: string, zone: CfZone) => {
    setImportingZoneId(zone.id);
    setStatusMsg(null);
    try {
      const mode = importMode[zone.id] || 'shared_subdomains';
      const res = await fetch('/api/admin/host/cloudflare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'import_route',
          accountId,
          zoneId: zone.id,
          domain: zone.name,
          mode,
          addonFee: 0,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setStatusMsg({ type: 'err', text: data?.error || `Failed to auto-route ${zone.name}.` });
      } else {
        setStatusMsg({
          type: 'ok',
          text: `Auto-routed ${data.routedHostname} -> 127.0.0.1:4191 (status: ${data.domain?.status}). If DNS is still propagating, click "Check All Now" in ~15 seconds.`,
        });
        await onPoolChanged();
        await loadAccounts();
      }
    } finally {
      setImportingZoneId(null);
    }
  };

  const handlePublishAll = async (accountId?: string) => {
    const key = accountId || '__all__';
    setPublishingTarget(key);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin/host/cloudflare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'import_all',
          ...(accountId ? { accountId } : {}),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setStatusMsg({
          type: 'err',
          text:
            data?.errors?.[0] ||
            data?.error ||
            'Could not publish domains to the Client Domain Pool.',
        });
      } else {
        if (Array.isArray(data.accounts)) setAccounts(data.accounts);
        await onPoolChanged();
        const errSuffix =
          Array.isArray(data.errors) && data.errors.length > 0
            ? ` (${data.errors.length} warning: ${data.errors[0]})`
            : '';
        setStatusMsg({
          type: 'ok',
          text: `Published ${data.importedCount} domain(s) to the Client Domain Pool and auto-routed *.domain -> 127.0.0.1:4191. Users can now select them!${errSuffix}`,
        });
      }
    } catch {
      setStatusMsg({ type: 'err', text: 'Network error publishing Cloudflare domains.' });
    } finally {
      setPublishingTarget(null);
    }
  };

  const handleToggleExcludeDomain = async (
    accountId: string,
    domain: string,
    exclude: boolean
  ) => {
    setTogglingDomain(domain);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin/host/cloudflare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: exclude ? 'exclude_domain' : 'restore_domain',
          accountId,
          domain,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setStatusMsg({ type: 'err', text: data?.error || `Could not update ${domain}.` });
      } else {
        setAccounts(data.accounts || []);
        if (data.removedFromPool) {
          await onPoolChanged();
        }
        setStatusMsg({
          type: 'ok',
          text: exclude
            ? `Removed ${domain} from shareable list${data.removedFromPool ? ' and unshared it from the Domain Pool' : ''} (Cloudflare zone untouched).`
            : `Restored ${domain} back to detected domains.`,
        });
      }
    } finally {
      setTogglingDomain(null);
    }
  };

  const handleDisconnect = async (accountId: string, label: string) => {
    if (!confirm(`Disconnect "${label}" from Admin? Remote Cloudflare DNS & tunnels stay untouched.`)) {
      return;
    }
    const res = await fetch(`/api/admin/host/cloudflare?id=${encodeURIComponent(accountId)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      if (expandedId === accountId) setExpandedId(null);
      await loadAccounts();
    }
  };

  return (
    <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Cloud className="h-4 w-4 text-sky-400" />
            <h3 className="font-display text-sm font-bold text-zinc-100">
              Connected Cloudflare Accounts ({accounts.length})
            </h3>
          </div>
          <p className="mt-0.5 text-[11px] text-zinc-400">
            Connect multiple Cloudflare accounts to import domains &amp; auto-configure wildcard DNS + Tunnel routes (no manual dashboard clicks).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {accounts.length > 0 ? (
            <button
              type="button"
              disabled={publishingTarget !== null}
              onClick={() => void handlePublishAll()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/25 disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${publishingTarget === '__all__' ? 'animate-spin' : ''}`}
              />
              <span>
                {publishingTarget === '__all__'
                  ? 'Publishing All...'
                  : 'Publish All Domains to Pool'}
              </span>
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => {
              setModalErr('');
              setModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-300 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Connect Cloudflare Account</span>
          </button>
        </div>
      </div>

      {accounts.length > 0 && existingPoolDomains.length === 0 ? (
        <div className="rounded-xl border border-amber-400/30 bg-amber-400/10 px-3.5 py-2.5 text-xs text-amber-200">
          Your Cloudflare accounts are connected, but no domains are published to users yet. Click{' '}
          <strong>Publish All Domains to Pool</strong> above (or expand an account and click{' '}
          <strong>Import &amp; Auto-Route</strong>) to auto-configure DNS/Tunnel and make them
          selectable in the user Hosting wizard.
        </div>
      ) : null}

      {statusMsg ? (
        <p className={`text-xs ${statusMsg.type === 'ok' ? 'text-emerald-400' : 'text-red-400'}`}>
          {statusMsg.text}
        </p>
      ) : null}

      {loading ? (
        <p className="text-xs text-zinc-500">Loading connected Cloudflare accounts...</p>
      ) : accounts.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/15 bg-zinc-950/60 p-4 text-xs text-zinc-400">
          No Cloudflare accounts connected yet. Click{' '}
          <strong className="text-zinc-200">Connect Cloudflare Account</strong> to verify your
          account via popup and auto-import your domains.
        </div>
      ) : (
        <div className="space-y-3">
          {accounts.map(acct => {
            const isExpanded = expandedId === acct.id;
            const zones = zonesByAcct[acct.id] || [];
            const tunnels = tunnelsByAcct[acct.id] || [];
            const excludedSet = new Set(
              (acct.excludedDomains || []).map(d => d.toLowerCase())
            );
            const visibleZones = zones.filter(z => !excludedSet.has(z.name.toLowerCase()));
            const hiddenDomains =
              zones.length > 0
                ? zones.filter(z => excludedSet.has(z.name.toLowerCase())).map(z => z.name)
                : Array.from(excludedSet);
            const showHidden = Boolean(showHiddenByAcct[acct.id]);
            const shareableCount =
              acct.zonesCount !== undefined
                ? Math.max(0, acct.zonesCount - excludedSet.size)
                : '?';
            return (
              <div
                key={acct.id}
                className="rounded-xl border border-white/[0.08] bg-zinc-950/70 p-4 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold text-zinc-100">{acct.label}</span>
                      <span className="font-mono-code rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-300">
                        {acct.cfAccountName}
                      </span>
                      <span className="font-mono-code text-[10px] text-zinc-500">
                        Token {acct.tokenHint}
                      </span>
                      {acct.tunnelId ? (
                        <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                          <CheckCircle2 className="h-3 w-3" />
                          Tunnel: {acct.tunnelName || acct.tunnelId.slice(0, 8)}
                        </span>
                      ) : (
                        <span className="rounded bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                          No Tunnel Yet
                        </span>
                      )}
                      {acct.connectorContainer ? (
                        <span className="font-mono-code rounded bg-sky-400/15 px-1.5 py-0.5 text-[10px] text-sky-300">
                          {acct.connectorContainer}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={publishingTarget !== null}
                      onClick={() => void handlePublishAll(acct.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-60 cursor-pointer"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${publishingTarget === acct.id ? 'animate-spin' : ''}`}
                      />
                      <span>
                        {publishingTarget === acct.id
                          ? 'Publishing...'
                          : `Publish All (${shareableCount})`}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        isExpanded ? setExpandedId(null) : void loadAccountZones(acct.id)
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-zinc-900 px-2.5 py-1.5 text-[11px] font-semibold text-zinc-200 hover:border-amber-400/50 cursor-pointer"
                    >
                      <Globe className="h-3 w-3" />
                      <span>
                        {loadingZonesId === acct.id
                          ? 'Loading...'
                          : isExpanded
                            ? 'Hide Domains'
                            : `Import Domains (${shareableCount})`}
                      </span>
                    </button>

                    {!acct.isPrimaryHostTunnel && !acct.connectorContainer ? (
                      <button
                        type="button"
                        disabled={provisioningAcctId === acct.id}
                        onClick={() => void handleProvisionTunnel(acct.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/35 bg-sky-400/15 px-2.5 py-1.5 text-[11px] font-semibold text-sky-300 hover:bg-sky-400/25 disabled:opacity-60 cursor-pointer"
                      >
                        <Server className="h-3 w-3" />
                        <span>
                          {provisioningAcctId === acct.id
                            ? 'Starting Tunnel...'
                            : 'Start Ubuntu Connector'}
                        </span>
                      </button>
                    ) : null}

                    <button
                      type="button"
                      onClick={() => void handleDisconnect(acct.id, acct.label)}
                      title="Disconnect account"
                      className="rounded-lg border border-rose-500/30 p-1.5 text-rose-300 hover:bg-rose-500/15 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {isExpanded ? (
                  <div className="space-y-3 border-t border-white/[0.06] pt-3">
                    {tunnels.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <span className="text-zinc-400">Active Tunnel for this Account:</span>
                        <select
                          value={acct.tunnelId || ''}
                          onChange={e => void handleSelectTunnel(acct.id, e.target.value)}
                          className="rounded-lg border border-white/10 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-100"
                        >
                          <option value="">Auto-create new tunnel</option>
                          {tunnels.map(t => (
                            <option key={t.id} value={t.id}>
                              {t.name} ({t.status})
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : null}

                    {loadingZonesId === acct.id ? (
                      <p className="text-xs text-zinc-400">Fetching domains from Cloudflare...</p>
                    ) : zones.length === 0 ? (
                      <p className="text-xs text-zinc-500">
                        No domains found in this Cloudflare account.
                      </p>
                    ) : (
                      <div className="space-y-2.5">
                        <p className="text-[11px] text-zinc-400">
                          Click the delete button on any domain you don&apos;t want to share with
                          hosting users (only hides &amp; unshares it here — never deletes from
                          Cloudflare).
                        </p>
                        {visibleZones.length === 0 ? (
                          <p className="rounded-xl border border-dashed border-white/10 px-3 py-2.5 text-xs text-zinc-500">
                            All detected domains in this account are hidden from sharing.
                          </p>
                        ) : (
                          <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
                            {visibleZones.map(z => {
                              const alreadyInPool = existingSet.has(z.name.toLowerCase());
                              const isBusy =
                                importingZoneId === z.id || togglingDomain === z.name;
                              return (
                                <div
                                  key={z.id}
                                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-zinc-900/70 px-3 py-2 text-xs"
                                >
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-mono-code font-semibold text-zinc-100">
                                      {z.name}
                                    </span>
                                    <span
                                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                        z.status === 'active'
                                          ? 'bg-emerald-500/15 text-emerald-300'
                                          : 'bg-amber-400/15 text-amber-300'
                                      }`}
                                    >
                                      CF: {z.status}
                                    </span>
                                    {alreadyInPool ? (
                                      <span className="rounded bg-sky-400/15 px-1.5 py-0.5 text-[10px] text-sky-300">
                                        In Pool
                                      </span>
                                    ) : null}
                                  </div>

                                  <div className="flex items-center gap-2">
                                    <select
                                      value={importMode[z.id] || 'shared_subdomains'}
                                      onChange={e =>
                                        setImportMode(prev => ({
                                          ...prev,
                                          [z.id]: e.target.value as HostPoolDomainMode,
                                        }))
                                      }
                                      className="rounded-lg border border-white/10 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-200"
                                    >
                                      <option value="shared_subdomains">*.{z.name}</option>
                                      <option value="exclusive_apex">{z.name} (Apex)</option>
                                    </select>
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => void handleImportAndRoute(acct.id, z)}
                                      className="inline-flex items-center gap-1 rounded-lg bg-amber-400 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-60 cursor-pointer"
                                    >
                                      <RefreshCw
                                        className={`h-3 w-3 ${importingZoneId === z.id ? 'animate-spin' : ''}`}
                                      />
                                      <span>
                                        {importingZoneId === z.id
                                          ? 'Routing...'
                                          : alreadyInPool
                                            ? 'Re-Sync Route'
                                            : 'Import & Auto-Route'}
                                      </span>
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() =>
                                        void handleToggleExcludeDomain(acct.id, z.name, true)
                                      }
                                      title="Don't share this domain (removes from list & unshares from pool)"
                                      className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50 cursor-pointer"
                                    >
                                      <Trash2 className="h-3 w-3" />
                                      <span className="hidden sm:inline">Don&apos;t Share</span>
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {hiddenDomains.length > 0 ? (
                          <div className="rounded-xl border border-white/[0.06] bg-zinc-950/60 px-3 py-2 space-y-2">
                            <button
                              type="button"
                              onClick={() =>
                                setShowHiddenByAcct(prev => ({
                                  ...prev,
                                  [acct.id]: !prev[acct.id],
                                }))
                              }
                              className="text-[11px] font-medium text-zinc-400 hover:text-zinc-200 cursor-pointer"
                            >
                              {showHidden ? 'Hide' : 'Show'} excluded / private domains (
                              {hiddenDomains.length})
                            </button>
                            {showHidden ? (
                              <div className="flex flex-wrap gap-2 pt-1">
                                {hiddenDomains.map(dom => (
                                  <span
                                    key={dom}
                                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-400"
                                  >
                                    <span className="font-mono-code line-through">{dom}</span>
                                    <button
                                      type="button"
                                      disabled={togglingDomain === dom}
                                      onClick={() =>
                                        void handleToggleExcludeDomain(acct.id, dom, false)
                                      }
                                      className="inline-flex items-center gap-0.5 text-amber-300 hover:text-amber-200 cursor-pointer"
                                    >
                                      <RotateCcw className="h-3 w-3" />
                                      <span>Restore</span>
                                    </button>
                                  </span>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {/* Verify & Connect Cloudflare Account Popup Modal */}
      {modalOpen ? (
        <div
          data-modal-open="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-white/15 bg-zinc-950 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Cloud className="h-4 w-4 text-sky-400" />
                <h4 className="font-display text-base font-bold text-zinc-100">
                  Connect Cloudflare Account
                </h4>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-2 rounded-xl border border-sky-400/25 bg-sky-400/10 p-3.5 text-xs text-zinc-200">
              <p className="font-semibold text-sky-300">Step 1 — Authorize via Cloudflare Popup</p>
              <p className="text-[11px] text-zinc-300">
                Opens Cloudflare signed into whichever account you want to connect, with minimal
                permissions pre-selected (<strong>Zone:Read</strong>, <strong>DNS:Edit</strong>,{' '}
                <strong>Cloudflare Tunnel:Edit</strong>). Click <strong>Continue to summary → Create Token</strong>,
                then copy it.
              </p>
              <button
                type="button"
                onClick={handleOpenCloudflarePopup}
                className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-400 cursor-pointer"
              >
                <span>Open Cloudflare Auth Popup</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
            </div>

            <form onSubmit={handleConnect} className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-300">
                  Account Label (optional)
                </label>
                <input
                  type="text"
                  value={labelInput}
                  onChange={e => setLabelInput(e.target.value)}
                  placeholder="e.g. Main Account or Multi-Domain Account"
                  className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-300">
                  Step 2 — Paste Cloudflare API Token *
                </label>
                <PasswordInput
                  required
                  autoComplete="new-password"
                  value={tokenInput}
                  onChange={e => setTokenInput(e.target.value)}
                  iconSize="sm"
                  toggleLabel="Cloudflare API token"
                  leftIcon={<KeyRound className="h-3.5 w-3.5" />}
                  placeholder="Paste generated token (encrypted with AES-256-GCM)"
                  className="w-full rounded-xl border border-white/10 bg-zinc-900 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
                />
              </div>

              {modalErr ? <p className="text-xs text-rose-400">{modalErr}</p> : null}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-xl border border-white/10 px-4 py-2 text-xs text-zinc-300 hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={connecting}
                  className="rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-60 cursor-pointer"
                >
                  {connecting ? 'Verifying & Scanning...' : 'Verify & Connect'}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
