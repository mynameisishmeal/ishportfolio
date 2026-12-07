'use client';

import React, { useCallback, useEffect, useState } from 'react';
import VpnRegionSelect from '@/components/VpnRegionSelect';
import { inspectZipWithBuildPlan, type ZipInspectionResult } from '@/lib/zip-inspector';
import type { AdminDeployedApp } from '@/lib/types';
import {
  Activity,
  AlertTriangle,
  Boxes,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  GitBranch,
  Hammer,
  Lock,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Shield,
  Square,
  Terminal,
  Trash2,
  UploadCloud,
  Wifi,
  X,
} from 'lucide-react';

interface BrokerContainer {
  name: string;
  image: string;
  state: string;
  status: string;
  ports: string;
}

interface GeoIpBadge {
  city?: string;
  region?: string;
  country?: string;
  countryCode?: string;
  isp?: string;
  locationLabel?: string;
}

interface AdminAppsPayload {
  kopi: {
    id: 'kopi';
    name: string;
    description: string;
    version: string;
    url: string;
    sourcePath: string;
    runtime: string;
    activeState: string;
    subState: string;
    mainPid: number;
    memoryMb: number | null;
    startedAt: string;
    git: { isGit: boolean; branch: string; remote: string; dirtyCount: number; lastCommit: string };
    brokers: BrokerContainer[];
  };
  mailboxScanner: {
    id: 'mailbox-scanner';
    name: string;
    description: string;
    version: string;
    url: string;
    sourcePath: string;
    runtime: string;
    containerState: string;
    containerStatus: string;
    image: string;
    supervisorState: string;
    vpnDependency: string;
    vpnConnected: boolean;
    vpnLocation: string;
    vpnExitIp: string;
    geo?: GeoIpBadge | null;
    git: { isGit: boolean; branch: string; remote: string; dirtyCount: number; lastCommit: string };
  };
  expressvpnItaly: {
    id: 'expressvpn-italy';
    name: string;
    description: string;
    containerState: string;
    containerStatus: string;
    image: string;
    vpnStatus: string;
    region: string;
    exitIp: string;
    geo?: GeoIpBadge | null;
    networkLock: boolean;
    dependentContainers: string[];
  };
  expressvpnDiagnostic: {
    id: 'expressvpn-diagnostic';
    name: string;
    description: string;
    containerState: string;
    containerStatus: string;
    image: string;
  };
}

interface DeployedAdminAppLive extends AdminDeployedApp {
  liveState?: string;
  liveStatus?: string;
}

export default function AdminAppsManager() {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [connected, setConnected] = useState(false);
  const [upgradeRequired, setUpgradeRequired] = useState(false);
  const [loadErr, setLoadErr] = useState('');
  const [apps, setApps] = useState<AdminAppsPayload | null>(null);
  const [deployedApps, setDeployedApps] = useState<DeployedAdminAppLive[]>([]);
  const [availableDomains, setAvailableDomains] = useState<string[]>([]);
  const [availableTenantVpns, setAvailableTenantVpns] = useState<string[]>([]);
  const [checkedAt, setCheckedAt] = useState('');

  const [showDeployForm, setShowDeployForm] = useState(false);
  const [newAppName, setNewAppName] = useState('');
  const [newSubdomain, setNewSubdomain] = useState('');
  const [newBaseDomain, setNewBaseDomain] = useState('');
  const [newVpnProfile, setNewVpnProfile] = useState('');
  const [newAppZip, setNewAppZip] = useState<File | null>(null);
  const [newAppScan, setNewAppScan] = useState<ZipInspectionResult | null>(null);
  const [redeployFiles, setRedeployFiles] = useState<Record<string, File | null>>({});

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [outputModal, setOutputModal] = useState<{ title: string; text: string } | null>(null);

  const [kopiZip, setKopiZip] = useState<File | null>(null);
  const [mailboxZip, setMailboxZip] = useState<File | null>(null);
  const [vpnRegion, setVpnRegion] = useState('italy-naples');
  const [showBrokers, setShowBrokers] = useState(false);
  const [copiedUpgrade, setCopiedUpgrade] = useState(false);

  const upgradeCmd =
    'scp .\\ubuntu-host-agent\\server.mjs ubuntu-remote:/home/ab/ubuntu-host-agent/server.mjs ; ssh -t ubuntu-remote "sudo systemctl restart ish-host-agent"';

  const loadApps = useCallback(async (quiet = false) => {
    if (quiet) setRefreshing(true);
    else setLoading(true);
    setLoadErr('');
    try {
      const res = await fetch('/api/admin/apps', { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setLoadErr(data?.error || 'Could not load admin apps.');
      } else {
        setConnected(Boolean(data.connected));
        setUpgradeRequired(Boolean(data.upgradeRequired));
        if (data.error) setLoadErr(data.error);
        if (Array.isArray(data.deployedApps)) {
          setDeployedApps(data.deployedApps as DeployedAdminAppLive[]);
        }
        if (Array.isArray(data.availableDomains)) {
          setAvailableDomains(data.availableDomains as string[]);
          setNewBaseDomain(prev => prev || data.availableDomains[0] || '0uth.com');
        }
        if (Array.isArray(data.availableTenantVpns)) {
          setAvailableTenantVpns(data.availableTenantVpns as string[]);
        }
        if (data.apps) {
          const nextApps = data.apps as AdminAppsPayload;
          setApps(nextApps);
          if (nextApps.expressvpnItaly?.region) {
            setVpnRegion(prev =>
              prev === 'italy-naples' || !prev ? nextApps.expressvpnItaly.region : prev
            );
          }
        }
        if (data.checkedAt) setCheckedAt(data.checkedAt);
      }
    } catch {
      setLoadErr('Network error loading admin server apps.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadApps(false);
  }, [loadApps]);

  const runAction = async (
    key: string,
    payload: Record<string, unknown>,
    opts?: { confirmMsg?: string; modalTitle?: string }
  ) => {
    if (opts?.confirmMsg && !confirm(opts.confirmMsg)) return;
    setBusyKey(key);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/apps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setFeedback({ type: 'err', text: data?.error || 'Action failed.' });
        if (data?.output) {
          setOutputModal({ title: opts?.modalTitle || 'Error Output', text: data.output });
        }
      } else {
        if (typeof data.logs === 'string') {
          setOutputModal({
            title: opts?.modalTitle || 'Live Logs',
            text: data.logs || '(No log lines returned)',
          });
        } else if (typeof data.exitIp === 'string') {
          const loc = data.geo?.locationLabel
            ? ` — ${data.geo.locationLabel}${data.geo.isp ? ` · ${data.geo.isp}` : ''}`
            : '';
          setFeedback({
            type: 'ok',
            text: `Verified live egress for ${data.containerName}: ${data.exitIp}${loc}`,
          });
        } else {
          setFeedback({ type: 'ok', text: data.message || 'Action completed.' });
          if (data.output) {
            setOutputModal({ title: opts?.modalTitle || 'Build Output', text: data.output });
          }
        }
        if (payload.action !== 'logs') {
          await loadApps(true);
        }
      }
    } catch {
      setFeedback({ type: 'err', text: 'Network error communicating with Ubuntu Host Agent.' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeployNewAdminApp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAppZip) return;
    if (newAppScan && !newAppScan.valid) {
      setFeedback({ type: 'err', text: newAppScan.error || 'Invalid ZIP archive.' });
      return;
    }

    const cleanSub = newSubdomain.trim().toLowerCase().replace(/^\.+|\.+$/g, '');
    const fullHostname = cleanSub
      ? cleanSub.includes('.')
        ? cleanSub
        : newBaseDomain
          ? `${cleanSub}.${newBaseDomain}`
          : cleanSub
      : '';

    setBusyKey('deploy-new-admin');
    setFeedback(null);
    try {
      const form = new FormData();
      form.append('appId', 'new_custom');
      form.append('name', newAppName.trim() || newAppZip.name.replace(/\.zip$/i, ''));
      if (fullHostname) form.append('hostname', fullHostname);
      if (newVpnProfile) form.append('vpnProfile', newVpnProfile);
      form.append('file', newAppZip);

      const res = await fetch('/api/admin/apps', { method: 'POST', body: form });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setFeedback({ type: 'err', text: data?.error || 'Could not deploy Admin app.' });
        if (data?.output) {
          setOutputModal({ title: 'Admin App Build Failed', text: data.output });
        }
      } else {
        setFeedback({ type: 'ok', text: data.message || 'Deployed Admin app!' });
        setNewAppName('');
        setNewSubdomain('');
        setNewVpnProfile('');
        setNewAppZip(null);
        setNewAppScan(null);
        setShowDeployForm(false);
        if (data.output) {
          setOutputModal({ title: `Build Log: ${data.app?.name || 'Admin App'}`, text: data.output });
        }
        await loadApps(true);
      }
    } catch {
      setFeedback({ type: 'err', text: 'Network error deploying Admin app.' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRedeployCustomApp = async (app: DeployedAdminAppLive) => {
    const file = redeployFiles[app.id];
    if (!file) return;
    if (!confirm(`Upload "${file.name}" to rebuild & update "${app.name}"?`)) return;
    setBusyKey(`redeploy-${app.id}`);
    setFeedback(null);
    try {
      const form = new FormData();
      form.append('appId', 'custom');
      form.append('deployedAppId', app.id);
      form.append('name', app.name);
      form.append('slug', app.slug);
      if (app.hostname) form.append('hostname', app.hostname);
      if (app.vpnProfile) form.append('vpnProfile', app.vpnProfile);
      form.append('file', file);

      const res = await fetch('/api/admin/apps', { method: 'POST', body: form });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setFeedback({ type: 'err', text: data?.error || `Failed to update ${app.name}.` });
        if (data?.output) setOutputModal({ title: `${app.name} Update Failed`, text: data.output });
      } else {
        setFeedback({ type: 'ok', text: data.message || `Updated ${app.name}!` });
        setRedeployFiles(prev => ({ ...prev, [app.id]: null }));
        if (data.output) setOutputModal({ title: `${app.name} Build Log`, text: data.output });
        await loadApps(true);
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleZipUpdate = async (appId: 'kopi' | 'mailbox-scanner', file: File | null) => {
    if (!file) return;
    if (
      !confirm(
        `Upload "${file.name}" to update ${appId}? Existing .env files, data/, logs/, and backups/ are preserved automatically, then the app will rebuild and restart.`
      )
    ) {
      return;
    }

    setBusyKey(`${appId}-zip`);
    setFeedback(null);
    try {
      const form = new FormData();
      form.append('appId', appId);
      form.append('file', file);

      const res = await fetch('/api/admin/apps', {
        method: 'POST',
        body: form,
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setFeedback({ type: 'err', text: data?.error || `Failed to update ${appId}.` });
        if (data?.output) {
          setOutputModal({ title: `${appId} Update Failed`, text: data.output });
        }
      } else {
        setFeedback({ type: 'ok', text: data.message || `${appId} updated & restarted!` });
        if (appId === 'kopi') setKopiZip(null);
        else setMailboxZip(null);
        if (data.output) {
          setOutputModal({ title: `${appId} Build & Update Log`, text: data.output });
        }
        await loadApps(true);
      }
    } catch {
      setFeedback({ type: 'err', text: `Network error uploading update for ${appId}.` });
    } finally {
      setBusyKey(null);
    }
  };

  if (loading) {
    return (
      <div className="py-12 text-center text-sm text-zinc-400">
        Loading private admin server apps from Ubuntu...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex flex-wrap items-center gap-2 text-lg font-bold text-zinc-100">
            <Boxes className="h-5 w-5 text-amber-400" />
            <span>My Server Apps</span>
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-400/10 px-2.5 py-0.5 text-[10px] font-semibold text-amber-300">
              <Lock className="h-2.5 w-2.5" />
              Admin Only
            </span>
          </h2>
          <p className="mt-0.5 text-xs text-zinc-400">
            Private control &amp; update panel for your own Ubuntu server apps (Kopi, Mailbox
            Scanner, ExpressVPN Italy &amp; Diagnostic). Never exposed to hosting clients.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!connected || upgradeRequired}
            onClick={() => setShowDeployForm(v => !v)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-3.5 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-45 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{showDeployForm ? 'Close Deploy Form' : 'Deploy New Admin App (.zip)'}</span>
          </button>
          <button
            type="button"
            onClick={() => void loadApps(true)}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{refreshing ? 'Refreshing...' : 'Refresh Live State'}</span>
          </button>
        </div>
      </div>

      {feedback ? (
        <div
          className={`rounded-xl border px-4 py-2.5 text-xs ${
            feedback.type === 'ok'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
          }`}
        >
          {feedback.text}
        </div>
      ) : null}

      {upgradeRequired ? (
        <div className="rounded-2xl border border-amber-400/35 bg-amber-400/10 p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-bold text-amber-200">
            <AlertTriangle className="h-4 w-4" />
            <span>Push Updated Ubuntu Host Agent Once to Activate</span>
          </div>
          <p className="text-xs text-zinc-300">
            Your Ubuntu server is online, but needs the new <code>/api/admin-apps</code> endpoints
            in <code>server.mjs</code>. Run this from PowerShell (works from any Wi-Fi over{' '}
            <code>ubuntu-remote</code>):
          </p>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-zinc-950/90 px-3 py-2 font-mono-code text-[11px] text-zinc-200">
            <span className="break-all">{upgradeCmd}</span>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(upgradeCmd);
                setCopiedUpgrade(true);
                window.setTimeout(() => setCopiedUpgrade(false), 1800);
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-amber-400 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 cursor-pointer"
            >
              {copiedUpgrade ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              <span>{copiedUpgrade ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
        </div>
      ) : !connected || !apps ? (
        <div className="rounded-2xl border border-white/10 bg-zinc-900/60 p-6 text-xs text-zinc-400">
          {loadErr || 'Ubuntu Host Agent is currently offline.'}
        </div>
      ) : (
        <div className="space-y-5">
          {/* 0. Deploy New Private Admin App (.zip) — Vercel-style Auto-Detect & Build */}
          {showDeployForm ? (
            <form
              onSubmit={handleDeployNewAdminApp}
              className="rounded-2xl border border-amber-400/35 bg-zinc-900/75 p-5 space-y-4"
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-sm font-bold text-zinc-100">
                    Deploy New Private Admin App (.zip)
                  </h3>
                  <p className="text-[11px] text-zinc-400">
                    Auto-detects Next.js, Vite, Node/Bun, Python (FastAPI/Django/Flask), PHP/Laravel,
                    or custom Dockerfile, pins exact Node/Python/PHP versions, and installs dependencies.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowDeployForm(false)}
                  className="rounded-lg p-1 text-zinc-400 hover:text-white cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-zinc-300">
                    App Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={newAppName}
                    onChange={e => setNewAppName(e.target.value)}
                    placeholder="e.g. Internal Analytics"
                    className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-zinc-300">
                    Public Subdomain / Hostname (optional)
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={newSubdomain}
                      onChange={e => setNewSubdomain(e.target.value)}
                      placeholder="e.g. stats"
                      className="min-w-0 flex-1 rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 font-mono-code text-xs text-zinc-100 outline-none focus:border-amber-400/60"
                    />
                    {availableDomains.length > 0 && !newSubdomain.includes('.') ? (
                      <select
                        value={newBaseDomain}
                        onChange={e => setNewBaseDomain(e.target.value)}
                        className="rounded-xl border border-white/10 bg-zinc-950 px-2 py-2 font-mono-code text-[11px] text-zinc-200"
                      >
                        {availableDomains.map(dom => (
                          <option key={dom} value={dom}>
                            .{dom}
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-zinc-300">
                    Egress / Location (optional)
                  </label>
                  <select
                    value={newVpnProfile}
                    onChange={e => setNewVpnProfile(e.target.value)}
                    className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
                  >
                    <option value="">Direct Host (Cloudflare HTTPS)</option>
                    {availableTenantVpns.map(v => (
                      <option key={v} value={v}>
                        VPN Profile: expressvpn-{v}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-zinc-950/70 p-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <UploadCloud className="h-4 w-4 text-amber-300" />
                  <input
                    type="file"
                    required
                    accept=".zip"
                    onChange={async e => {
                      const f = e.target.files?.[0] || null;
                      setNewAppZip(f);
                      setNewAppScan(null);
                      if (f) {
                        if (!newAppName.trim()) setNewAppName(f.name.replace(/\.zip$/i, ''));
                        const buf = new Uint8Array(await f.arrayBuffer());
                        const scan = await inspectZipWithBuildPlan(buf);
                        setNewAppScan(scan);
                      }
                    }}
                    className="text-[11px] text-zinc-300 file:mr-2 file:rounded-lg file:border-0 file:bg-zinc-900 file:px-3 file:py-1.5 file:text-[11px] file:font-semibold file:text-zinc-100 cursor-pointer"
                  />
                </div>
                <button
                  type="submit"
                  disabled={!newAppZip || busyKey !== null || (newAppScan !== null && !newAppScan.valid)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-45 cursor-pointer"
                >
                  <Hammer className="h-3.5 w-3.5" />
                  <span>{busyKey === 'deploy-new-admin' ? 'Building & Deploying...' : 'Deploy Admin App'}</span>
                </button>
              </div>

              {newAppScan ? (
                !newAppScan.valid ? (
                  <p className="text-xs text-rose-400">{newAppScan.error}</p>
                ) : (
                  <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] p-3 text-[11px] space-y-1">
                    <p className="font-semibold text-emerald-300">
                      Auto-Detected: {newAppScan.buildPlan.framework} ·{' '}
                      <span className="font-mono-code">{newAppScan.buildPlan.baseImage}</span> (
                      {newAppScan.entryCount} files)
                    </p>
                    <div className="flex flex-wrap gap-x-4 gap-y-0.5 font-mono-code text-[10px] text-zinc-300">
                      <span>
                        Version: {newAppScan.buildPlan.runtimeVersion} ({newAppScan.buildPlan.versionSource})
                      </span>
                      <span>Install: {newAppScan.buildPlan.installCommand}</span>
                      {newAppScan.buildPlan.buildCommand ? (
                        <span>Build: {newAppScan.buildPlan.buildCommand}</span>
                      ) : null}
                      <span>Start: {newAppScan.buildPlan.startCommand}</span>
                    </div>
                  </div>
                )
              ) : null}
            </form>
          ) : null}

          {/* 0b. Deployed Custom Admin Apps List */}
          {deployedApps.length > 0 ? (
            <div className="space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-400">
                Deployed Admin Apps ({deployedApps.length})
              </h3>
              {deployedApps.map(app => (
                <div
                  key={app.id}
                  className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-5 space-y-3.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="font-display text-base font-bold text-zinc-100">
                          {app.name}
                        </h4>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                            app.liveState === 'running'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-zinc-800 text-zinc-400'
                          }`}
                        >
                          <Activity className="h-3 w-3" />
                          {app.liveStatus || app.liveState || 'unknown'}
                        </span>
                        {app.buildPlan ? (
                          <span className="font-mono-code rounded bg-sky-400/15 px-2 py-0.5 text-[10px] font-semibold text-sky-300">
                            {app.buildPlan.framework} · {app.buildPlan.baseImage}
                          </span>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono-code text-zinc-500">
                        <span>{app.containerName}</span>
                        {app.internalPort ? <span>· 127.0.0.1:{app.internalPort}</span> : null}
                        {app.buildPlan?.versionSource ? (
                          <span>· {app.buildPlan.versionSource}</span>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {app.url && /^https?:\/\//.test(app.url) && !app.url.includes('127.0.0.1') ? (
                        <a
                          href={app.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-amber-400/50"
                        >
                          <span>{app.hostname || app.url.replace(/^https?:\/\//, '')}</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : null}
                      {app.liveState === 'running' ? (
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() =>
                            void runAction(`stop-${app.id}`, {
                              appId: 'custom',
                              action: 'stop',
                              containerName: app.containerName,
                            })
                          }
                          className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                        >
                          Stop
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() =>
                            void runAction(`start-${app.id}`, {
                              appId: 'custom',
                              action: 'start',
                              containerName: app.containerName,
                            })
                          }
                          className="rounded-xl border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 cursor-pointer"
                        >
                          Start
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() =>
                          void runAction(`restart-${app.id}`, {
                            appId: 'custom',
                            action: 'restart',
                            containerName: app.containerName,
                          })
                        }
                        className="rounded-xl border border-white/15 bg-zinc-950 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:border-amber-400/50 cursor-pointer"
                      >
                        Restart
                      </button>
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() =>
                          void runAction(`egress-${app.id}`, {
                            appId: 'custom',
                            action: 'egress_check',
                            containerName: app.containerName,
                          })
                        }
                        className="rounded-xl border border-white/10 bg-zinc-950 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:text-white cursor-pointer"
                      >
                        Check IP
                      </button>
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() =>
                          void runAction(
                            `logs-${app.id}`,
                            {
                              appId: 'custom',
                              action: 'logs',
                              containerName: app.containerName,
                              lines: 120,
                            },
                            { modalTitle: `Logs: ${app.name}` }
                          )
                        }
                        className="rounded-xl border border-white/10 bg-zinc-950 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:text-white cursor-pointer"
                      >
                        Logs
                      </button>
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() =>
                          void runAction(
                            `delete-${app.id}`,
                            {
                              appId: 'custom',
                              action: 'delete',
                              containerName: app.containerName,
                              deployedAppId: app.id,
                            },
                            {
                              confirmMsg: `Delete "${app.name}" (${app.containerName}), its Docker image, files, and route?`,
                            }
                          )
                        }
                        title="Delete app"
                        className="rounded-xl border border-rose-500/30 p-1.5 text-rose-300 hover:bg-rose-500/15 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* In-place ZIP Update */}
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-zinc-950/60 p-2.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <UploadCloud className="h-3.5 w-3.5 text-amber-300" />
                      <span className="text-[11px] font-medium text-zinc-300">Update ZIP:</span>
                      <input
                        type="file"
                        accept=".zip"
                        onChange={e =>
                          setRedeployFiles(prev => ({
                            ...prev,
                            [app.id]: e.target.files?.[0] || null,
                          }))
                        }
                        className="text-[11px] text-zinc-400 file:mr-2 file:rounded-lg file:border-0 file:bg-zinc-900 file:px-2.5 file:py-1 file:text-[11px] file:font-semibold file:text-zinc-200 cursor-pointer"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={!redeployFiles[app.id] || busyKey !== null}
                      onClick={() => void handleRedeployCustomApp(app)}
                      className="rounded-lg bg-amber-400 px-3 py-1 text-[11px] font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-40 cursor-pointer"
                    >
                      {busyKey === `redeploy-${app.id}` ? 'Rebuilding...' : 'Upload & Rebuild'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          {/* 1. KOPI Card */}
          <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-display text-base font-bold text-zinc-100">
                    {apps.kopi.name}
                  </h3>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                      apps.kopi.activeState === 'active'
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-rose-500/15 text-rose-300'
                    }`}
                  >
                    <Activity className="h-3 w-3" />
                    {apps.kopi.activeState} ({apps.kopi.subState})
                  </span>
                  <span className="font-mono-code rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-300">
                    v{apps.kopi.version}
                  </span>
                  {apps.kopi.mainPid ? (
                    <span className="font-mono-code text-[10px] text-zinc-400">
                      PID {apps.kopi.mainPid}
                    </span>
                  ) : null}
                  {apps.kopi.memoryMb !== null ? (
                    <span className="font-mono-code text-[10px] text-zinc-400">
                      {apps.kopi.memoryMb} MB RAM
                    </span>
                  ) : null}
                </div>
                <p className="text-xs text-zinc-400">{apps.kopi.description}</p>
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-zinc-500">
                  <span className="font-mono-code">{apps.kopi.sourcePath}</span>
                  <span>·</span>
                  <span className="font-mono-code">systemd (127.0.0.1:3000)</span>
                  {apps.kopi.git.isGit ? (
                    <>
                      <span>·</span>
                      <span className="inline-flex items-center gap-1 font-mono-code">
                        <GitBranch className="h-3 w-3" />
                        {apps.kopi.git.branch}
                        {apps.kopi.git.dirtyCount > 0 ? ` (${apps.kopi.git.dirtyCount} modified)` : ''}
                      </span>
                    </>
                  ) : null}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={apps.kopi.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-amber-400/50"
                >
                  <span>kopimie.0uth.com</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() =>
                    void runAction(
                      'kopi-restart',
                      { appId: 'kopi', action: 'restart' },
                      { confirmMsg: 'Gracefully restart Kopi (brief ~5s reload)?' }
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-xl border border-white/15 bg-zinc-950 px-3 py-1.5 text-xs font-semibold text-zinc-100 hover:border-amber-400/50 disabled:opacity-50 cursor-pointer"
                >
                  <RotateCw className={`h-3.5 w-3.5 ${busyKey === 'kopi-restart' ? 'animate-spin' : ''}`} />
                  <span>{busyKey === 'kopi-restart' ? 'Restarting...' : 'Restart'}</span>
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() =>
                    void runAction(
                      'kopi-rebuild',
                      { appId: 'kopi', action: 'rebuild' },
                      {
                        confirmMsg: 'Run npm install + npm run build + restart Kopi?',
                        modalTitle: 'Kopi Rebuild Output',
                      }
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-xl border border-sky-400/35 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-300 hover:bg-sky-500/25 disabled:opacity-50 cursor-pointer"
                >
                  <Hammer className="h-3.5 w-3.5" />
                  <span>{busyKey === 'kopi-rebuild' ? 'Building...' : 'Rebuild'}</span>
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() =>
                    void runAction(
                      'kopi-logs',
                      { appId: 'kopi', action: 'logs', lines: 120 },
                      { modalTitle: 'Kopi Service Logs (journalctl)' }
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:text-white disabled:opacity-50 cursor-pointer"
                >
                  <Terminal className="h-3.5 w-3.5" />
                  <span>Logs</span>
                </button>
              </div>
            </div>

            {/* Update Kopi via ZIP or Git Pull */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-zinc-950/60 p-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <UploadCloud className="h-4 w-4 text-amber-300" />
                <span className="font-semibold text-zinc-200">Update Kopi:</span>
                <input
                  type="file"
                  accept=".zip"
                  onChange={e => setKopiZip(e.target.files?.[0] || null)}
                  className="text-[11px] text-zinc-400 file:mr-2 file:rounded-lg file:border-0 file:bg-zinc-900 file:px-2.5 file:py-1 file:text-[11px] file:font-semibold file:text-zinc-200 cursor-pointer"
                />
                <span className="text-[10px] text-zinc-500">
                  (Preserves <code>.env.local</code>, <code>data/</code>, <code>logs/</code>)
                </span>
              </div>
              <div className="flex items-center gap-2">
                {apps.kopi.git.remote ? (
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() =>
                      void runAction(
                        'kopi-git',
                        { appId: 'kopi', action: 'git_update' },
                        {
                          confirmMsg: 'Run git pull + npm install + npm run build + restart Kopi?',
                          modalTitle: 'Kopi Git Update Output',
                        }
                      )
                    }
                    className="rounded-lg border border-white/15 bg-zinc-900 px-3 py-1.5 text-[11px] font-semibold text-zinc-200 hover:border-amber-400/50 disabled:opacity-50 cursor-pointer"
                  >
                    {busyKey === 'kopi-git' ? 'Pulling...' : 'Git Pull & Build'}
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={!kopiZip || busyKey !== null}
                  onClick={() => void handleZipUpdate('kopi', kopiZip)}
                  className="rounded-lg bg-amber-400 px-3 py-1.5 text-[11px] font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-40 cursor-pointer"
                >
                  {busyKey === 'kopi-zip' ? 'Updating & Building...' : 'Upload ZIP & Update'}
                </button>
              </div>
            </div>

            {/* Collapsible Kopi Broker Containers */}
            <div className="border-t border-white/[0.06] pt-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowBrokers(v => !v)}
                  className="text-xs font-semibold text-zinc-300 hover:text-white cursor-pointer"
                >
                  {showBrokers ? '▾' : '▸'} Kopi Broker Containers ({apps.kopi.brokers.length})
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() =>
                    void runAction(
                      'kopi-broker-img',
                      { appId: 'kopi', action: 'rebuild_broker_image' },
                      {
                        confirmMsg: 'Rebuild kopi-broker-terminal:latest Docker image?',
                        modalTitle: 'Kopi Broker Image Build',
                      }
                    )
                  }
                  className="rounded-lg border border-white/10 bg-zinc-950 px-2.5 py-1 text-[11px] font-medium text-zinc-300 hover:border-amber-400/50 disabled:opacity-50 cursor-pointer"
                >
                  {busyKey === 'kopi-broker-img' ? 'Building Image...' : 'Rebuild Broker Image'}
                </button>
              </div>

              {showBrokers ? (
                <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
                  {apps.kopi.brokers.map(b => (
                    <div
                      key={b.name}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-zinc-950/70 px-3 py-2 text-xs"
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="font-mono-code font-semibold text-zinc-100">
                            {b.name}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              b.state === 'running'
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-zinc-800 text-zinc-400'
                            }`}
                          >
                            {b.status}
                          </span>
                        </div>
                        {b.ports ? (
                          <div className="font-mono-code text-[10px] text-zinc-500">{b.ports}</div>
                        ) : null}
                      </div>

                      <div className="flex items-center gap-1.5">
                        {b.state === 'running' ? (
                          <button
                            type="button"
                            disabled={busyKey !== null}
                            onClick={() =>
                              void runAction(`broker-stop-${b.name}`, {
                                appId: 'kopi',
                                action: 'stop',
                                containerName: b.name,
                              })
                            }
                            className="rounded-lg border border-rose-500/30 px-2 py-1 text-[10px] font-semibold text-rose-300 hover:bg-rose-500/15 cursor-pointer"
                          >
                            Stop
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busyKey !== null}
                            onClick={() =>
                              void runAction(`broker-start-${b.name}`, {
                                appId: 'kopi',
                                action: 'start',
                                containerName: b.name,
                              })
                            }
                            className="rounded-lg border border-emerald-500/30 px-2 py-1 text-[10px] font-semibold text-emerald-300 hover:bg-emerald-500/15 cursor-pointer"
                          >
                            Start
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() =>
                            void runAction(`broker-restart-${b.name}`, {
                              appId: 'kopi',
                              action: 'restart',
                              containerName: b.name,
                            })
                          }
                          className="rounded-lg border border-white/10 px-2 py-1 text-[10px] font-medium text-zinc-300 hover:text-white cursor-pointer"
                        >
                          Restart
                        </button>
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() =>
                            void runAction(
                              `broker-logs-${b.name}`,
                              { appId: 'kopi', action: 'logs', containerName: b.name, lines: 80 },
                              { modalTitle: `Logs: ${b.name}` }
                            )
                          }
                          className="rounded-lg border border-white/10 px-2 py-1 text-[10px] font-medium text-zinc-300 hover:text-white cursor-pointer"
                        >
                          Logs
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </div>

          {/* 2. MAILBOX SCANNER Card */}
          <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-display text-base font-bold text-zinc-100">
                    {apps.mailboxScanner.name}
                  </h3>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                      apps.mailboxScanner.containerState === 'running'
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-rose-500/15 text-rose-300'
                    }`}
                  >
                    <Activity className="h-3 w-3" />
                    {apps.mailboxScanner.containerStatus}
                  </span>
                  <span className="font-mono-code rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-300">
                    v{apps.mailboxScanner.version}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      apps.mailboxScanner.vpnConnected
                        ? 'bg-sky-400/15 text-sky-300'
                        : 'bg-amber-400/15 text-amber-300'
                    }`}
                  >
                    <Shield className="h-3 w-3" />
                    VPN: {apps.mailboxScanner.vpnConnected ? apps.mailboxScanner.vpnLocation || 'Connected' : 'Disconnected'}
                  </span>
                </div>
                <p className="text-xs text-zinc-400">{apps.mailboxScanner.description}</p>
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-zinc-500">
                  <span className="font-mono-code">{apps.mailboxScanner.sourcePath}</span>
                  <span>·</span>
                  <span className="font-mono-code">
                    Docker ({apps.mailboxScanner.image} → container:expressvpn-italy)
                  </span>
                  {apps.mailboxScanner.vpnExitIp ? (
                    <>
                      <span>·</span>
                      <span className="font-mono-code text-emerald-400">
                        Exit IP {apps.mailboxScanner.vpnExitIp}
                        {apps.mailboxScanner.geo?.locationLabel
                          ? ` (${apps.mailboxScanner.geo.locationLabel})`
                          : ''}
                      </span>
                    </>
                  ) : null}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={apps.mailboxScanner.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-amber-400/50"
                >
                  <span>s.0uth.com</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() =>
                    void runAction(
                      'mb-restart',
                      { appId: 'mailbox-scanner', action: 'restart' },
                      { confirmMsg: 'Restart mailbox-scanner container?' }
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-xl border border-white/15 bg-zinc-950 px-3 py-1.5 text-xs font-semibold text-zinc-100 hover:border-amber-400/50 disabled:opacity-50 cursor-pointer"
                >
                  <RotateCw className={`h-3.5 w-3.5 ${busyKey === 'mb-restart' ? 'animate-spin' : ''}`} />
                  <span>Restart</span>
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() =>
                    void runAction(
                      'mb-rebuild',
                      { appId: 'mailbox-scanner', action: 'rebuild' },
                      {
                        confirmMsg:
                          'Rebuild mailbox-scanner:1.0 Docker image and recreate container on expressvpn-italy?',
                        modalTitle: 'Mailbox Scanner Docker Build',
                      }
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-xl border border-sky-400/35 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-300 hover:bg-sky-500/25 disabled:opacity-50 cursor-pointer"
                >
                  <Hammer className="h-3.5 w-3.5" />
                  <span>{busyKey === 'mb-rebuild' ? 'Building...' : 'Rebuild Image'}</span>
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() =>
                    void runAction('mb-egress', {
                      appId: 'mailbox-scanner',
                      action: 'egress_check',
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:text-white disabled:opacity-50 cursor-pointer"
                >
                  <Wifi className="h-3.5 w-3.5" />
                  <span>Check IP</span>
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() =>
                    void runAction(
                      'mb-logs',
                      { appId: 'mailbox-scanner', action: 'logs', lines: 120 },
                      { modalTitle: 'Mailbox Scanner Logs' }
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:text-white disabled:opacity-50 cursor-pointer"
                >
                  <Terminal className="h-3.5 w-3.5" />
                  <span>Logs</span>
                </button>
              </div>
            </div>

            {/* Update Mailbox Scanner via ZIP */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-zinc-950/60 p-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <UploadCloud className="h-4 w-4 text-amber-300" />
                <span className="font-semibold text-zinc-200">Update Mailbox Scanner:</span>
                <input
                  type="file"
                  accept=".zip"
                  onChange={e => setMailboxZip(e.target.files?.[0] || null)}
                  className="text-[11px] text-zinc-400 file:mr-2 file:rounded-lg file:border-0 file:bg-zinc-900 file:px-2.5 file:py-1 file:text-[11px] file:font-semibold file:text-zinc-200 cursor-pointer"
                />
                <span className="text-[10px] text-zinc-500">
                  (Preserves <code>.env*</code> &amp; <code>backups/</code>, rebuilds on{' '}
                  <code>expressvpn-italy</code>)
                </span>
              </div>
              <button
                type="button"
                disabled={!mailboxZip || busyKey !== null}
                onClick={() => void handleZipUpdate('mailbox-scanner', mailboxZip)}
                className="rounded-lg bg-amber-400 px-3 py-1.5 text-[11px] font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-40 cursor-pointer"
              >
                {busyKey === 'mailbox-scanner-zip'
                  ? 'Building Image...'
                  : 'Upload ZIP & Rebuild'}
              </button>
            </div>
          </div>

          {/* 3. ExpressVPN Italy & ExpressVPN Diagnostic */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* ExpressVPN Italy */}
            <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-5 space-y-3.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Shield className="h-4 w-4 text-emerald-400" />
                    <h3 className="font-display text-sm font-bold text-zinc-100">
                      {apps.expressvpnItaly.name}
                    </h3>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        apps.expressvpnItaly.vpnStatus === 'connected'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-rose-500/15 text-rose-300'
                      }`}
                    >
                      {apps.expressvpnItaly.vpnStatus}
                    </span>
                  </div>
                  <p className="text-[11px] text-zinc-400">{apps.expressvpnItaly.description}</p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono-code">
                <span className="rounded-lg border border-white/10 bg-zinc-950/70 px-2.5 py-1 text-zinc-200">
                  Location: <strong className="text-emerald-300">{apps.expressvpnItaly.region || 'n/a'}</strong>
                </span>
                <span className="rounded-lg border border-white/10 bg-zinc-950/70 px-2.5 py-1 text-zinc-200">
                  Exit IP:{' '}
                  <strong className="text-sky-300">
                    {apps.expressvpnItaly.exitIp || 'n/a'}
                  </strong>
                  {apps.expressvpnItaly.geo?.locationLabel ? (
                    <span className="ml-1.5 text-emerald-300">
                      ({apps.expressvpnItaly.geo.locationLabel})
                    </span>
                  ) : null}
                </span>
                {apps.expressvpnItaly.networkLock ? (
                  <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 px-2 py-1 text-emerald-300">
                    <CheckCircle2 className="h-3 w-3" />
                    Network Lock ON
                  </span>
                ) : null}
              </div>

              <div className="space-y-2.5">
                <VpnRegionSelect
                  value={vpnRegion}
                  onChange={setVpnRegion}
                  compact
                  disabled={busyKey !== null}
                  ariaLabel="ExpressVPN Italy target region"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busyKey !== null || !vpnRegion}
                    onClick={() =>
                      void runAction(
                        'vpn-reconnect',
                        { appId: 'expressvpn-italy', action: 'reconnect', region: vpnRegion.trim() || 'italy-naples' },
                        { confirmMsg: `Reconnect expressvpn-italy to "${vpnRegion.trim()}"?` }
                      )
                    }
                    className="rounded-xl bg-amber-400 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-50 cursor-pointer"
                  >
                    {busyKey === 'vpn-reconnect' ? 'Reconnecting...' : 'Reconnect / Switch'}
                  </button>
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() =>
                      void runAction(
                        'vpn-restart',
                        { appId: 'expressvpn-italy', action: 'restart' },
                        {
                          confirmMsg:
                            'Restart expressvpn-italy container? Mailbox Scanner shares its network and will briefly pause.',
                        }
                      )
                    }
                    className="rounded-xl border border-white/10 bg-zinc-950 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:text-white cursor-pointer"
                  >
                    Restart
                  </button>
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() =>
                      void runAction(
                        'vpn-logs',
                        { appId: 'expressvpn-italy', action: 'logs', lines: 100 },
                        { modalTitle: 'ExpressVPN Italy Logs' }
                      )
                    }
                    className="rounded-xl border border-white/10 bg-zinc-950 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:text-white cursor-pointer"
                  >
                    Logs
                  </button>
                </div>
              </div>
            </div>

            {/* ExpressVPN Diagnostic */}
            <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-5 space-y-3.5">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Terminal className="h-4 w-4 text-sky-400" />
                  <h3 className="font-display text-sm font-bold text-zinc-100">
                    {apps.expressvpnDiagnostic.name}
                  </h3>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      apps.expressvpnDiagnostic.containerState === 'running'
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-zinc-800 text-zinc-400'
                    }`}
                  >
                    {apps.expressvpnDiagnostic.containerStatus}
                  </span>
                </div>
                <p className="text-[11px] text-zinc-400">
                  {apps.expressvpnDiagnostic.description} · Image:{' '}
                  <code>{apps.expressvpnDiagnostic.image}</code>
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                {apps.expressvpnDiagnostic.containerState === 'running' ? (
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() =>
                      void runAction('diag-stop', {
                        appId: 'expressvpn-diagnostic',
                        action: 'stop',
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                  >
                    <Square className="h-3 w-3" />
                    <span>Stop</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() =>
                      void runAction('diag-start', {
                        appId: 'expressvpn-diagnostic',
                        action: 'start',
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-xl border border-emerald-500/35 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 cursor-pointer"
                  >
                    <Play className="h-3 w-3" />
                    <span>Start</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() =>
                    void runAction('diag-restart', {
                      appId: 'expressvpn-diagnostic',
                      action: 'restart',
                    })
                  }
                  className="rounded-xl border border-white/10 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-amber-400/50 cursor-pointer"
                >
                  Restart
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() =>
                    void runAction('diag-egress', {
                      appId: 'expressvpn-diagnostic',
                      action: 'egress_check',
                    })
                  }
                  className="rounded-xl border border-white/10 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:text-white cursor-pointer"
                >
                  Check IP
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() =>
                    void runAction(
                      'diag-logs',
                      { appId: 'expressvpn-diagnostic', action: 'logs', lines: 100 },
                      { modalTitle: 'ExpressVPN Diagnostic Logs' }
                    )
                  }
                  className="rounded-xl border border-white/10 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:text-white cursor-pointer"
                >
                  Logs
                </button>
              </div>
              {checkedAt ? (
                <p className="text-[10px] text-zinc-500">
                  Last synced: {new Date(checkedAt).toLocaleTimeString()}
                </p>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {/* Output / Logs Modal (High-contrast dark terminal in both Light and Dark mode) */}
      {outputModal ? (
        <div
          data-modal-open="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        >
          <div className="w-full max-w-3xl overflow-hidden rounded-2xl border border-white/15 bg-[#0c0d10] shadow-2xl">
            <div className="flex items-center justify-between border-b border-white/10 bg-[#14161b] px-4 py-3">
              <div className="flex items-center gap-2">
                <Terminal className="h-4 w-4 text-[#fbbf24]" />
                <h4 className="text-xs font-bold text-[#f5f5f7]">{outputModal.title}</h4>
              </div>
              <button
                type="button"
                onClick={() => setOutputModal(null)}
                className="rounded-lg p-1 text-[#9ca3af] hover:bg-white/10 hover:text-[#ffffff] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <pre className="font-mono-code max-h-[65vh] overflow-auto whitespace-pre-wrap break-words p-4 text-[11px] leading-relaxed text-[#e5e7eb]">
              {outputModal.text}
            </pre>
          </div>
        </div>
      ) : null}
    </div>
  );
}
