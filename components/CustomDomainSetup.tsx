'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { hostAuthHeaders } from '@/lib/host-client';
import PasswordInput from '@/components/ui/PasswordInput';
import type {
  CustomDomainSetupMethod,
  PublicUserCloudflareAccount,
  UserCustomDomainRecord,
} from '@/lib/types';
import {
  Check,
  CheckCircle2,
  Cloud,
  Copy,
  ExternalLink,
  Globe,
  KeyRound,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  X,
} from 'lucide-react';

export interface CustomDomainSelection {
  domain: string;
  method: CustomDomainSetupMethod;
  cfAccountId?: string;
  cfZoneId?: string;
  verified?: boolean;
  nameservers?: string[];
  verifyToken?: string;
}

interface CfZone {
  id: string;
  name: string;
  status: string;
}

export default function CustomDomainSetup({
  userSignedIn,
  value,
  onChange,
}: {
  userSignedIn: boolean;
  value: CustomDomainSelection;
  onChange: (next: CustomDomainSelection) => void;
}) {
  const [method, setMethod] = useState<CustomDomainSetupMethod>(
    value.method || 'cloudflare_connect'
  );
  const [accounts, setAccounts] = useState<PublicUserCloudflareAccount[]>([]);
  const [savedDomains, setSavedDomains] = useState<UserCustomDomainRecord[]>([]);
  const [selectedAcctId, setSelectedAcctId] = useState(value.cfAccountId || '');
  const [zones, setZones] = useState<CfZone[]>([]);
  const [loadingZones, setLoadingZones] = useState(false);
  const [selectedZoneId, setSelectedZoneId] = useState(value.cfZoneId || '');
  const [subdomainPrefix, setSubdomainPrefix] = useState('');

  const [popupUrl, setPopupUrl] = useState('https://dash.cloudflare.com/profile/api-tokens');
  const [cnameTarget, setCnameTarget] = useState('edge.0uth.com');
  const [platformNs, setPlatformNs] = useState<string[]>([]);
  const [verifyToken, setVerifyToken] = useState('');

  const [domainInput, setDomainInput] = useState(value.domain || '');
  const [assignedNs, setAssignedNs] = useState<string[]>(value.nameservers || []);
  const [nsZoneId, setNsZoneId] = useState(value.cfZoneId || '');
  const [verified, setVerified] = useState(Boolean(value.verified));
  const [verifying, setVerifying] = useState(false);
  const [settingUpNs, setSettingUpNs] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [cfLabel, setCfLabel] = useState('');
  const [cfToken, setCfToken] = useState('');
  const [connectingCf, setConnectingCf] = useState(false);
  const [modalErr, setModalErr] = useState('');

  const copyText = (key: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1600);
  };

  const loadZonesForAccount = useCallback(async (acctId: string) => {
    if (!acctId) return;
    setLoadingZones(true);
    try {
      const res = await fetch(
        `/api/host/custom-domain?accountId=${encodeURIComponent(acctId)}`,
        { headers: hostAuthHeaders(), cache: 'no-store' }
      );
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        const list: CfZone[] = Array.isArray(data.zones) ? data.zones : [];
        setZones(list);
      }
    } finally {
      setLoadingZones(false);
    }
  }, []);

  const loadMeta = useCallback(async () => {
    try {
      const res = await fetch('/api/host/custom-domain', {
        headers: hostAuthHeaders(),
        cache: 'no-store',
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) return;
      if (data.popupUrl) setPopupUrl(data.popupUrl);
      if (data.cnameTarget) setCnameTarget(data.cnameTarget);
      if (Array.isArray(data.nameservers) && data.nameservers.length >= 2) {
        setPlatformNs(data.nameservers);
        setAssignedNs(prev => (prev.length >= 2 ? prev : data.nameservers));
      }
      if (data.verifyToken) setVerifyToken(data.verifyToken);
      const accts: PublicUserCloudflareAccount[] = Array.isArray(data.accounts)
        ? data.accounts
        : [];
      const saved: UserCustomDomainRecord[] = Array.isArray(data.savedDomains)
        ? data.savedDomains
        : [];
      setAccounts(accts);
      setSavedDomains(saved);
      if (accts.length > 0 && !selectedAcctId) {
        setSelectedAcctId(accts[0].id);
        void loadZonesForAccount(accts[0].id);
      }
    } catch {
      // ignore transient load failure
    }
  }, [loadZonesForAccount, selectedAcctId]);

  useEffect(() => {
    void loadMeta();
  }, [userSignedIn, loadMeta]);

  const emitChange = (partial: Partial<CustomDomainSelection>) => {
    onChange({
      domain: partial.domain ?? domainInput.trim().toLowerCase(),
      method: partial.method ?? method,
      cfAccountId: partial.cfAccountId !== undefined ? partial.cfAccountId : selectedAcctId,
      cfZoneId:
        partial.cfZoneId !== undefined
          ? partial.cfZoneId
          : method === 'cloudflare_connect'
            ? selectedZoneId
            : nsZoneId,
      verified: partial.verified !== undefined ? partial.verified : verified,
      nameservers: partial.nameservers ?? assignedNs,
      verifyToken: partial.verifyToken ?? verifyToken,
    });
  };

  const handleMethodSwitch = (next: CustomDomainSetupMethod) => {
    setMethod(next);
    setFeedback(null);
    setVerified(false);
    emitChange({ method: next, verified: false });
  };

  const computeCfHostname = (zoneName: string, prefix: string) => {
    const cleanPrefix = prefix
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9.-]/g, '')
      .replace(/^\.+|\.+$/g, '');
    return cleanPrefix && cleanPrefix !== '@' ? `${cleanPrefix}.${zoneName}` : zoneName;
  };

  const handleSelectCfZone = (z: CfZone) => {
    setSelectedZoneId(z.id);
    const full = computeCfHostname(z.name, subdomainPrefix);
    setDomainInput(full);
    setVerified(true);
    setFeedback({
      type: 'ok',
      text: `Saved ${full} to your account — DNS & Cloudflare Tunnel will auto-configure on deploy.`,
    });
    emitChange({
      domain: full,
      method: 'cloudflare_connect',
      cfAccountId: selectedAcctId,
      cfZoneId: z.id,
      verified: true,
    });
    void fetch('/api/host/custom-domain', {
      method: 'POST',
      headers: hostAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        action: 'save_domain',
        domain: full,
        method: 'cloudflare_connect',
        cfAccountId: selectedAcctId,
        cfZoneId: z.id,
        verified: true,
      }),
    })
      .then(r => r.json().catch(() => null))
      .then(d => {
        if (d?.success && Array.isArray(d.savedDomains)) setSavedDomains(d.savedDomains);
      })
      .catch(() => {});
  };

  const handleSelectSavedDomain = (d: UserCustomDomainRecord) => {
    setMethod(d.method);
    setDomainInput(d.domain);
    setVerified(Boolean(d.verified));
    if (d.cfAccountId) setSelectedAcctId(d.cfAccountId);
    if (d.cfZoneId) {
      if (d.method === 'cloudflare_connect') setSelectedZoneId(d.cfZoneId);
      else setNsZoneId(d.cfZoneId);
    }
    if (Array.isArray(d.nameservers) && d.nameservers.length >= 2) {
      setAssignedNs(d.nameservers);
    }
    setFeedback({
      type: 'ok',
      text: `Using saved domain ${d.domain}${d.verified ? ' (Verified)' : ' (Pending verification)'}.`,
    });
    emitChange({
      domain: d.domain,
      method: d.method,
      cfAccountId: d.cfAccountId || '',
      cfZoneId: d.cfZoneId || '',
      nameservers: d.nameservers || [],
      verifyToken: d.verifyToken || verifyToken,
      verified: Boolean(d.verified),
    });
  };

  const handleDeleteSavedDomain = async (domainId: string) => {
    const res = await fetch(
      `/api/host/custom-domain?domainId=${encodeURIComponent(domainId)}`,
      { method: 'DELETE', headers: hostAuthHeaders() }
    );
    const data = await res.json().catch(() => null);
    if (res.ok && data?.success) {
      setSavedDomains(Array.isArray(data.savedDomains) ? data.savedDomains : []);
    }
  };

  const handleSubdomainPrefixChange = (raw: string) => {
    setSubdomainPrefix(raw);
    const activeZone = zones.find(z => z.id === selectedZoneId);
    if (!activeZone) return;
    const full = computeCfHostname(activeZone.name, raw);
    setDomainInput(full);
    emitChange({
      domain: full,
      method: 'cloudflare_connect',
      cfAccountId: selectedAcctId,
      cfZoneId: activeZone.id,
      verified: true,
    });
  };

  const handleOpenCloudflarePopup = () => {
    const w = 920;
    const h = 760;
    const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - w) / 2));
    const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - h) / 2));
    window.open(
      popupUrl,
      'user_cloudflare_token_auth',
      `width=${w},height=${h},left=${left},top=${top},noopener`
    );
  };

  const handleConnectCloudflare = async (e: React.FormEvent) => {
    e.preventDefault();
    setConnectingCf(true);
    setModalErr('');
    try {
      const res = await fetch('/api/host/custom-domain', {
        method: 'POST',
        headers: hostAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          action: 'connect_cloudflare',
          label: cfLabel.trim(),
          apiToken: cfToken.trim(),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setModalErr(data?.error || 'Could not verify Cloudflare API token.');
      } else {
        const accts: PublicUserCloudflareAccount[] = data.accounts || [];
        const newZones: CfZone[] = data.zones || [];
        setAccounts(accts);
        if (data.account?.id) setSelectedAcctId(data.account.id);
        setZones(newZones);
        setCfLabel('');
        setCfToken('');
        setModalOpen(false);
        setFeedback({
          type: 'ok',
          text: `Connected Cloudflare (${newZones.length} domain${newZones.length === 1 ? '' : 's'} found). Pick a domain below.`,
        });
      }
    } catch {
      setModalErr('Network error verifying Cloudflare token.');
    } finally {
      setConnectingCf(false);
    }
  };

  const handleDisconnectCf = async (acctId: string) => {
    const res = await fetch(`/api/host/custom-domain?id=${encodeURIComponent(acctId)}`, {
      method: 'DELETE',
      headers: hostAuthHeaders(),
    });
    if (res.ok) {
      const remaining = accounts.filter(a => a.id !== acctId);
      setAccounts(remaining);
      if (selectedAcctId === acctId) {
        setSelectedAcctId(remaining[0]?.id || '');
        setZones([]);
        setSelectedZoneId('');
        if (remaining[0]?.id) void loadZonesForAccount(remaining[0].id);
      }
    }
  };

  const handleVerifyDns = async () => {
    const clean = domainInput.trim().toLowerCase();
    if (!clean) {
      setFeedback({ type: 'err', text: 'Enter your domain first.' });
      return;
    }
    setVerifying(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/host/custom-domain', {
        method: 'POST',
        headers: hostAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ action: 'verify_dns', domain: clean }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setFeedback({ type: 'err', text: data?.error || 'DNS check failed.' });
      } else {
        setVerified(Boolean(data.verified));
        if (Array.isArray(data.savedDomains)) setSavedDomains(data.savedDomains);
        setFeedback({ type: data.verified ? 'ok' : 'err', text: data.message });
        emitChange({ domain: clean, method: 'dns_records', verified: Boolean(data.verified) });
      }
    } finally {
      setVerifying(false);
    }
  };

  const handleSetupNameservers = async () => {
    const clean = domainInput.trim().toLowerCase();
    if (!clean) {
      setFeedback({ type: 'err', text: 'Enter your domain first (e.g. yourdomain.com).' });
      return;
    }
    setSettingUpNs(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/host/custom-domain', {
        method: 'POST',
        headers: hostAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ action: 'setup_nameservers', domain: clean }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setFeedback({ type: 'err', text: data?.error || 'Could not assign nameservers.' });
      } else {
        const ns: string[] = Array.isArray(data.nameservers) ? data.nameservers : [];
        setAssignedNs(ns);
        setNsZoneId(data.zoneId || '');
        if (Array.isArray(data.savedDomains)) setSavedDomains(data.savedDomains);
        setFeedback({
          type: 'ok',
          text: `Point ${data.apexDomain} nameservers at your registrar to the 2 servers below, then click Verify NS.`,
        });
        emitChange({
          domain: clean,
          method: 'nameservers',
          cfZoneId: data.zoneId || '',
          nameservers: ns,
          verified: false,
        });
      }
    } finally {
      setSettingUpNs(false);
    }
  };

  const handleVerifyNameservers = async () => {
    const clean = domainInput.trim().toLowerCase();
    if (!clean) return;
    setVerifying(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/host/custom-domain', {
        method: 'POST',
        headers: hostAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          action: 'verify_nameservers',
          domain: clean,
          expectedNameservers: assignedNs.length >= 2 ? assignedNs : platformNs,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setFeedback({ type: 'err', text: data?.error || 'Nameserver check failed.' });
      } else {
        setVerified(Boolean(data.verified));
        if (Array.isArray(data.savedDomains)) setSavedDomains(data.savedDomains);
        setFeedback({ type: data.verified ? 'ok' : 'err', text: data.message });
        emitChange({
          domain: clean,
          method: 'nameservers',
          cfZoneId: nsZoneId,
          nameservers: assignedNs.length >= 2 ? assignedNs : platformNs,
          verified: Boolean(data.verified),
        });
      }
    } finally {
      setVerifying(false);
    }
  };

  const cleanHost = domainInput.trim().toLowerCase();
  const hostParts = cleanHost.split('.').filter(Boolean);
  const recordHostLabel = hostParts.length > 2 ? hostParts.slice(0, -2).join('.') : '@';
  const txtHostLabel = hostParts.length > 2 ? `_ish-verify.${recordHostLabel}` : '_ish-verify';
  const activeNsList = assignedNs.length >= 2 ? assignedNs : platformNs;

  return (
    <div className="mt-2.5 space-y-3 rounded-xl border border-white/10 bg-zinc-950/70 p-3.5">
      {/* Saved Custom Domains Attached to User Account */}
      {savedDomains.length > 0 ? (
        <div className="space-y-1.5 rounded-lg border border-emerald-500/20 bg-emerald-500/[0.05] p-2.5">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
            Your Saved Domains ({savedDomains.length})
          </div>
          <div className="flex flex-wrap gap-1.5">
            {savedDomains.map(d => {
              const selected = cleanHost === d.domain.toLowerCase();
              const methodTag =
                d.method === 'cloudflare_connect'
                  ? 'CF'
                  : d.method === 'nameservers'
                    ? 'NS'
                    : 'DNS';
              return (
                <div
                  key={d.id}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] transition ${
                    selected
                      ? 'border-amber-400/60 bg-amber-400/15 text-amber-200'
                      : 'border-white/10 bg-zinc-900 text-zinc-200 hover:border-emerald-400/40'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectSavedDomain(d)}
                    className="inline-flex items-center gap-1 font-mono-code font-medium cursor-pointer"
                  >
                    {d.verified ? (
                      <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                    ) : null}
                    <span>{d.domain}</span>
                    <span className="rounded bg-white/[0.08] px-1 py-0.5 text-[9px] text-zinc-400">
                      {methodTag}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteSavedDomain(d.id)}
                    title="Remove saved domain"
                    className="text-zinc-500 hover:text-rose-400 cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* 3 Setup Methods */}
      <div className="grid grid-cols-3 gap-1 rounded-lg border border-white/10 bg-zinc-900/70 p-1">
        {(
          [
            ['cloudflare_connect', 'Cloudflare', Cloud],
            ['dns_records', 'Point DNS', Globe],
            ['nameservers', 'Nameservers', Server],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => handleMethodSwitch(id)}
            className={`inline-flex items-center justify-center gap-1 rounded-md px-2 py-1.5 text-[11px] font-semibold transition cursor-pointer ${
              method === id
                ? 'bg-amber-400 text-zinc-950'
                : 'text-zinc-300 hover:text-white'
            }`}
          >
            <Icon className="h-3 w-3" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* Method 1: Connect User's Cloudflare Account */}
      {method === 'cloudflare_connect' && (
        <div className="space-y-2.5">
          {!userSignedIn ? (
            <p className="text-[11px] text-zinc-400">
              Sign in above to connect your Cloudflare account and pick a domain automatically.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] text-zinc-400">
                  Connect Cloudflare to pick a domain — DNS &amp; HTTPS tunnel auto-configure on deploy.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setModalErr('');
                    setModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-sky-500 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-sky-400 cursor-pointer"
                >
                  <Plus className="h-3 w-3" />
                  <span>{accounts.length > 0 ? 'Add Account' : 'Connect Cloudflare'}</span>
                </button>
              </div>

              {accounts.length > 0 ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {accounts.map(a => (
                      <div
                        key={a.id}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] ${
                          selectedAcctId === a.id
                            ? 'border-amber-400/50 bg-amber-400/10 text-amber-200'
                            : 'border-white/10 bg-zinc-900 text-zinc-300'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedAcctId(a.id);
                            void loadZonesForAccount(a.id);
                          }}
                          className="font-medium cursor-pointer"
                        >
                          {a.label} ({a.tokenHint})
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDisconnectCf(a.id)}
                          title="Disconnect"
                          className="text-zinc-500 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>

                  {loadingZones ? (
                    <p className="text-[11px] text-zinc-400">Loading your Cloudflare domains...</p>
                  ) : zones.length === 0 ? (
                    <p className="text-[11px] text-zinc-500">
                      No active domains found on this Cloudflare account.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      <div className="flex flex-wrap gap-1.5">
                        {zones.map(z => {
                          const active = selectedZoneId === z.id;
                          return (
                            <button
                              key={z.id}
                              type="button"
                              onClick={() => handleSelectCfZone(z)}
                              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 font-mono-code text-[11px] font-medium transition cursor-pointer ${
                                active
                                  ? 'border-emerald-400/60 bg-emerald-500/15 text-emerald-300'
                                  : 'border-white/10 bg-zinc-900 text-zinc-200 hover:border-amber-400/40'
                              }`}
                            >
                              {active ? <CheckCircle2 className="h-3 w-3" /> : null}
                              <span>{z.name}</span>
                            </button>
                          );
                        })}
                      </div>

                      {selectedZoneId ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            value={subdomainPrefix}
                            onChange={e => handleSubdomainPrefixChange(e.target.value)}
                            placeholder="Optional subdomain (e.g. app) or leave blank for root"
                            className="flex-1 min-w-[200px] rounded-lg border border-white/10 bg-zinc-900 px-2.5 py-1.5 text-[11px] text-zinc-100 placeholder-zinc-500 outline-none focus:border-amber-400/60"
                          />
                          <span className="font-mono-code text-[11px] text-emerald-300">
                            https://{domainInput}
                          </span>
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
              ) : null}
            </>
          )}
        </div>
      )}

      {/* Method 2: Point DNS Records to Our Server */}
      {method === 'dns_records' && (
        <div className="space-y-2.5">
          <div className="flex gap-2">
            <input
              type="text"
              value={domainInput}
              onChange={e => {
                const next = e.target.value;
                setDomainInput(next);
                setVerified(false);
                emitChange({ domain: next.trim().toLowerCase(), method: 'dns_records', verified: false });
              }}
              placeholder="e.g. app.yourdomain.com or yourdomain.com"
              className="flex-1 rounded-lg border border-white/10 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-amber-400/60"
            />
            <button
              type="button"
              disabled={verifying || !userSignedIn || !cleanHost}
              onClick={() => void handleVerifyDns()}
              className="inline-flex items-center gap-1 rounded-lg bg-amber-400 px-3 py-1.5 text-[11px] font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`h-3 w-3 ${verifying ? 'animate-spin' : ''}`} />
              <span>{verifying ? 'Checking...' : 'Verify DNS'}</span>
            </button>
          </div>

          <div className="space-y-1.5 rounded-lg border border-white/[0.08] bg-zinc-900/70 p-2.5 text-[11px]">
            <p className="text-zinc-400">
              Add these records at your DNS provider (set Proxy to <strong>DNS Only</strong>):
            </p>
            <div className="grid grid-cols-[52px_1fr_1fr_auto] items-center gap-2 rounded-md bg-zinc-950/70 px-2 py-1.5 font-mono-code">
              <span className="font-semibold text-sky-300">CNAME</span>
              <span className="truncate text-zinc-200">{recordHostLabel}</span>
              <span className="truncate text-amber-300">{cnameTarget}</span>
              <button
                type="button"
                onClick={() => copyText('cname', cnameTarget)}
                className="text-zinc-400 hover:text-white cursor-pointer"
                title="Copy target"
              >
                {copiedKey === 'cname' ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              </button>
            </div>
            {verifyToken ? (
              <div className="grid grid-cols-[52px_1fr_1fr_auto] items-center gap-2 rounded-md bg-zinc-950/70 px-2 py-1.5 font-mono-code">
                <span className="font-semibold text-emerald-300">TXT</span>
                <span className="truncate text-zinc-200">{txtHostLabel}</span>
                <span className="truncate text-zinc-300">{verifyToken}</span>
                <button
                  type="button"
                  onClick={() => copyText('txt', verifyToken)}
                  className="text-zinc-400 hover:text-white cursor-pointer"
                  title="Copy TXT value"
                >
                  {copiedKey === 'txt' ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                </button>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* Method 3: Use Our Nameservers */}
      {method === 'nameservers' && (
        <div className="space-y-2.5">
          <div className="flex gap-2">
            <input
              type="text"
              value={domainInput}
              onChange={e => {
                const next = e.target.value;
                setDomainInput(next);
                setVerified(false);
                emitChange({ domain: next.trim().toLowerCase(), method: 'nameservers', verified: false });
              }}
              placeholder="e.g. yourdomain.com"
              className="flex-1 rounded-lg border border-white/10 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-amber-400/60"
            />
            <button
              type="button"
              disabled={settingUpNs || !userSignedIn || !cleanHost}
              onClick={() => void handleSetupNameservers()}
              className="rounded-lg border border-white/15 bg-zinc-900 px-2.5 py-1.5 text-[11px] font-semibold text-zinc-100 hover:border-amber-400/50 disabled:opacity-50 cursor-pointer"
            >
              {settingUpNs ? 'Preparing...' : 'Assign NS'}
            </button>
            <button
              type="button"
              disabled={verifying || !userSignedIn || !cleanHost || activeNsList.length < 2}
              onClick={() => void handleVerifyNameservers()}
              className="inline-flex items-center gap-1 rounded-lg bg-amber-400 px-2.5 py-1.5 text-[11px] font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`h-3 w-3 ${verifying ? 'animate-spin' : ''}`} />
              <span>Verify NS</span>
            </button>
          </div>

          {activeNsList.length >= 2 ? (
            <div className="space-y-1.5 rounded-lg border border-white/[0.08] bg-zinc-900/70 p-2.5 text-[11px]">
              <p className="text-zinc-400">
                Set these two nameservers at your domain registrar (Namecheap, GoDaddy, Porkbun, etc.):
              </p>
              {activeNsList.slice(0, 2).map((ns, idx) => (
                <div
                  key={ns}
                  className="flex items-center justify-between gap-2 rounded-md bg-zinc-950/70 px-2.5 py-1.5 font-mono-code"
                >
                  <span>
                    <strong className="text-zinc-400">NS{idx + 1}:</strong>{' '}
                    <span className="text-amber-300">{ns}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => copyText(`ns${idx}`, ns)}
                    className="inline-flex items-center gap-1 text-zinc-400 hover:text-white cursor-pointer"
                  >
                    {copiedKey === `ns${idx}` ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-zinc-500">
              Enter your domain and click <strong>Assign NS</strong> to receive our nameservers.
            </p>
          )}
        </div>
      )}

      {feedback ? (
        <p
          className={`flex items-center gap-1.5 text-[11px] ${
            feedback.type === 'ok' ? 'text-emerald-400' : 'text-amber-300'
          }`}
        >
          {verified ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> : null}
          <span>{feedback.text}</span>
        </p>
      ) : null}

      {/* Connect User's Cloudflare Account Popup Modal */}
      {modalOpen ? (
        <div
          data-modal-open="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-white/15 bg-zinc-950 p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Cloud className="h-4 w-4 text-sky-400" />
                <h4 className="font-display text-sm font-bold text-zinc-100">
                  Connect Your Cloudflare Account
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

            <div className="space-y-2 rounded-xl border border-sky-400/25 bg-sky-400/10 p-3 text-xs text-zinc-200">
              <p className="font-semibold text-sky-300">Step 1 — Create Scoped Token</p>
              <p className="text-[11px] text-zinc-300">
                Opens Cloudflare with minimal permissions pre-selected (<strong>Zone:Read</strong>,{' '}
                <strong>DNS:Edit</strong>, <strong>Cloudflare Tunnel:Edit</strong>). Click{' '}
                <strong>Continue to summary → Create Token</strong> and copy it.
              </p>
              <button
                type="button"
                onClick={handleOpenCloudflarePopup}
                className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-400 cursor-pointer"
              >
                <span>Open Cloudflare Popup</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
            </div>

            <form onSubmit={handleConnectCloudflare} className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-300">
                  Label (optional)
                </label>
                <input
                  type="text"
                  value={cfLabel}
                  onChange={e => setCfLabel(e.target.value)}
                  placeholder="e.g. Personal Cloudflare"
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
                  value={cfToken}
                  onChange={e => setCfToken(e.target.value)}
                  iconSize="sm"
                  toggleLabel="Cloudflare API token"
                  leftIcon={<KeyRound className="h-3.5 w-3.5" />}
                  placeholder="Paste generated token (encrypted with AES-256-GCM)"
                  className="w-full rounded-xl border border-white/10 bg-zinc-900 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
                />
              </div>

              {modalErr ? <p className="text-xs text-rose-400">{modalErr}</p> : null}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-xl border border-white/10 px-3.5 py-2 text-xs text-zinc-300 hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={connectingCf}
                  className="rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-60 cursor-pointer"
                >
                  {connectingCf ? 'Verifying...' : 'Verify & Connect'}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
