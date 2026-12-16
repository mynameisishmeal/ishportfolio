'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { formatPrice, toSafeHttpUrl } from '@/lib/format';
import {
  HostEgressMode,
  HostingConfig,
  HostingRequest,
  HostingStatus,
  HostRuntimeType,
  HostStackType,
} from '@/lib/types';
import {
  ControlPlanePayload,
  HostAuditTab,
  HostDomainsTab,
  HostOverviewTab,
  HostProjectsTab,
  HostVpnTab,
} from './host/ControlPlaneTabs';
import RemoteConsoleTab from './host/RemoteConsoleTab';
import {
  Activity,
  ArrowUpRight,
  CheckCircle2,
  ClipboardList,
  Download,
  ExternalLink,
  FileArchive,
  Globe,
  Layers,
  RefreshCw,
  Save,
  Search,
  Send,
  Server,
  Shield,
  Terminal,
  Trash2,
} from 'lucide-react';

type HostControlTab =
  | 'overview'
  | 'orders'
  | 'projects'
  | 'vpn'
  | 'domains'
  | 'console'
  | 'audit';

const VALID_HOST_TABS: ReadonlySet<HostControlTab> = new Set([
  'overview',
  'orders',
  'projects',
  'vpn',
  'domains',
  'console',
  'audit',
]);
const HOST_SUBTAB_STORAGE_KEY = 'ish_admin_host_subtab';

function normalizeHostSubTab(raw?: string | null): HostControlTab | null {
  if (!raw) return null;
  const clean = raw.trim().toLowerCase() as HostControlTab;
  return VALID_HOST_TABS.has(clean) ? clean : null;
}

const STATUS_OPTIONS: { value: HostingStatus; label: string }[] = [
  { value: 'awaiting_payment', label: 'Awaiting Payment' },
  { value: 'awaiting_upload', label: 'Paid (Awaiting ZIP)' },
  { value: 'submitted', label: 'ZIP Uploaded (Needs Attention)' },
  { value: 'in_review', label: 'Deploying / In Review' },
  { value: 'live', label: 'Live (Link Shared)' },
  { value: 'rejected', label: 'Needs Attention / Rejected' },
];

export default function HostRequestsManager({
  initialSubTab,
}: {
  initialSubTab?: string;
} = {}) {
  const [subTab, setSubTabState] = useState<HostControlTab>(
    () => normalizeHostSubTab(initialSubTab) || 'overview'
  );

  const setSubTab = useCallback((next: HostControlTab) => {
    setSubTabState(next);
    if (typeof window === 'undefined') return;
    try {
      window.sessionStorage.setItem(HOST_SUBTAB_STORAGE_KEY, next);
    } catch {}
    const url = new URL(window.location.href);
    url.searchParams.set('tab', 'hosting');
    url.searchParams.set('subtab', next);
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    const fromUrl = normalizeHostSubTab(url.searchParams.get('subtab'));
    if (fromUrl) {
      setSubTabState(fromUrl);
      try {
        window.sessionStorage.setItem(HOST_SUBTAB_STORAGE_KEY, fromUrl);
      } catch {}
      return;
    }
    try {
      const saved = normalizeHostSubTab(window.sessionStorage.getItem(HOST_SUBTAB_STORAGE_KEY));
      const target = saved || normalizeHostSubTab(initialSubTab) || 'overview';
      setSubTabState(target);
      url.searchParams.set('tab', 'hosting');
      url.searchParams.set('subtab', target);
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    } catch {}
  }, [initialSubTab]);
  const [controlData, setControlData] = useState<ControlPlanePayload | null>(null);
  const [promotePrefill, setPromotePrefill] = useState<{
    name?: string;
    runtimeType?: HostRuntimeType;
    stackType?: HostStackType;
    egressMode?: HostEgressMode;
    vpnProfile?: string;
    publicHostname?: string;
    linkedRequestId?: string;
  } | null>(null);
  const [requests, setRequests] = useState<HostingRequest[]>([]);
  const [config, setConfig] = useState<HostingConfig>({
    price: 50000,
    redirectFee: 15000,
    vpnAddonFee: 20000,
    currencyCode: 'NGN',
    currencySymbol: '₦',
    badge: 'Managed Hosting',
    title: 'Managed Ubuntu & Container Hosting',
    subtitle:
      'Deploy Docker, Node.js, Next.js, or PHP projects on isolated infrastructure with optional dedicated country VPN egress and Cloudflare HTTPS routing.',
    supportedStacksNotice:
      'Supports Docker, Node.js / Next.js, PHP, and Python projects with isolated runtimes, Cloudflare HTTPS, and optional fail-closed VPN egress.',
    availableVpnCountries: ['Italy', 'USA', 'UK', 'Germany', 'Netherlands', 'Canada'],
  });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [error, setError] = useState('');

  const [priceInput, setPriceInput] = useState('50000');
  const [onshorePriceInput, setOnshorePriceInput] = useState('25000');
  const [customDomainFeeInput, setCustomDomainFeeInput] = useState('5000');
  const [exclusiveDomainFeeInput, setExclusiveDomainFeeInput] = useState('15000');
  const [platformSubdomainInput, setPlatformSubdomainInput] = useState('0uth.com');
  const [redirectFeeInput, setRedirectFeeInput] = useState('15000');
  const [vpnFeeInput, setVpnFeeInput] = useState('20000');
  const [vpnCountriesInput, setVpnCountriesInput] = useState(
    'Italy, USA, UK, Germany, Netherlands, Canada'
  );
  const [currencyCodeInput, setCurrencyCodeInput] = useState('NGN');
  const [currencySymbolInput, setCurrencySymbolInput] = useState('₦');
  const [badgeInput, setBadgeInput] = useState('Managed Hosting');
  const [titleInput, setTitleInput] = useState('Managed Ubuntu & Container Hosting');
  const [subtitleInput, setSubtitleInput] = useState(
    'Deploy Docker, Node.js, Next.js, or PHP projects on isolated infrastructure with optional dedicated country VPN egress and Cloudflare HTTPS routing.'
  );
  const [supportedNoticeInput, setSupportedNoticeInput] = useState(
    'Supports Docker, Node.js / Next.js, PHP, and Python projects with isolated runtimes, Cloudflare HTTPS, and optional fail-closed VPN egress.'
  );
  const [savingConfig, setSavingConfig] = useState(false);
  const [configMsg, setConfigMsg] = useState('');

  const [drafts, setDrafts] = useState<
    Record<string, { liveUrl: string; adminNotes: string; hostingStatus: HostingStatus }>
  >({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [deployingId, setDeployingId] = useState<string | null>(null);
  const [deployFeedback, setDeployFeedback] = useState<Record<string, string>>({});

  const loadData = useCallback(async (quiet = false, background = false) => {
    if (!quiet) setLoading(true);
    else setRefreshing(true);

    const reqInit: RequestInit = background
      ? { cache: 'no-store', headers: { 'x-skip-global-loader': '1' } }
      : { cache: 'no-store' };

    try {
      const [res, ctrlRes] = await Promise.all([
        fetch('/api/admin/host', reqInit),
        fetch('/api/admin/host/control', reqInit),
      ]);
      const [data, ctrlJson] = await Promise.all([
        res.json().catch(() => null),
        ctrlRes.json().catch(() => null),
      ]);
      if (ctrlRes.ok && ctrlJson?.success) {
        setControlData(ctrlJson as ControlPlanePayload);
      }
      if (!res.ok || !data?.success) {
        setError(data?.error || 'Could not load hosting requests.');
        return;
      }
      setError('');
      const list: HostingRequest[] = Array.isArray(data.requests) ? data.requests : [];
      setRequests(list);
      if (data.config) {
        setConfig(data.config);
        if (!quiet) {
          setPriceInput(String(data.config.offshorePrice ?? data.config.price ?? 50000));
          setOnshorePriceInput(String(data.config.onshorePrice ?? 25000));
          setCustomDomainFeeInput(String(data.config.customDomainFee ?? 5000));
          setExclusiveDomainFeeInput(String(data.config.exclusiveDomainFee ?? 15000));
          setPlatformSubdomainInput(data.config.platformSubdomainBase || '0uth.com');
          setRedirectFeeInput(String(data.config.redirectFee ?? 15000));
          setVpnFeeInput(String(data.config.vpnAddonFee ?? 20000));
          setVpnCountriesInput(
            Array.isArray(data.config.availableVpnCountries)
              ? data.config.availableVpnCountries.join(', ')
              : 'Italy, USA, UK, Germany, Netherlands, Canada'
          );
          setCurrencyCodeInput(data.config.currencyCode || 'NGN');
          setCurrencySymbolInput(data.config.currencySymbol || '₦');
          setBadgeInput(data.config.badge || 'Managed Hosting');
          setTitleInput(data.config.title || 'Managed Ubuntu & Container Hosting');
          setSubtitleInput(data.config.subtitle || '');
          setSupportedNoticeInput(data.config.supportedStacksNotice || '');
        }
      }
      setDrafts(prev => {
        const next = { ...prev };
        for (const r of list) {
          if (!next[r.id]) {
            next[r.id] = {
              liveUrl: r.liveUrl || '',
              adminNotes: r.adminNotes || '',
              hostingStatus: r.hostingStatus,
            };
          }
        }
        return next;
      });
    } catch {
      setError('Failed to connect to admin hosting API.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadData(false);
    const timer = window.setInterval(() => {
      void loadData(true, true);
    }, 10000);
    return () => window.clearInterval(timer);
  }, [loadData]);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    setConfigMsg('');
    try {
      const res = await fetch('/api/admin/host', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          price: Number(priceInput),
          offshorePrice: Number(priceInput),
          onshorePrice: Number(onshorePriceInput),
          customDomainFee: Number(customDomainFeeInput),
          exclusiveDomainFee: Number(exclusiveDomainFeeInput),
          platformSubdomainBase: platformSubdomainInput.trim().toLowerCase(),
          redirectFee: Number(redirectFeeInput),
          vpnAddonFee: Number(vpnFeeInput),
          availableVpnCountriesText: vpnCountriesInput,
          currencyCode: currencyCodeInput.trim().toUpperCase(),
          currencySymbol: currencySymbolInput.trim(),
          badge: badgeInput.trim(),
          title: titleInput.trim(),
          subtitle: subtitleInput.trim(),
          supportedStacksNotice: supportedNoticeInput.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setConfigMsg(data.error || 'Could not save hosting settings.');
      } else {
        setConfig(data.config);
        setConfigMsg('Hosting pricing and copy saved.');
      }
    } catch {
      setConfigMsg('Network error saving pricing.');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleAutoDeploy = async (reqId: string) => {
    setDeployingId(reqId);
    setError('');
    setDeployFeedback(prev => ({ ...prev, [reqId]: 'Deploying ZIP...' }));
    try {
      const res = await fetch('/api/host/deploy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: reqId }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success && data?.url) {
        setDeployFeedback(prev => ({ ...prev, [reqId]: `Live at ${data.url}` }));
      } else {
        setDeployFeedback(prev => ({
          ...prev,
          [reqId]: data?.message || data?.error || `Deploy returned HTTP ${res.status}`,
        }));
      }
      await loadData(true);
    } catch {
      setDeployFeedback(prev => ({ ...prev, [reqId]: 'Network error deploying ZIP.' }));
    } finally {
      setDeployingId(null);
    }
  };

  const handleUpdateRequest = async (reqId: string) => {
    const draft = drafts[reqId];
    if (!draft) return;

    setSavingId(reqId);
    setError('');
    try {
      const nextStatus: HostingStatus =
        draft.liveUrl.trim() && draft.hostingStatus === 'submitted'
          ? 'live'
          : draft.hostingStatus;

      const res = await fetch(`/api/admin/host/${encodeURIComponent(reqId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          liveUrl: draft.liveUrl.trim(),
          adminNotes: draft.adminNotes.trim(),
          hostingStatus: nextStatus,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success || !data.request) {
        setError(data?.error || 'Could not update hosting deployment.');
        return;
      }

      const updated: HostingRequest = data.request;
      setRequests(prev => prev.map(r => (r.id === reqId ? updated : r)));
      setDrafts(prev => ({
        ...prev,
        [reqId]: {
          liveUrl: updated.liveUrl || '',
          adminNotes: updated.adminNotes || '',
          hostingStatus: updated.hostingStatus,
        },
      }));
    } catch {
      setError('Failed to save hosting deployment update.');
    } finally {
      setSavingId(null);
    }
  };

  const handleConfirmBankPayment = async (reqId: string) => {
    setSavingId(reqId);
    setError('');
    try {
      const res = await fetch(`/api/admin/host/${encodeURIComponent(reqId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paymentStatus: 'paid' }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success || !data.request) {
        setError(data?.error || 'Could not confirm payment.');
        return;
      }

      const updated: HostingRequest = data.request;
      setRequests(prev => prev.map(r => (r.id === reqId ? updated : r)));
      setDrafts(prev => ({
        ...prev,
        [reqId]: {
          liveUrl: updated.liveUrl || '',
          adminNotes: updated.adminNotes || '',
          hostingStatus: updated.hostingStatus,
        },
      }));
    } catch {
      setError('Failed to confirm bank transfer payment.');
    } finally {
      setSavingId(null);
    }
  };

  const handleDelete = async (reqId: string) => {
    if (!confirm(`Delete hosting request ${reqId} and its uploaded ZIP?`)) return;
    const res = await fetch(`/api/admin/host/${encodeURIComponent(reqId)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      setRequests(prev => prev.filter(r => r.id !== reqId));
    }
  };

  if (loading) {
    return (
      <div className="py-12 text-center text-sm text-zinc-400">
        Loading managed ZIP hosting requests...
      </div>
    );
  }

  const submittedCount = requests.filter(r => r.hostingStatus === 'submitted').length;
  const subTabs: {
    id: HostControlTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: number;
  }[] = [
    { id: 'overview', label: 'Node Overview', icon: Activity },
    { id: 'orders', label: 'Client Orders & ZIPs', icon: FileArchive, badge: submittedCount },
    { id: 'projects', label: 'Projects', icon: Layers, badge: controlData?.projects.length },
    { id: 'vpn', label: 'VPN Profiles', icon: Shield },
    { id: 'domains', label: 'Domains & Tunnel', icon: Globe },
    { id: 'console', label: 'Terminal', icon: Terminal },
    { id: 'audit', label: 'Audit Log', icon: ClipboardList },
  ];

  return (
    <div className="space-y-6">
      {/* Control Plane Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold text-white">
            <Server className="h-5 w-5 text-amber-400" />
            <span>Ubuntu Multi-Project Hosting Control Plane</span>
            {controlData?.agent.connected ? (
              <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                Host Online
              </span>
            ) : (
              <span className="rounded-full bg-zinc-800/80 px-2.5 py-0.5 text-[11px] font-medium text-zinc-400">
                Registry Mode
              </span>
            )}
          </h2>
          <p className="text-xs text-zinc-400">
            Manage Ubuntu server workloads, isolated ExpressVPN egress profiles, Cloudflare Tunnel
            route previews, client ZIP deployments, and audit logs.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadData(true)}
          disabled={refreshing}
          className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800 hover:text-white cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          <span>Refresh Live State</span>
        </button>
      </div>

      {/* Control Plane Sub-Navigation */}
      <div className="flex flex-wrap gap-1.5 rounded-2xl border border-white/[0.08] bg-zinc-900/55 p-1.5">
        {subTabs.map(t => {
          const Icon = t.icon;
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition cursor-pointer ${
                active
                  ? 'bg-amber-400 text-zinc-950'
                  : 'text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{t.label}</span>
              {typeof t.badge === 'number' && t.badge > 0 ? (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                    active ? 'bg-zinc-950/15 text-zinc-950' : 'bg-amber-400/15 text-amber-300'
                  }`}
                >
                  {t.badge}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {subTab === 'overview' && controlData ? (
        <HostOverviewTab data={controlData} onRefresh={() => loadData(true)} />
      ) : null}

      {subTab === 'projects' && controlData ? (
        <HostProjectsTab
          data={controlData}
          prefill={promotePrefill}
          onClearPrefill={() => setPromotePrefill(null)}
          onRefresh={() => loadData(true)}
        />
      ) : null}

      {subTab === 'vpn' && controlData ? (
        <HostVpnTab data={controlData} onRefresh={() => loadData(true)} />
      ) : null}

      {subTab === 'domains' && controlData ? (
        <HostDomainsTab data={controlData} onRefresh={() => loadData(true)} />
      ) : null}

      {subTab === 'console' && controlData ? (
        <RemoteConsoleTab data={controlData} />
      ) : null}

      {subTab === 'audit' && controlData ? (
        <HostAuditTab events={controlData.auditEvents} />
      ) : null}

      {subTab === 'orders' ? (
        <>
          {/* Hosting Pricing & Copy Editor */}
          <form
            onSubmit={handleSaveConfig}
            className="space-y-4 rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-5"
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Offshore Fee (Ubuntu)
                </label>
                <input
                  type="number"
                  min={100}
                  value={priceInput}
                  onChange={e => setPriceInput(e.target.value)}
                  aria-label="Offshore Hosting Fee"
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Onshore Fee (Wasmer)
                </label>
                <input
                  type="number"
                  min={100}
                  value={onshorePriceInput}
                  onChange={e => setOnshorePriceInput(e.target.value)}
                  aria-label="Onshore Hosting Fee"
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Location Add-on
                </label>
                <input
                  type="number"
                  min={0}
                  value={vpnFeeInput}
                  onChange={e => setVpnFeeInput(e.target.value)}
                  aria-label="Location Add-on Fee"
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Redirect Add-on
                </label>
                <input
                  type="number"
                  min={0}
                  value={redirectFeeInput}
                  onChange={e => setRedirectFeeInput(e.target.value)}
                  aria-label="Redirect Add-on Fee"
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Own Domain Fee
                </label>
                <input
                  type="number"
                  min={0}
                  value={customDomainFeeInput}
                  onChange={e => setCustomDomainFeeInput(e.target.value)}
                  aria-label="Own Domain Fee"
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Subdomain Base
                </label>
                <input
                  type="text"
                  value={platformSubdomainInput}
                  onChange={e => setPlatformSubdomainInput(e.target.value)}
                  placeholder="0uth.com"
                  aria-label="Platform Subdomain Base"
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Currency Code
                </label>
                <input
                  type="text"
                  maxLength={5}
                  value={currencyCodeInput}
                  onChange={e => setCurrencyCodeInput(e.target.value)}
                  aria-label="Currency Code"
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs uppercase text-zinc-100 outline-none focus:border-amber-400/60"
                />
              </div>
              <div className="sm:col-span-1">
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Symbol
                </label>
                <input
                  type="text"
                  maxLength={4}
                  value={currencySymbolInput}
                  onChange={e => setCurrencySymbolInput(e.target.value)}
                  aria-label="Currency Symbol"
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-2 py-2 text-center text-xs text-zinc-100 outline-none focus:border-amber-400/60"
                />
              </div>
              <div className="sm:col-span-3">
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Section Label
                </label>
                <input
                  type="text"
                  value={badgeInput}
                  onChange={e => setBadgeInput(e.target.value)}
                  aria-label="Section Label"
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
                />
              </div>
              <div className="sm:col-span-6">
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Hosting Heading
                </label>
                <input
                  type="text"
                  value={titleInput}
                  onChange={e => setTitleInput(e.target.value)}
                  aria-label="Hosting Heading"
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
                />
              </div>
              <div className="sm:col-span-6">
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Available VPN Countries (comma separated)
                </label>
                <input
                  type="text"
                  value={vpnCountriesInput}
                  onChange={e => setVpnCountriesInput(e.target.value)}
                  aria-label="Available VPN Countries"
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
                />
              </div>
              <div className="sm:col-span-6">
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Supported Stacks Notice
                </label>
                <input
                  type="text"
                  value={supportedNoticeInput}
                  onChange={e => setSupportedNoticeInput(e.target.value)}
                  aria-label="Supported Stacks Notice"
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
                />
              </div>
              <div className="sm:col-span-6">
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Page Subtitle / Description
                </label>
                <input
                  type="text"
                  value={subtitleInput}
                  onChange={e => setSubtitleInput(e.target.value)}
                  aria-label="Page Subtitle"
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
                />
              </div>
            </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-3">
          {configMsg ? (
            <span className="text-xs text-emerald-400">{configMsg}</span>
          ) : (
            <span className="text-[11px] text-zinc-500">
              All #host pricing and text above update live for visitors.
            </span>
          )}
          <button
            type="submit"
            disabled={savingConfig}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-300 disabled:opacity-60 cursor-pointer"
          >
            <Save className="h-3.5 w-3.5" />
            <span>
              {savingConfig
                ? 'Saving...'
                : `Save Hosting Settings (${formatPrice(
                    config.price,
                    config.currencySymbol,
                    config.currencyCode
                  )})`}
            </span>
          </button>
        </div>
      </form>

      {error ? (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-300">
          {error}
        </div>
      ) : null}

      {requests.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-white/10 bg-zinc-900/40 p-10 text-center text-sm text-zinc-400">
          No hosting deployments yet. When a user signs up, pays {formatPrice(config.price, config.currencySymbol, config.currencyCode)}, and uploads a ZIP on #host, it will show up here.
        </div>
      ) : (
        <div className="space-y-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search by narration code (e.g. HBT-...), request ID, user, or project..."
              className="w-full rounded-xl border border-white/10 bg-zinc-950 py-2 pl-9 pr-3.5 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-amber-400/60"
            />
          </div>

          {requests
            .filter(reqItem => {
              const q = searchQuery.trim().toLowerCase();
              if (!q) return true;
              return (
                (reqItem.paymentReference || '').toLowerCase().includes(q) ||
                reqItem.id.toLowerCase().includes(q) ||
                reqItem.projectName.toLowerCase().includes(q) ||
                reqItem.userName.toLowerCase().includes(q) ||
                reqItem.userEmail.toLowerCase().includes(q) ||
                (reqItem.transferProof || '').toLowerCase().includes(q)
              );
            })
            .map(reqItem => {
            const draft = drafts[reqItem.id] || {
              liveUrl: reqItem.liveUrl || '',
              adminNotes: reqItem.adminNotes || '',
              hostingStatus: reqItem.hostingStatus,
            };
            const needsAction = reqItem.hostingStatus === 'submitted';

            return (
              <div
                key={reqItem.id}
                className={`rounded-2xl border p-5 space-y-4 ${
                  needsAction
                    ? 'border-amber-400/40 bg-amber-400/[0.04]'
                    : 'border-white/[0.08] bg-zinc-900/60'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono-code text-xs font-bold text-amber-300">
                        {reqItem.id}
                      </span>
                      <span className="font-display text-base font-bold text-white">
                        {reqItem.projectName}
                      </span>
                      {needsAction ? (
                        <span className="rounded-full bg-amber-400 px-2.5 py-0.5 text-[10px] font-bold text-zinc-950">
                          New ZIP Ready
                        </span>
                      ) : null}
                      {reqItem.runtimeType ? (
                        <span className="font-mono-code rounded bg-white/[0.06] px-2 py-0.5 text-[10px] text-zinc-200">
                          {reqItem.stackType || 'app'} · {reqItem.runtimeType}
                        </span>
                      ) : null}
                      {reqItem.egressMode === 'vpn' ? (
                        <span className="rounded-full border border-emerald-400/35 bg-emerald-400/15 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                          VPN Egress: {reqItem.vpnCountry || 'Requested'}
                        </span>
                      ) : null}
                      {reqItem.customDomain ? (
                        <span className="font-mono-code rounded border border-sky-400/35 bg-sky-400/15 px-2 py-0.5 text-[10px] text-sky-300">
                          {reqItem.customDomain}
                        </span>
                      ) : null}
                      {reqItem.redirectAddon ? (
                        <span className="rounded-full border border-amber-400/35 bg-amber-400/15 px-2.5 py-0.5 text-[10px] font-semibold text-amber-300">
                          Redirect (+
                          {formatPrice(
                            reqItem.redirectFee ?? 15000,
                            reqItem.currencySymbol,
                            reqItem.currencyCode
                          )}
                          )
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1 text-xs text-zinc-300">
                      <span className="font-medium">{reqItem.userName}</span> · {reqItem.userEmail} ·{' '}
                      {reqItem.paymentMethod ? (
                        <span className="mr-1.5 rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-medium text-zinc-200">
                          {reqItem.paymentMethod}
                        </span>
                      ) : null}
                      <span
                        className={
                          reqItem.paymentStatus === 'paid'
                            ? 'font-semibold text-emerald-400'
                            : 'text-amber-300'
                        }
                      >
                        {reqItem.paymentStatus === 'paid'
                          ? `Paid ${formatPrice(
                              reqItem.amount,
                              reqItem.currencySymbol,
                              reqItem.currencyCode
                            )}`
                          : `Payment Pending (${formatPrice(
                              reqItem.amount,
                              reqItem.currencySymbol,
                              reqItem.currencyCode
                            )})`}
                      </span>
                    </p>
                    {reqItem.paymentReference ? (
                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-400/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200">
                          <span>Narration Code:</span>
                          <span className="font-mono-code text-white">
                            {reqItem.paymentReference}
                          </span>
                        </span>
                        {reqItem.transferProof ? (
                          <span className="text-[11px] text-zinc-400">
                            Note: <span className="text-zinc-200">{reqItem.transferProof}</span>
                          </span>
                        ) : null}
                      </div>
                    ) : reqItem.transferProof ? (
                      <p className="mt-1.5 inline-block rounded-lg border border-amber-400/25 bg-amber-400/10 px-2.5 py-1 text-[11px] text-amber-200">
                        Transfer Note: <span className="font-semibold">{reqItem.transferProof}</span>
                      </p>
                    ) : null}
                    {reqItem.redirectAddon && reqItem.redirectTargetUrl ? (
                      <p className="mt-1 text-xs text-amber-200/90">
                        Redirect Destination: {reqItem.redirectTargetUrl}
                      </p>
                    ) : null}
                    {reqItem.notes ? (
                      <p className="mt-1.5 text-xs text-zinc-400">User notes: {reqItem.notes}</p>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {reqItem.paymentStatus !== 'paid' ? (
                      <button
                        type="button"
                        onClick={() => void handleConfirmBankPayment(reqItem.id)}
                        disabled={savingId === reqItem.id}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/40 bg-emerald-500/20 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-60 cursor-pointer"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>
                          {savingId === reqItem.id
                            ? 'Confirming...'
                            : 'Confirm Payment & Unlock Upload'}
                        </span>
                      </button>
                    ) : null}
                    {reqItem.paymentStatus === 'paid' && !reqItem.linkedProjectId ? (
                      <button
                        type="button"
                        onClick={() => {
                          setPromotePrefill({
                            name: reqItem.projectName,
                            runtimeType: reqItem.runtimeType || 'docker',
                            stackType: reqItem.stackType || 'nodejs',
                            egressMode: reqItem.egressMode || 'direct',
                            vpnProfile: (reqItem.vpnCountry || '').toLowerCase(),
                            publicHostname: reqItem.customDomain || '',
                            linkedRequestId: reqItem.id,
                          });
                          setSubTab('projects');
                        }}
                        className="inline-flex items-center gap-1 rounded-xl border border-sky-400/35 bg-sky-400/15 px-3 py-1.5 text-xs font-semibold text-sky-300 hover:bg-sky-400/25 cursor-pointer"
                      >
                        <ArrowUpRight className="h-3.5 w-3.5" />
                        <span>Promote to Project</span>
                      </button>
                    ) : null}
                    {reqItem.paymentStatus === 'paid' && reqItem.zipFileId ? (
                      <button
                        type="button"
                        disabled={deployingId === reqItem.id}
                        onClick={() => void handleAutoDeploy(reqItem.id)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-amber-300 disabled:opacity-60 cursor-pointer"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${deployingId === reqItem.id ? 'animate-spin' : ''}`}
                        />
                        <span>
                          {deployingId === reqItem.id
                            ? 'Deploying...'
                            : reqItem.hostingStatus === 'live'
                              ? 'Redeploy ZIP'
                              : 'Auto-Deploy ZIP'}
                        </span>
                      </button>
                    ) : null}
                    {reqItem.zipFileId ? (
                      <a
                        href={`/api/admin/host/${encodeURIComponent(reqItem.id)}/download`}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/35 bg-amber-400/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-400/25"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>Download ZIP</span>
                      </a>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => void handleDelete(reqItem.id)}
                      aria-label={`Delete ${reqItem.id}`}
                      className="rounded-lg border border-red-500/20 bg-red-500/10 p-1.5 text-red-400 hover:bg-red-500/20 cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {deployFeedback[reqItem.id] ? (
                  <p className="rounded-xl border border-amber-400/25 bg-amber-400/10 px-3 py-2 text-xs text-amber-200">
                    {deployFeedback[reqItem.id]}
                  </p>
                ) : null}

                {reqItem.zipFileName ? (
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-zinc-950/70 px-3.5 py-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <FileArchive className="h-4 w-4 shrink-0 text-amber-300" />
                      <span className="truncate font-mono-code text-zinc-200">
                        {reqItem.zipFileName}
                      </span>
                    </div>
                    {reqItem.zipSizeBytes ? (
                      <span className="shrink-0 font-mono-code text-zinc-500">
                        {(reqItem.zipSizeBytes / (1024 * 1024)).toFixed(2)} MB
                      </span>
                    ) : null}
                  </div>
                ) : null}

                {/* Admin Fulfillment: Live Link + Status + Notes */}
                <div className="grid grid-cols-1 gap-3 border-t border-white/[0.06] pt-4 sm:grid-cols-12">
                  <div className="sm:col-span-5">
                    <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                      Share Live Link (URL)
                    </label>
                    <input
                      type="url"
                      value={draft.liveUrl}
                      onChange={e =>
                        setDrafts(prev => ({
                          ...prev,
                          [reqItem.id]: { ...draft, liveUrl: e.target.value },
                        }))
                      }
                      placeholder="https://client-project.vercel.app"
                      className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-amber-400/60"
                    />
                  </div>

                  <div className="sm:col-span-3">
                    <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                      Deployment Status
                    </label>
                    <select
                      value={draft.hostingStatus}
                      onChange={e =>
                        setDrafts(prev => ({
                          ...prev,
                          [reqItem.id]: {
                            ...draft,
                            hostingStatus: e.target.value as HostingStatus,
                          },
                        }))
                      }
                      className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
                    >
                      {STATUS_OPTIONS.map(opt => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="sm:col-span-4">
                    <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                      Message / Note to User (optional)
                    </label>
                    <input
                      type="text"
                      value={draft.adminNotes}
                      onChange={e =>
                        setDrafts(prev => ({
                          ...prev,
                          [reqItem.id]: { ...draft, adminNotes: e.target.value },
                        }))
                      }
                      placeholder="Deployed cleanly with SSL..."
                      className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-amber-400/60"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  {toSafeHttpUrl(reqItem.liveUrl) ? (
                    <a
                      href={toSafeHttpUrl(reqItem.liveUrl)!}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs text-emerald-400 hover:text-emerald-300"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>{reqItem.liveUrl}</span>
                    </a>
                  ) : (
                    <span />
                  )}

                  <button
                    type="button"
                    disabled={savingId === reqItem.id}
                    onClick={() => void handleUpdateRequest(reqItem.id)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-300 disabled:opacity-60 cursor-pointer"
                  >
                    <Send className="h-3.5 w-3.5" />
                    <span>
                      {savingId === reqItem.id ? 'Saving...' : 'Save & Share Link'}
                    </span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
        </>
      ) : null}
    </div>
  );
}
