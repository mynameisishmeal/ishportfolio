'use client';

import React, { useEffect, useState } from 'react';
import PasswordInput from '@/components/ui/PasswordInput';
import VpnRegionSelect from '@/components/VpnRegionSelect';
import CloudflareAccountsPanel from './CloudflareAccountsPanel';
import type {
  DomainRouteRecord,
  HostAuditEvent,
  HostedProject,
  HostEgressMode,
  HostPoolDomain,
  HostPoolDomainMode,
  HostPoolDomainStatus,
  HostRuntimeType,
  HostStackType,
  VpnProfileRecord,
} from '@/lib/types';
import type {
  AgentHealthResponse,
  AgentInventoryResponse,
  AgentVpnGatewayInventory,
  AgentVpnProfileLive,
} from '@/lib/host-agent';
import {
  Activity,
  AlertTriangle,
  Battery,
  BatteryCharging,
  Check,
  CheckCircle2,
  Copy,
  Globe,
  HardDrive,
  KeyRound,
  Lock,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
  Server,
  Shield,
  ShieldAlert,
  Square,
  Terminal,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';

export interface ControlPlanePayload {
  agent: {
    enabled: boolean;
    baseUrl: string;
    hasAuthToken: boolean;
    maskedAuthToken: string;
    hasSigningSecret: boolean;
    maskedSigningSecret: string;
    fromEnv: boolean;
    activeConfigured: boolean;
    activeBaseUrl: string;
    connected: boolean;
    error: string;
    health: AgentHealthResponse | null;
    inventory: AgentInventoryResponse | null;
    liveVpnProfiles: AgentVpnProfileLive[] | null;
    liveVpnGateways?: AgentVpnGatewayInventory | null;
  };
  projects: HostedProject[];
  vpnProfiles: VpnProfileRecord[];
  domains: DomainRouteRecord[];
  cloudflarePreview: string;
  reservedPorts: { port: number; service: string }[];
  auditEvents: HostAuditEvent[];
}

function formatUptime(seconds?: number): string {
  if (!seconds || seconds < 0) return 'n/a';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

// ============================================================================
// Tab 1: Overview & Ubuntu Host Agent Connection
// ============================================================================
export function HostOverviewTab({
  data,
  onRefresh,
}: {
  data: ControlPlanePayload;
  onRefresh: () => Promise<void>;
}) {
  const { agent, projects, domains, reservedPorts } = data;
  const [enabled, setEnabled] = useState(agent.enabled);
  const [baseUrl, setBaseUrl] = useState(agent.baseUrl);
  const [authToken, setAuthToken] = useState('');
  const [signingSecret, setSigningSecret] = useState('');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [copiedVerify, setCopiedVerify] = useState(false);

  const verifyCmd = 'bash ubuntu-host-agent/install.sh --verify-only';

  const handleSaveAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMsg(null);
    try {
      const res = await fetch('/api/admin/host/control', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled,
          baseUrl: baseUrl.trim(),
          authToken: authToken.trim(),
          signingSecret: signingSecret.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        setMsg({ type: 'err', text: json?.error || 'Could not save Host Agent settings.' });
      } else {
        setAuthToken('');
        setSigningSecret('');
        setMsg({ type: 'ok', text: 'Ubuntu Host Agent settings saved.' });
        await onRefresh();
      }
    } catch {
      setMsg({ type: 'err', text: 'Network error saving Host Agent settings.' });
    } finally {
      setSaving(false);
    }
  };

  const handleClearSecrets = async () => {
    setSaving(true);
    setMsg(null);
    try {
      const res = await fetch('/api/admin/host/control', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clearSecrets: true, enabled: false }),
      });
      const json = await res.json();
      if (res.ok && json?.success) {
        setEnabled(false);
        setAuthToken('');
        setSigningSecret('');
        setMsg({ type: 'ok', text: 'Stored Host Agent secrets cleared.' });
        await onRefresh();
      }
    } finally {
      setSaving(false);
    }
  };

  const isUnreachable = !agent.connected && agent.activeConfigured;

  return (
    <div className="space-y-6">
      {/* Connection Status Banner */}
      <div
        className={`rounded-2xl border p-5 ${
          agent.connected
            ? 'border-emerald-500/30 bg-emerald-500/10'
            : isUnreachable
              ? 'border-red-500/30 bg-red-500/10'
              : 'border-amber-400/30 bg-amber-400/10'
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-bold text-zinc-100">
              {agent.connected ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              ) : isUnreachable ? (
                <AlertTriangle className="h-4 w-4 text-red-400" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-amber-300" />
              )}
              <span className={isUnreachable ? 'text-red-300' : undefined}>
                {agent.connected
                  ? `Ubuntu Host Online (${agent.health?.hostname || 'ubuntu'})`
                  : isUnreachable
                    ? 'Ubuntu Host Agent Unreachable'
                    : 'Ubuntu Host Agent Not Connected Yet'}
              </span>
              {agent.fromEnv ? (
                <span
                  className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
                    agent.connected
                      ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-300'
                      : 'border-red-500/30 bg-red-500/10 text-red-300'
                  }`}
                >
                  {agent.connected ? 'Active via .env' : 'Configured via .env'}
                </span>
              ) : null}
            </div>
            <p className={`text-xs ${isUnreachable ? 'text-red-300' : 'text-zinc-300'}`}>
              {agent.connected
                ? `Connected via Cloudflare Tunnel (${agent.activeBaseUrl}) · ${agent.health?.os || 'Ubuntu'} · Uptime ${formatUptime(agent.health?.uptimeSeconds)}`
                : agent.error ||
                  'No mock server data is shown. Run the Phase 1 verification and install ubuntu-host-agent on your Ubuntu host, then enter its Cloudflare Tunnel URL and credentials below.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-lg border border-white/10 bg-zinc-950/70 px-2.5 py-1 text-zinc-300">
              Projects: <strong className="text-zinc-100">{projects.length}</strong>
            </span>
            <span className="rounded-lg border border-white/10 bg-zinc-950/70 px-2.5 py-1 text-zinc-300">
              Domains: <strong className="text-zinc-100">{domains.length}</strong>
            </span>
          </div>
        </div>
      </div>

      {/* Live Host Telemetry (only shown when agent is genuinely connected) */}
      {agent.connected && agent.health ? (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-4">
              <div className="flex items-center gap-2 text-xs text-zinc-400">
                <Activity className="h-3.5 w-3.5 text-amber-300" />
                <span>CPU Load (1m / 5m / 15m)</span>
              </div>
              <div className="font-mono-code mt-2 text-lg font-bold text-zinc-100">
                {(agent.health.loadAvg || [0, 0, 0]).join(' / ')}
              </div>
              <div className="mt-1 text-[11px] text-zinc-500">
                Arch: {agent.health.arch || 'x86_64'}
              </div>
            </div>

            <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-4">
              <div className="flex items-center gap-2 text-xs text-zinc-400">
                <Server className="h-3.5 w-3.5 text-sky-400" />
                <span>Memory Usage</span>
              </div>
              <div className="font-mono-code mt-2 text-lg font-bold text-zinc-100">
                {agent.health.memory?.percent ?? 0}%
              </div>
              <div className="mt-1 text-[11px] text-zinc-500">
                {agent.health.memory?.usedMb ?? 0} MB / {agent.health.memory?.totalMb ?? 0} MB
              </div>
            </div>

            <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-4">
              <div className="flex items-center gap-2 text-xs text-zinc-400">
                <HardDrive className="h-3.5 w-3.5 text-emerald-400" />
                <span>Root Disk (/)</span>
              </div>
              <div className="font-mono-code mt-2 text-lg font-bold text-zinc-100">
                {agent.health.disk?.percent || 'n/a'}
              </div>
              <div className="mt-1 text-[11px] text-zinc-500">
                {agent.health.disk?.usedGb || '0G'} used · {agent.health.disk?.availGb || '0G'} free
              </div>
            </div>

            <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-4">
              <div className="flex items-center gap-2 text-xs text-zinc-400">
                <Shield className="h-3.5 w-3.5 text-amber-300" />
                <span>Docker Daemon</span>
              </div>
              <div className="font-mono-code mt-2 text-lg font-bold text-zinc-100">
                {agent.health.docker?.available
                  ? `${agent.health.docker.runningContainers} / ${agent.health.docker.totalContainers}`
                  : 'Offline'}
              </div>
              <div className="mt-1 text-[11px] text-zinc-500">Running / Total containers</div>
            </div>

            {(() => {
              const bat = agent.health.battery;
              const pct = bat?.present && typeof bat.percent === 'number' ? bat.percent : null;
              const isCharging =
                bat?.status === 'Charging' || bat?.status === 'Full' || bat?.acOnline === true;
              const lowBat = pct !== null && pct <= 20 && !isCharging;
              const barColor = lowBat
                ? 'bg-rose-500'
                : pct !== null && pct < 50 && !isCharging
                  ? 'bg-amber-400'
                  : 'bg-emerald-400';

              return (
                <div
                  className={`rounded-2xl border p-4 ${
                    lowBat
                      ? 'border-rose-500/40 bg-rose-500/[0.08]'
                      : 'border-white/[0.08] bg-zinc-900/60'
                  }`}
                >
                  <div className="flex items-center gap-2 text-xs text-zinc-400">
                    {isCharging ? (
                      <BatteryCharging className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Battery
                        className={`h-3.5 w-3.5 ${lowBat ? 'text-rose-400' : 'text-sky-400'}`}
                      />
                    )}
                    <span>Server Battery</span>
                  </div>
                  <div
                    className={`font-mono-code mt-2 text-lg font-bold ${
                      lowBat ? 'text-rose-300' : 'text-zinc-100'
                    }`}
                  >
                    {pct !== null ? `${pct}%` : bat ? 'AC Power' : 'Update Agent'}
                  </div>
                  {pct !== null ? (
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                      <div
                        className={`h-full rounded-full transition-all ${barColor}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  ) : null}
                  <div className="mt-1 text-[11px] text-zinc-500">
                    {bat?.present
                      ? `${bat.status}${bat.acOnline ? ' · Plugged In' : ' · On Battery'}`
                      : bat
                        ? 'No battery sensor'
                        : 'Push server.mjs to Ubuntu'}
                  </div>
                </div>
              );
            })()}
          </div>

          {/* Core Protected Services */}
          <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-5 space-y-3">
            <h3 className="font-display text-sm font-bold text-zinc-100">
              Preserved Core Services (Live systemd State)
            </h3>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
              {(agent.health.coreServices || []).map(svc => {
                const isActive = svc.active === 'active';
                return (
                  <div
                    key={svc.name}
                    className="rounded-xl border border-white/[0.08] bg-zinc-950/70 px-3 py-2.5"
                  >
                    <div className="font-mono-code text-xs font-semibold text-zinc-100">
                      {svc.name}
                    </div>
                    <div
                      className={`mt-1 text-[11px] font-medium ${
                        isActive ? 'text-emerald-400' : 'text-amber-300'
                      }`}
                    >
                      {svc.active} ({svc.subState})
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Live Docker Inventory */}
          {agent.inventory?.containers && agent.inventory.containers.length > 0 ? (
            <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-5 space-y-3">
              <h3 className="font-display text-sm font-bold text-zinc-100">
                Live Docker Containers ({agent.inventory.containers.length})
              </h3>
              <div className="max-h-72 overflow-y-auto overflow-x-auto pr-1">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 z-10 bg-zinc-900">
                    <tr className="border-b border-white/[0.08] text-zinc-400">
                      <th className="py-2 pr-4 font-medium">Container</th>
                      <th className="py-2 pr-4 font-medium">State</th>
                      <th className="py-2 pr-4 font-medium">Image</th>
                      <th className="py-2 font-medium">Ports</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {agent.inventory.containers.map(c => (
                      <tr key={c.name}>
                        <td className="font-mono-code py-2 pr-4 font-semibold text-zinc-100">
                          {c.name}
                        </td>
                        <td className="py-2 pr-4">
                          <span
                            className={`rounded-md px-2 py-0.5 text-[10px] font-semibold ${
                              c.state === 'running'
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-zinc-800/80 text-zinc-400'
                            }`}
                          >
                            {c.status || c.state}
                          </span>
                        </td>
                        <td className="font-mono-code py-2 pr-4 text-zinc-400">{c.image}</td>
                        <td className="font-mono-code py-2 text-zinc-400">{c.ports || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </>
      ) : (
        /* Phase 1 Read-Only Verification & Agent Setup Quickstart */
        <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-amber-300" />
            <h3 className="font-display text-sm font-bold text-zinc-100">
              Phase 1 — Verify Live Ubuntu State &amp; Install Host Agent
            </h3>
          </div>
          <p className="text-xs text-zinc-400">
            Run on your Ubuntu host (<code className="text-amber-300">ubuntu-host-agent/</code>) to
            inspect live Docker/VPN/systemd state without touching Kopi, Nginx, SSH, Cloudflare
            Tunnel, broker containers, or Mailbox Scanner:
          </p>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-zinc-950 px-3.5 py-2.5">
            <code className="font-mono-code text-xs text-amber-200">{verifyCmd}</code>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(verifyCmd);
                setCopiedVerify(true);
                window.setTimeout(() => setCopiedVerify(false), 1800);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-white/[0.08] cursor-pointer"
            >
              {copiedVerify ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
              <span>{copiedVerify ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
          <p className="text-[11px] text-zinc-500">
            Then run <code className="text-zinc-300">bash ubuntu-host-agent/install.sh</code> and
            expose <code className="text-zinc-300">http://127.0.0.1:4190</code> via a new public
            hostname in your Cloudflare Tunnel dashboard.
          </p>
        </div>
      )}

      {/* Reserved Host Ports Strip */}
      <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-5 space-y-2.5">
        <h3 className="font-display text-sm font-bold text-zinc-100">
          Reserved Host Ports (Collision Protection)
        </h3>
        <div className="flex flex-wrap gap-2">
          {reservedPorts.map(rp => (
            <span
              key={rp.port}
              className="font-mono-code inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-zinc-950/70 px-2.5 py-1 text-[11px] text-zinc-300"
            >
              <strong className="text-amber-300">:{rp.port}</strong>
              <span className="text-zinc-500">·</span>
              <span>{rp.service}</span>
            </span>
          ))}
        </div>
      </div>

      {/* Ubuntu Host Agent Connection Settings (Env-First + Admin Fallback) */}
      <form
        onSubmit={handleSaveAgent}
        className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-sm font-bold text-zinc-100">
              Ubuntu Host Management Agent Connection
            </h3>
            <p className="mt-0.5 text-xs text-zinc-400">
              Checked in <code className="text-zinc-300">.env</code> first (
              <code className="text-zinc-300">UBUNTU_HOST_AGENT_*</code>), falling back to these
              encrypted-transit Admin settings.
            </p>
          </div>

          <label className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-200 cursor-pointer">
            <input
              type="checkbox"
              checked={enabled}
              onChange={e => setEnabled(e.target.checked)}
              className="h-4 w-4 accent-amber-400"
            />
            <span>{enabled ? 'Enabled' : 'Disabled'}</span>
          </label>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">
              Agent Tunnel URL (HTTPS)
            </label>
            <input
              type="url"
              name="ubuntu_host_agent_tunnel_url"
              autoComplete="off"
              value={baseUrl}
              onChange={e => setBaseUrl(e.target.value)}
              placeholder="https://agent.yourdomain.com"
              className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-amber-400/60"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">
              Bearer Auth Token
            </label>
            <PasswordInput
              name="ubuntu_host_agent_bearer_token"
              autoComplete="new-password"
              value={authToken}
              onChange={e => setAuthToken(e.target.value)}
              iconSize="sm"
              toggleLabel="bearer auth token"
              placeholder={
                agent.hasAuthToken
                  ? `Saved (${agent.maskedAuthToken}) — leave blank to keep`
                  : 'HOST_AGENT_TOKEN from agent.env'
              }
              className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-amber-400/60"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">
              HMAC Signing Secret
            </label>
            <PasswordInput
              name="ubuntu_host_agent_hmac_secret"
              autoComplete="new-password"
              value={signingSecret}
              onChange={e => setSigningSecret(e.target.value)}
              iconSize="sm"
              toggleLabel="HMAC signing secret"
              placeholder={
                agent.hasSigningSecret
                  ? `Saved (${agent.maskedSigningSecret}) — leave blank to keep`
                  : 'HOST_AGENT_SECRET from agent.env'
              }
              className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-amber-400/60"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-3">
          {msg ? (
            <span className={`text-xs ${msg.type === 'ok' ? 'text-emerald-400' : 'text-red-400'}`}>
              {msg.text}
            </span>
          ) : (
            <span className="text-[11px] text-zinc-500">
              Every agent call is signed with HMAC-SHA256 + 60s replay protection.
            </span>
          )}
          <div className="flex items-center gap-2">
            {agent.hasAuthToken || agent.hasSigningSecret ? (
              <button
                type="button"
                onClick={() => void handleClearSecrets()}
                disabled={saving}
                className="rounded-xl border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs font-medium text-red-300 hover:bg-red-500/20 cursor-pointer"
              >
                Clear Secrets
              </button>
            ) : null}
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-60 cursor-pointer"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{saving ? 'Saving...' : 'Save Agent Settings'}</span>
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

// ============================================================================
// Tab 3: Hosted Projects Registry & Lifecycle Control
// ============================================================================
export function HostProjectsTab({
  data,
  prefill,
  onClearPrefill,
  onRefresh,
}: {
  data: ControlPlanePayload;
  prefill?: {
    name?: string;
    runtimeType?: HostRuntimeType;
    stackType?: HostStackType;
    egressMode?: HostEgressMode;
    vpnProfile?: string;
    publicHostname?: string;
    linkedRequestId?: string;
  } | null;
  onClearPrefill?: () => void;
  onRefresh: () => Promise<void>;
}) {
  const [name, setName] = useState(prefill?.name || '');
  const [slug, setSlug] = useState('');
  const [runtimeType, setRuntimeType] = useState<HostRuntimeType>(prefill?.runtimeType || 'docker');
  const [stackType, setStackType] = useState<HostStackType>(prefill?.stackType || 'nodejs');
  const [internalPort, setInternalPort] = useState('3101');
  const [publicHostname, setPublicHostname] = useState(prefill?.publicHostname || '');
  const [egressMode, setEgressMode] = useState<HostEgressMode>(prefill?.egressMode || 'direct');
  const [vpnProfile, setVpnProfile] = useState(prefill?.vpnProfile || 'italy');
  const [sourcePath, setSourcePath] = useState('');
  const [image, setImage] = useState('');
  const [ownerNote, setOwnerNote] = useState('');
  const [creating, setCreating] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [logsModal, setLogsModal] = useState<{ title: string; logs: string } | null>(null);
  const [egressResult, setEgressResult] = useState<
    Record<
      string,
      {
        exitIp: string;
        networkMode: string;
        checkedAt: string;
        geo?: { city?: string; country?: string; countryCode?: string; locationLabel?: string; isp?: string };
      }
    >
  >({});

  const registerProject = async (payload: Record<string, unknown>) => {
    setCreating(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/host/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        setFeedback({ type: 'err', text: json?.error || 'Could not register project.' });
      } else {
        setName('');
        setSlug('');
        setPublicHostname('');
        setSourcePath('');
        setImage('');
        setOwnerNote('');
        onClearPrefill?.();
        setFeedback({ type: 'ok', text: `Registered "${json.project.name}" in hosting registry.` });
        await onRefresh();
      }
    } catch {
      setFeedback({ type: 'err', text: 'Network error registering project.' });
    } finally {
      setCreating(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void registerProject({
      name,
      slug,
      runtimeType,
      stackType,
      internalPort: Number(internalPort),
      publicHostname,
      egressMode: runtimeType === 'docker' ? egressMode : 'direct',
      vpnProfile: runtimeType === 'docker' && egressMode === 'vpn' ? vpnProfile : '',
      sourcePath,
      image,
      ownerNote,
      ...(prefill?.linkedRequestId ? { linkedRequestId: prefill.linkedRequestId } : {}),
    });
  };

  const handleLifecycle = async (
    proj: HostedProject,
    action: 'start' | 'stop' | 'restart' | 'logs' | 'egress-check'
  ) => {
    let confirmProtected = false;
    if (proj.protectedService && (action === 'stop' || action === 'restart')) {
      const confirmed = confirm(
        `WARNING: "${proj.name}" is a protected production service on your Ubuntu server.\n\nAre you sure you want to execute "${action}"?`
      );
      if (!confirmed) return;
      confirmProtected = true;
    }

    setBusyId(`${proj.id}:${action}`);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/host/projects/${encodeURIComponent(proj.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, confirmProtected }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        setFeedback({ type: 'err', text: json?.error || `Action "${action}" failed.` });
        return;
      }
      if (action === 'logs') {
        setLogsModal({ title: `${proj.name} (${proj.runtimeType})`, logs: json.logs || '(No log lines)' });
      } else if (action === 'egress-check' && json.egress) {
        setEgressResult(prev => ({ ...prev, [proj.id]: json.egress }));
        const loc = json.egress.geo?.locationLabel ? ` — ${json.egress.geo.locationLabel}` : '';
        setFeedback({
          type: 'ok',
          text: `Verified inside-container egress for ${proj.name}: ${json.egress.exitIp}${loc}`,
        });
      } else {
        setFeedback({ type: 'ok', text: json.message || `Executed ${action} on ${proj.name}.` });
        await onRefresh();
      }
    } catch {
      setFeedback({ type: 'err', text: 'Network error calling project control endpoint.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleRemove = async (proj: HostedProject) => {
    const promptMsg = proj.protectedService
      ? `"${proj.name}" is a PROTECTED baseline workload. Remove its registry record only (live host service is NOT deleted)?`
      : `Remove "${proj.name}" from the hosting registry?`;
    if (!confirm(promptMsg)) return;
    const url = `/api/admin/host/projects/${encodeURIComponent(proj.id)}${
      proj.protectedService ? '?confirmProtected=true' : ''
    }`;
    const res = await fetch(url, { method: 'DELETE' });
    if (res.ok) await onRefresh();
  };

  const hasKopi = data.projects.some(p => p.slug === 'kopi');
  const hasMailbox = data.projects.some(p => p.slug === 'mailbox-scanner');

  return (
    <div className="space-y-6">
      {/* Phase 7 Safe Baseline Read-Only Import */}
      {!hasKopi || !hasMailbox ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.08] bg-zinc-900/50 p-4">
          <div className="text-xs text-zinc-300">
            <strong className="text-zinc-100">Import existing preserved workloads (read-only registry):</strong>{' '}
            Track Kopi and Mailbox Scanner safely with protected guards enabled.
          </div>
          <div className="flex flex-wrap gap-2">
            {!hasKopi ? (
              <button
                type="button"
                disabled={creating}
                onClick={() =>
                  void registerProject({
                    name: 'Kopi',
                    slug: 'kopi',
                    runtimeType: 'systemd',
                    stackType: 'nextjs',
                    sourcePath: '/home/ab/kopi',
                    systemdUnit: 'kopi.service',
                    internalPort: 3000,
                    bindAddress: '127.0.0.1',
                    egressMode: 'direct',
                    protectedService: true,
                    ownerNote: 'Preserved existing Next.js app via NVM + systemd.',
                  })
                }
                className="rounded-xl border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.08] cursor-pointer"
              >
                + Track Kopi (:3000)
              </button>
            ) : null}
            {!hasMailbox ? (
              <button
                type="button"
                disabled={creating}
                onClick={() =>
                  void registerProject({
                    name: 'Mailbox Scanner',
                    slug: 'mailbox-scanner',
                    runtimeType: 'docker',
                    stackType: 'nextjs',
                    sourcePath: '/home/ab/mymailboxscanner',
                    image: 'mailbox-scanner:1.0',
                    containerName: 'mailbox-scanner',
                    internalPort: 5001,
                    bindAddress: '127.0.0.1',
                    publicHostname: 's.0uth.com',
                    egressMode: 'vpn',
                    vpnProfile: 'italy',
                    protectedService: true,
                    ownerNote: 'Preserved existing Docker container attached to expressvpn-italy.',
                  })
                }
                className="rounded-xl border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.08] cursor-pointer"
              >
                + Track Mailbox Scanner (:5001 · Italy VPN)
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Register New Project Form */}
      <form
        onSubmit={handleSubmit}
        className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-5 space-y-4"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Plus className="h-4 w-4 text-amber-300" />
            <h3 className="font-display text-sm font-bold text-zinc-100">
              {prefill?.linkedRequestId
                ? `Promote Client Request ${prefill.linkedRequestId} to Hosted Project`
                : 'Register Hosted Project'}
            </h3>
          </div>
          {prefill ? (
            <button
              type="button"
              onClick={onClearPrefill}
              className="text-xs text-zinc-400 hover:text-white cursor-pointer"
            >
              Clear prefill
            </button>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">Project Name *</label>
            <input
              type="text"
              required
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="e.g. Client Storefront"
              className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Slug / Container Name (auto if blank)
            </label>
            <input
              type="text"
              value={slug}
              onChange={e => setSlug(e.target.value)}
              placeholder="client-storefront"
              className="font-mono-code w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Internal Port (1024-65535) *
            </label>
            <input
              type="number"
              required
              min={1024}
              max={65535}
              value={internalPort}
              onChange={e => setInternalPort(e.target.value)}
              className="font-mono-code w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">Runtime</label>
            <select
              value={runtimeType}
              onChange={e => {
                const next = e.target.value as HostRuntimeType;
                setRuntimeType(next);
                if (next === 'systemd') setEgressMode('direct');
              }}
              className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
            >
              <option value="docker">Docker Container (supports VPN namespace)</option>
              <option value="systemd">Host / systemd (direct Node/PHP runtime)</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">Stack</label>
            <select
              value={stackType}
              onChange={e => setStackType(e.target.value as HostStackType)}
              className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
            >
              <option value="nodejs">Node.js</option>
              <option value="nextjs">Next.js</option>
              <option value="php">PHP</option>
              <option value="docker">Custom Docker</option>
              <option value="python">Python</option>
              <option value="static">Static</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Outbound Network Egress
            </label>
            <div className="flex gap-2">
              <select
                value={egressMode}
                disabled={runtimeType === 'systemd'}
                onChange={e => setEgressMode(e.target.value as HostEgressMode)}
                className="flex-1 rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none disabled:opacity-50"
              >
                <option value="direct">Direct Egress</option>
                <option value="vpn">Container VPN</option>
              </select>
              {egressMode === 'vpn' && runtimeType === 'docker' ? (
                <input
                  type="text"
                  value={vpnProfile}
                  onChange={e => setVpnProfile(e.target.value)}
                  placeholder="italy"
                  aria-label="VPN profile name"
                  className="font-mono-code w-24 rounded-xl border border-white/10 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
                />
              ) : null}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Public Hostname (optional)
            </label>
            <input
              type="text"
              value={publicHostname}
              onChange={e => setPublicHostname(e.target.value)}
              placeholder="app.yourdomain.com"
              className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Source Path / Docker Image (optional)
            </label>
            <input
              type="text"
              value={runtimeType === 'docker' ? image : sourcePath}
              onChange={e =>
                runtimeType === 'docker' ? setImage(e.target.value) : setSourcePath(e.target.value)
              }
              placeholder={runtimeType === 'docker' ? 'my-app:1.0' : '/home/ab/my-app'}
              className="font-mono-code w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">Notes</label>
            <input
              type="text"
              value={ownerNote}
              onChange={e => setOwnerNote(e.target.value)}
              placeholder="Startup dependencies, DB notes..."
              className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-3">
          {feedback ? (
            <span
              className={`text-xs ${feedback.type === 'ok' ? 'text-emerald-400' : 'text-red-400'}`}
            >
              {feedback.text}
            </span>
          ) : (
            <span className="text-[11px] text-zinc-500">
              Ports are checked automatically against reserved host services &amp; existing projects.
            </span>
          )}
          <button
            type="submit"
            disabled={creating}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-60 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{creating ? 'Registering...' : 'Register Project'}</span>
          </button>
        </div>
      </form>

      {/* Registered Projects List */}
      {data.projects.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-white/10 bg-zinc-900/40 p-10 text-center text-xs text-zinc-400">
          No projects registered yet. Import Kopi / Mailbox Scanner above or register a new project.
        </div>
      ) : (
        <div className="space-y-3">
          {data.projects.map(proj => {
            const egress = egressResult[proj.id];
            return (
              <div
                key={proj.id}
                className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-5 space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-display text-base font-bold text-zinc-100">
                        {proj.name}
                      </span>
                      <span className="font-mono-code rounded bg-white/[0.06] px-2 py-0.5 text-[10px] text-zinc-300">
                        {proj.runtimeType}
                      </span>
                      <span className="font-mono-code rounded border border-white/10 px-2 py-0.5 text-[10px] text-amber-300">
                        {proj.bindAddress}:{proj.internalPort}
                      </span>
                      {proj.egressMode === 'vpn' && proj.vpnProfile ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                          <Shield className="h-3 w-3" />
                          <span>VPN: expressvpn-{proj.vpnProfile}</span>
                        </span>
                      ) : (
                        <span className="rounded-full border border-white/10 px-2.5 py-0.5 text-[10px] text-zinc-400">
                          Direct Egress
                        </span>
                      )}
                      {proj.protectedService ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-400/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                          <Lock className="h-2.5 w-2.5" />
                          <span>Protected</span>
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1 text-xs text-zinc-400">
                      Target:{' '}
                      <span className="font-mono-code text-zinc-200">
                        {proj.runtimeType === 'systemd'
                          ? proj.systemdUnit || `${proj.slug}.service`
                          : proj.containerName || proj.slug}
                      </span>
                      {proj.publicHostname ? (
                        <>
                          {' '}
                          · Hostname:{' '}
                          <span className="font-mono-code text-sky-300">
                            https://{proj.publicHostname}
                          </span>
                        </>
                      ) : null}
                    </p>
                    {proj.ownerNote ? (
                      <p className="mt-1 text-[11px] text-zinc-500">{proj.ownerNote}</p>
                    ) : null}
                    {egress ? (
                      <div className="mt-2 inline-flex flex-wrap items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] text-emerald-300">
                        <Wifi className="h-3 w-3" />
                        <span>
                          Verified exit: <strong className="font-mono-code">{egress.exitIp}</strong>
                          {egress.geo?.locationLabel ? ` — ${egress.geo.locationLabel}` : ''}
                        </span>
                      </div>
                    ) : null}
                  </div>

                  {/* Typed Lifecycle Controls */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busyId !== null || !data.agent.connected}
                      onClick={() => void handleLifecycle(proj, 'start')}
                      title={!data.agent.connected ? 'Connect Ubuntu Host Agent first' : 'Start'}
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-40 cursor-pointer"
                    >
                      <Play className="h-3 w-3" />
                      <span>Start</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyId !== null || !data.agent.connected}
                      onClick={() => void handleLifecycle(proj, 'restart')}
                      className="inline-flex items-center gap-1 rounded-lg border border-amber-400/30 bg-amber-400/10 px-2.5 py-1.5 text-[11px] font-medium text-amber-300 hover:bg-amber-400/20 disabled:opacity-40 cursor-pointer"
                    >
                      <RotateCw className="h-3 w-3" />
                      <span>Restart</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyId !== null || !data.agent.connected}
                      onClick={() => void handleLifecycle(proj, 'stop')}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 hover:bg-white/[0.08] disabled:opacity-40 cursor-pointer"
                    >
                      <Square className="h-3 w-3" />
                      <span>Stop</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyId !== null || !data.agent.connected}
                      onClick={() => void handleLifecycle(proj, 'logs')}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 hover:bg-white/[0.08] disabled:opacity-40 cursor-pointer"
                    >
                      <Terminal className="h-3 w-3" />
                      <span>Logs</span>
                    </button>
                    {proj.runtimeType === 'docker' ? (
                      <button
                        type="button"
                        disabled={busyId !== null || !data.agent.connected}
                        onClick={() => void handleLifecycle(proj, 'egress-check')}
                        title="Verify outbound IP from inside this application container"
                        className="inline-flex items-center gap-1 rounded-lg border border-sky-400/30 bg-sky-400/10 px-2.5 py-1.5 text-[11px] font-medium text-sky-300 hover:bg-sky-400/20 disabled:opacity-40 cursor-pointer"
                      >
                        <Wifi className="h-3 w-3" />
                        <span>Verify Exit IP</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => void handleRemove(proj)}
                      aria-label={`Remove ${proj.name} from registry`}
                      className="rounded-lg border border-red-500/20 bg-red-500/10 p-1.5 text-red-400 hover:bg-red-500/20 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Logs Modal */}
      {logsModal ? (
        <div
          data-modal-open="true"
          onClick={() => setLogsModal(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
        >
          <div
            onClick={e => e.stopPropagation()}
            className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-2xl border border-white/10 bg-zinc-950 p-5 shadow-2xl"
          >
            <div className="mb-3 flex items-center justify-between">
              <h4 className="font-display text-sm font-bold text-zinc-100">
                Recent Logs — {logsModal.title}
              </h4>
              <button
                type="button"
                onClick={() => setLogsModal(null)}
                className="rounded-lg border border-white/10 p-1 text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <pre className="font-mono-code flex-1 overflow-auto rounded-xl border border-white/10 bg-zinc-900/80 p-4 text-[11px] leading-relaxed text-zinc-200 whitespace-pre-wrap">
              {logsModal.logs}
            </pre>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ============================================================================
// Tab 4: ExpressVPN Container Profiles Manager
// ============================================================================
export function HostVpnTab({
  data,
  onRefresh,
}: {
  data: ControlPlanePayload;
  onRefresh: () => Promise<void>;
}) {
  const [newProfile, setNewProfile] = useState('');
  const [newRegion, setNewRegion] = useState('germany-frankfurt-1');
  const [connectRegionByProfile, setConnectRegionByProfile] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [loginTarget, setLoginTarget] = useState<string | null>(null);
  const [gwLoginSlot, setGwLoginSlot] = useState<number | null>(null);
  const [gwRegionBySlot, setGwRegionBySlot] = useState<Record<number, string>>({});
  const [activationCode, setActivationCode] = useState('');

  const liveList = data.agent.liveVpnProfiles || [];
  const gatewayData = data.agent.liveVpnGateways || null;
  const gatewaySlots = gatewayData?.slots || [];
  const mergedNames = Array.from(
    new Set([...liveList.map(l => l.name), ...data.vpnProfiles.map(r => r.name)])
  );

  const runGatewayAction = async (payload: Record<string, unknown>) => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch('/api/admin/host/vpn-gateways', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        setMsg({ type: 'err', text: json?.error || 'Gateway action failed.' });
      } else {
        setMsg({ type: 'ok', text: json.message || 'Gateway action completed.' });
        setActivationCode('');
        setGwLoginSlot(null);
        await onRefresh();
      }
    } catch {
      setMsg({ type: 'err', text: 'Network error calling VPN gateway endpoint.' });
    } finally {
      setBusy(false);
    }
  };

  const runVpnAction = async (payload: Record<string, unknown>) => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch('/api/admin/host/vpn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        setMsg({ type: 'err', text: json?.error || 'VPN action failed.' });
      } else {
        setMsg({ type: 'ok', text: json.message || 'VPN action completed.' });
        setActivationCode('');
        setLoginTarget(null);
        await onRefresh();
      }
    } catch {
      setMsg({ type: 'err', text: 'Network error calling VPN endpoint.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-amber-400/30 bg-amber-400/10 p-4 text-xs text-amber-200">
        <div className="flex items-center gap-2 font-semibold">
          <ShieldAlert className="h-4 w-4 shrink-0 text-amber-300" />
          <span>VPN Safety &amp; Fail-Closed Invariants</span>
        </div>
        <p className="mt-1 text-zinc-300">
          Profile <code className="text-amber-200">italy</code> (
          <code className="text-amber-200">expressvpn-italy</code>) is locked against logout or
          deletion because Mailbox Scanner shares its network namespace. Activation codes are piped
          ephemerally via stdin and are never stored in MongoDB or audit logs.
        </p>
      </div>

      {/* Customer Auto-Switching Layer-3 VPN Gateway Slots */}
      <div className="rounded-2xl border border-emerald-500/25 bg-zinc-900/60 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-sm font-bold text-zinc-100">
              Customer Multi-Tenant VPN Gateway Slots (Auto-Switching)
            </h3>
            <p className="mt-0.5 text-xs text-zinc-400">
              Customers pick any region; unlimited apps share an active region slot, and empty slots
              auto-switch to new regions on deploy with live HTTPS routing.
            </p>
          </div>
          {gatewayData ? (
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span className="rounded-full border border-white/10 bg-zinc-950 px-2.5 py-1 text-zinc-300">
                Slots: <strong className="text-white">{gatewayData.loggedInSlots}/{gatewayData.totalSlots}</strong> ready
              </span>
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-emerald-300">
                Free to switch: <strong>{gatewayData.freeSlots}</strong>
              </span>
            </div>
          ) : null}
        </div>

        {gatewaySlots.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/10 bg-zinc-950/60 p-4 text-xs text-zinc-400">
            No <code className="text-zinc-200">vpn-gw-slot*</code> containers found yet on Ubuntu.
            Run <code className="text-amber-300">bash ubuntu-host-agent/vpn-gateway/install-vpn-gateway.sh</code> and{' '}
            <code className="text-amber-300">vpn-gw create 1</code> on Ubuntu to activate Slot 1.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {gatewaySlots.map(gw => (
              <div
                key={gw.containerName}
                className="rounded-xl border border-white/[0.08] bg-zinc-950/70 p-4 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono-code text-sm font-bold text-zinc-100">
                        {gw.containerName}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          gw.status === 'connected' && gw.tunUp
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : gw.status === 'not_logged_in'
                              ? 'bg-amber-400/15 text-amber-300'
                              : 'bg-zinc-800 text-zinc-400'
                        }`}
                      >
                        {gw.status === 'connected' && gw.tunUp ? 'connected (tun0)' : gw.status}
                      </span>
                    </div>
                    <div className="mt-1 space-y-0.5 text-xs text-zinc-400">
                      <div>
                        Region: <span className="font-mono-code text-zinc-200">{gw.region || 'Idle (ready)'}</span>
                      </div>
                      <div>
                        Exit IP: <span className="font-mono-code text-emerald-300">{gw.exitIp || '—'}</span>
                        {' · '}Subnet: <span className="font-mono-code text-zinc-300">{gw.subnet}</span>
                      </div>
                      <div>
                        Attached Apps:{' '}
                        <span className="text-zinc-200">
                          {gw.attachedTenants.length > 0 ? gw.attachedTenants.join(', ') : 'None (auto-switchable)'}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="space-y-2 border-t border-white/[0.06] pt-3">
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-[170px] flex-1">
                      <VpnRegionSelect
                        value={gwRegionBySlot[gw.slot] ?? (gw.region || 'usa-miami')}
                        onChange={next => setGwRegionBySlot(prev => ({ ...prev, [gw.slot]: next }))}
                        compact
                        excludeSmart
                        disabled={busy || !data.agent.connected}
                        ariaLabel={`Target region for slot ${gw.slot}`}
                      />
                    </div>
                    <button
                      type="button"
                      disabled={busy || !data.agent.connected || !gw.loggedIn}
                      onClick={() => {
                        const target = (gwRegionBySlot[gw.slot] || gw.region || 'usa-miami').trim();
                        void runGatewayAction({ action: 'connect', slot: gw.slot, region: target });
                      }}
                      className="inline-flex items-center gap-1 rounded-xl border border-emerald-500/30 bg-emerald-500/15 px-3 py-2 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-40 cursor-pointer"
                    >
                      <Wifi className="h-3 w-3" />
                      <span>Connect</span>
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy || !data.agent.connected}
                      onClick={() => setGwLoginSlot(gw.slot)}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 hover:bg-white/[0.08] disabled:opacity-40 cursor-pointer"
                    >
                      <KeyRound className="h-3 w-3" />
                      <span>Activate / Login</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy || !data.agent.connected || gw.attachedTenants.length > 0 || gw.status !== 'connected'}
                      onClick={() => void runGatewayAction({ action: 'disconnect', slot: gw.slot })}
                      className="rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 hover:bg-white/[0.08] disabled:opacity-40 cursor-pointer"
                    >
                      Disconnect
                    </button>
                    <button
                      type="button"
                      disabled={busy || !data.agent.connected || gw.attachedTenants.length > 0 || !gw.loggedIn}
                      onClick={() => {
                        if (confirm(`Log out vpn-gw-slot${gw.slot} to free its ExpressVPN device slot?`)) {
                          void runGatewayAction({ action: 'logout', slot: gw.slot });
                        }
                      }}
                      className="rounded-lg border border-red-500/25 bg-red-500/10 px-2.5 py-1.5 text-[11px] font-medium text-red-300 hover:bg-red-500/20 disabled:opacity-40 cursor-pointer"
                    >
                      Logout Slot
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Create New Profile */}
      <form
        onSubmit={e => {
          e.preventDefault();
          void runVpnAction({ action: 'create', profile: newProfile, region: newRegion });
        }}
        className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-5 space-y-3"
      >
        <h3 className="font-display text-sm font-bold text-zinc-100">
          Create Isolated ExpressVPN Profile
        </h3>
        <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-3">
          <input
            type="text"
            required
            value={newProfile}
            onChange={e => setNewProfile(e.target.value)}
            placeholder="Profile name (e.g. germany)"
            className="font-mono-code rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
          />
          <VpnRegionSelect
            value={newRegion}
            onChange={setNewRegion}
            compact
            disabled={busy}
            ariaLabel="New VPN profile ExpressVPN region"
          />
          <button
            type="submit"
            disabled={busy || !data.agent.connected}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-45 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Create Profile Container</span>
          </button>
        </div>
        {msg ? (
          <p className={`text-xs ${msg.type === 'ok' ? 'text-emerald-400' : 'text-red-400'}`}>
            {msg.text}
          </p>
        ) : null}
      </form>

      {/* Live + Registry VPN Profiles */}
      {mergedNames.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-white/10 bg-zinc-900/40 p-8 text-center text-xs text-zinc-400">
          {data.agent.connected
            ? 'No expressvpn-* containers detected on the Ubuntu host.'
            : 'Connect the Ubuntu Host Management Agent in Overview to inspect live expressvpn-* profiles (e.g. expressvpn-italy).'}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {mergedNames.map(profileName => {
            const live = liveList.find(l => l.name === profileName);
            const rec = data.vpnProfiles.find(r => r.name === profileName);
            const isProtected = profileName === 'italy' || live?.protectedProfile || rec?.protectedProfile;
            const status = live?.status || rec?.status || 'unknown';
            const region = live?.region || rec?.region || '';
            const exitIp = live?.exitIp || rec?.lastKnownExitIp || '';
            const dbDeps = data.projects
              .filter(p => p.egressMode === 'vpn' && p.vpnProfile === profileName)
              .map(p => p.name);
            const allDeps = Array.from(new Set([...(live?.dependentContainers || []), ...dbDeps]));

            return (
              <div
                key={profileName}
                className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-5 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono-code text-sm font-bold text-zinc-100">
                        expressvpn-{profileName}
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                          status === 'connected'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : status === 'not_logged_in'
                              ? 'bg-amber-400/15 text-amber-300'
                              : 'bg-zinc-800/80 text-zinc-400'
                        }`}
                      >
                        {status}
                      </span>
                      {isProtected ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-400/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                          <Lock className="h-2.5 w-2.5" />
                          <span>Protected</span>
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-1 space-y-0.5 text-xs text-zinc-400">
                      <div>
                        Region: <span className="font-mono-code text-zinc-200">{region || '—'}</span>
                      </div>
                      <div>
                        Exit IP:{' '}
                        <span className="font-mono-code text-emerald-300">{exitIp || 'Not connected'}</span>
                      </div>
                      {live?.networkLock ? (
                        <div>
                          Network Lock: <span className="text-zinc-200">{live.networkLock}</span>
                        </div>
                      ) : null}
                      <div>
                        Dependent Workloads:{' '}
                        <span className="text-zinc-200">
                          {allDeps.length > 0 ? allDeps.join(', ') : 'None'}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="space-y-2.5 border-t border-white/[0.06] pt-3">
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-[190px] flex-1">
                      <VpnRegionSelect
                        value={connectRegionByProfile[profileName] ?? (region || profileName)}
                        onChange={next =>
                          setConnectRegionByProfile(prev => ({ ...prev, [profileName]: next }))
                        }
                        compact
                        disabled={busy || !data.agent.connected}
                        ariaLabel={`Target region for ${profileName}`}
                      />
                    </div>
                    <button
                      type="button"
                      disabled={busy || !data.agent.connected}
                      onClick={() => {
                        const chosen = (
                          connectRegionByProfile[profileName] ||
                          region ||
                          profileName
                        ).trim();
                        if (chosen) {
                          void runVpnAction({
                            action: 'connect',
                            profile: profileName,
                            region: chosen,
                          });
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-xl border border-emerald-500/30 bg-emerald-500/15 px-3 py-2 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-40 cursor-pointer"
                    >
                      <Wifi className="h-3 w-3" />
                      <span>Connect</span>
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy || !data.agent.connected}
                      onClick={() => setLoginTarget(profileName)}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 hover:bg-white/[0.08] disabled:opacity-40 cursor-pointer"
                    >
                      <KeyRound className="h-3 w-3" />
                      <span>Activate / Login</span>
                    </button>
                    {!isProtected ? (
                      <>
                        <button
                          type="button"
                          disabled={busy || !data.agent.connected || allDeps.length > 0}
                          onClick={() => {
                            if (confirm(`Log out ExpressVPN profile "${profileName}" to free its device slot?`)) {
                              void runVpnAction({ action: 'logout', profile: profileName });
                            }
                          }}
                          className="rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 hover:bg-white/[0.08] disabled:opacity-40 cursor-pointer"
                        >
                          Logout
                        </button>
                        <button
                          type="button"
                          disabled={busy || allDeps.length > 0}
                          onClick={() => {
                            if (
                              confirm(
                                `Delete expressvpn-${profileName} container and its volumes (expressvpn-${profileName}-config & -data)?`
                              )
                            ) {
                              void runVpnAction({ action: 'delete', profile: profileName });
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-red-500/25 bg-red-500/10 px-2.5 py-1.5 text-[11px] font-medium text-red-300 hover:bg-red-500/20 disabled:opacity-40 cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" />
                          <span>Delete</span>
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Ephemeral Activation Code Modal (Profiles & Gateway Slots) */}
      {loginTarget || gwLoginSlot !== null ? (
        <div
          data-modal-open="true"
          onClick={() => {
            setLoginTarget(null);
            setGwLoginSlot(null);
            setActivationCode('');
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
        >
          <form
            onClick={e => e.stopPropagation()}
            onSubmit={e => {
              e.preventDefault();
              if (gwLoginSlot !== null) {
                void runGatewayAction({
                  action: 'login',
                  slot: gwLoginSlot,
                  activationCode,
                });
              } else if (loginTarget) {
                void runVpnAction({
                  action: 'login',
                  profile: loginTarget,
                  activationCode,
                });
              }
            }}
            className="w-full max-w-md rounded-2xl border border-white/10 bg-zinc-950 p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h4 className="font-display text-sm font-bold text-zinc-100">
                Activate {gwLoginSlot !== null ? `vpn-gw-slot${gwLoginSlot}` : `expressvpn-${loginTarget}`}
              </h4>
              <button
                type="button"
                onClick={() => {
                  setLoginTarget(null);
                  setGwLoginSlot(null);
                  setActivationCode('');
                }}
                className="rounded-lg border border-white/10 p-1 text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-zinc-400">
              Your ExpressVPN activation code is piped directly to{' '}
              <code className="text-zinc-200">expressvpnctl login</code> via an ephemeral 0600 temp
              file and is never saved in MongoDB, browser storage, or logs.
            </p>
            <PasswordInput
              required
              autoComplete="off"
              value={activationCode}
              onChange={e => setActivationCode(e.target.value)}
              iconSize="sm"
              toggleLabel="ExpressVPN activation code"
              placeholder="Paste ExpressVPN activation code"
              className="w-full rounded-xl border border-white/10 bg-zinc-900 px-3.5 py-2.5 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
            />
            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-xl bg-amber-400 py-2.5 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-60 cursor-pointer"
            >
              {busy ? 'Authenticating...' : gwLoginSlot !== null ? 'Authenticate Gateway Slot' : 'Authenticate Profile'}
            </button>
          </form>
        </div>
      ) : null}
    </div>
  );
}

// ============================================================================
// Tab 5: Domains & Cloudflare Tunnel Route Preview
// ============================================================================
export function HostDomainsTab({
  data,
  onRefresh,
}: {
  data: ControlPlanePayload;
  onRefresh: () => Promise<void>;
}) {
  const [poolDomains, setPoolDomains] = useState<HostPoolDomain[]>([]);
  const [poolDomainInput, setPoolDomainInput] = useState('');
  const [poolMode, setPoolMode] = useState<HostPoolDomainMode>('shared_subdomains');
  const [poolFee, setPoolFee] = useState('0');
  const [poolExpiresAt, setPoolExpiresAt] = useState('');
  const [poolStatus, setPoolStatus] = useState<HostPoolDomainStatus>('active');
  const [poolReplacement, setPoolReplacement] = useState('');
  const [editingPoolId, setEditingPoolId] = useState<string | null>(null);
  const [poolSaving, setPoolSaving] = useState(false);
  const [checkingAll, setCheckingAll] = useState(false);
  const [renewingId, setRenewingId] = useState<string | null>(null);
  const [poolMsg, setPoolMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadPool = async (forceCheck = false, background = false) => {
    try {
      const r = await fetch(`/api/admin/host/domain-pool${forceCheck ? '?check=1' : ''}`, {
        cache: 'no-store',
        ...(background ? { headers: { 'x-skip-global-loader': '1' } } : {}),
      });
      const d = await r.json().catch(() => null);
      if (r.ok && d?.success) setPoolDomains(Array.isArray(d.domains) ? d.domains : []);
    } catch {}
  };

  useEffect(() => {
    void loadPool(false);
    const timer = window.setInterval(() => {
      void loadPool(false, true);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const handleCheckAllDomains = async () => {
    setCheckingAll(true);
    setPoolMsg(null);
    try {
      const res = await fetch('/api/admin/host/domain-pool', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'check_all' }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setPoolMsg({ type: 'err', text: json?.error || 'Could not run domain health check.' });
      } else {
        setPoolDomains(Array.isArray(json.domains) ? json.domains : []);
        const s = json.summary;
        setPoolMsg({
          type: 'ok',
          text: `Checked ${s?.checkedCount ?? 0} domain(s): ${s?.activeCount ?? 0} active, ${s?.inactiveCount ?? 0} hidden / needs renewal.`,
        });
      }
    } catch {
      setPoolMsg({ type: 'err', text: 'Network error checking domains.' });
    } finally {
      setCheckingAll(false);
    }
  };

  const handleRenewPoolDomain = async (d: HostPoolDomain) => {
    const nextExpiry = window.prompt(
      `Renew ${d.domain} — enter new expiry date (YYYY-MM-DD) or leave blank:`,
      ''
    );
    if (nextExpiry === null) return;
    setRenewingId(d.id);
    setPoolMsg(null);
    try {
      const res = await fetch('/api/admin/host/domain-pool', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'renew', id: d.id, expiresAt: nextExpiry.trim() }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setPoolMsg({ type: 'err', text: json?.error || 'Could not renew domain.' });
      } else {
        setPoolDomains(Array.isArray(json.domains) ? json.domains : []);
        const liveStatus = json.domain?.status || 'active';
        setPoolMsg({
          type: liveStatus === 'active' ? 'ok' : 'err',
          text:
            liveStatus === 'active'
              ? `${d.domain} renewed and verified ACTIVE (visible to users again).`
              : `${d.domain} updated, but live check still sees "${liveStatus}": ${json.domain?.lastHealthError || 'check DNS'}`,
        });
      }
    } catch {
      setPoolMsg({ type: 'err', text: 'Network error renewing domain.' });
    } finally {
      setRenewingId(null);
    }
  };

  const handleSavePoolDomain = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!poolDomainInput.trim()) return;
    setPoolSaving(true);
    setPoolMsg(null);
    try {
      const res = await fetch('/api/admin/host/domain-pool', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(editingPoolId ? { id: editingPoolId } : {}),
          domain: poolDomainInput.trim(),
          mode: poolMode,
          status: poolStatus,
          addonFee: Number(poolFee) || 0,
          expiresAt: poolExpiresAt.trim(),
          replacementDomain: poolReplacement.trim(),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setPoolMsg({ type: 'err', text: json?.error || 'Could not save pool domain.' });
      } else {
        setPoolMsg({
          type: 'ok',
          text:
            json.notifiedUsers > 0
              ? `Saved ${json.domain.domain} and notified ${json.notifiedUsers} affected user(s).`
              : `Saved ${json.domain.domain}.`,
        });
        setEditingPoolId(null);
        setPoolDomainInput('');
        setPoolFee('0');
        setPoolExpiresAt('');
        setPoolStatus('active');
        setPoolReplacement('');
        await loadPool();
      }
    } catch {
      setPoolMsg({ type: 'err', text: 'Network error saving domain pool.' });
    } finally {
      setPoolSaving(false);
    }
  };

  const handleDeletePoolDomain = async (id: string) => {
    const res = await fetch(`/api/admin/host/domain-pool?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (res.ok) await loadPool();
  };

  const [hostname, setHostname] = useState('');
  const [port, setPort] = useState('3101');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [probingId, setProbingId] = useState<string | null>(null);
  const [copiedPreview, setCopiedPreview] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMsg(null);
    try {
      const res = await fetch('/api/admin/host/domains', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hostname, internalPort: Number(port), notes }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        setMsg({ type: 'err', text: json?.error || 'Could not add domain route.' });
      } else {
        setHostname('');
        setNotes('');
        setMsg({ type: 'ok', text: `Planned route for ${json.route.hostname}.` });
        await onRefresh();
      }
    } finally {
      setSaving(false);
    }
  };

  const handleProbe = async (route: DomainRouteRecord) => {
    setProbingId(route.id);
    setMsg(null);
    try {
      const res = await fetch('/api/admin/host/domains', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'probe', id: route.id, port: route.internalPort }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        setMsg({ type: 'err', text: json?.error || 'Health probe failed.' });
      } else {
        const p = json.probe;
        setMsg({
          type: p.reachable ? 'ok' : 'err',
          text: p.reachable
            ? `${route.localOrigin} responded HTTP ${p.httpStatus} (${p.latencyMs}ms). Safe to publish in Cloudflare Tunnel.`
            : `${route.localOrigin} is unreachable. Start the app before publishing.`,
        });
        await onRefresh();
      }
    } finally {
      setProbingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Remove this planned domain route? Live Cloudflare Tunnel config is untouched.')) return;
    const res = await fetch(`/api/admin/host/domains?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (res.ok) await onRefresh();
  };

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-4 text-xs text-zinc-300">
        <strong className="text-zinc-100">Preserved Live Tunnel Route:</strong>{' '}
        <span className="font-mono-code text-sky-300">https://s.0uth.com</span> →{' '}
        <span className="font-mono-code text-amber-300">http://127.0.0.1:5001</span> (Mailbox
        Scanner). Tunnel tokens at <code className="text-zinc-200">/etc/cloudflared/token</code> are
        never read or modified by the UI.
      </div>

      {/* Multi-Account Cloudflare Connect Popup & Auto-Router */}
      <CloudflareAccountsPanel
        existingPoolDomains={poolDomains.map(d => d.domain)}
        onPoolChanged={() => loadPool(false)}
      />

      {/* Admin Managed Domain Pool (Auto Health-Checked + Active vs Inactive Split) */}
      <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-sm font-bold text-zinc-100">
              Client Domain Pool (Auto-Monitored)
            </h3>
            <p className="text-[11px] text-zinc-400">
              Domains are continuously checked via DNS/HTTPS &amp; expiry. Inactive/expired domains are automatically hidden from users and shown only here for renewal.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {editingPoolId ? (
              <button
                type="button"
                onClick={() => {
                  setEditingPoolId(null);
                  setPoolDomainInput('');
                  setPoolStatus('active');
                  setPoolExpiresAt('');
                  setPoolReplacement('');
                }}
                className="text-[11px] text-zinc-400 hover:text-white cursor-pointer"
              >
                Cancel Edit
              </button>
            ) : null}
            <button
              type="button"
              disabled={checkingAll}
              onClick={() => void handleCheckAllDomains()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-zinc-950 px-3 py-1.5 text-[11px] font-semibold text-zinc-200 hover:border-amber-400/50 disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className={`h-3 w-3 ${checkingAll ? 'animate-spin' : ''}`} />
              <span>{checkingAll ? 'Checking DNS...' : 'Check All Now'}</span>
            </button>
          </div>
        </div>

        <form onSubmit={handleSavePoolDomain} className="grid grid-cols-1 gap-2.5 sm:grid-cols-7">
          <input
            type="text"
            required
            value={poolDomainInput}
            onChange={e => setPoolDomainInput(e.target.value)}
            placeholder="freshdomain.com"
            className="rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
          />
          <select
            value={poolMode}
            onChange={e => setPoolMode(e.target.value as HostPoolDomainMode)}
            className="rounded-xl border border-white/10 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-100"
          >
            <option value="shared_subdomains">Shared Subdomains</option>
            <option value="exclusive_apex">Exclusive Apex</option>
          </select>
          <select
            value={poolStatus}
            onChange={e => setPoolStatus(e.target.value as HostPoolDomainStatus)}
            className="rounded-xl border border-white/10 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-100"
          >
            <option value="active">Active</option>
            <option value="expiring_soon">Expiring Soon</option>
            <option value="inactive">Inactive (Hidden)</option>
            <option value="expired">Expired (Hidden)</option>
            <option value="retired">Retired (Hidden)</option>
          </select>
          <input
            type="number"
            min={0}
            value={poolFee}
            onChange={e => setPoolFee(e.target.value)}
            placeholder="Add-on Fee"
            className="rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none"
          />
          <input
            type="date"
            value={poolExpiresAt}
            onChange={e => setPoolExpiresAt(e.target.value)}
            title="Optional Domain Expiry Date"
            className="rounded-xl border border-white/10 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-100 outline-none"
          />
          <input
            type="text"
            value={poolReplacement}
            onChange={e => setPoolReplacement(e.target.value)}
            placeholder="Replacement (opt)"
            className="rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none"
          />
          <button
            type="submit"
            disabled={poolSaving}
            className="rounded-xl bg-amber-400 px-3 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-300 cursor-pointer"
          >
            {editingPoolId ? 'Update' : 'Add & Check'}
          </button>
        </form>

        {poolMsg ? (
          <p className={`text-xs ${poolMsg.type === 'ok' ? 'text-emerald-400' : 'text-red-400'}`}>
            {poolMsg.text}
          </p>
        ) : null}

        {(() => {
          const activeList = poolDomains.filter(d => d.status === 'active');
          const inactiveList = poolDomains.filter(d => d.status !== 'active');

          if (poolDomains.length === 0) {
            return <p className="text-xs text-zinc-500">No pool domains added yet.</p>;
          }

          return (
            <div className="space-y-4">
              {/* Active Domains (Visible to Public Users) */}
              <div className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                  Active Domains — Visible to Users ({activeList.length})
                </div>
                {activeList.length === 0 ? (
                  <p className="text-xs text-zinc-500">No active domains currently visible to users.</p>
                ) : (
                  activeList.map(d => (
                    <div
                      key={d.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/20 bg-zinc-950/70 px-3.5 py-2.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono-code font-semibold text-zinc-100">{d.domain}</span>
                        <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-300">
                          {d.mode === 'exclusive_apex' ? 'Exclusive' : 'Subdomains'}
                        </span>
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                          active{d.httpStatus ? ` · HTTP ${d.httpStatus}` : ''}
                        </span>
                        <span className="font-mono-code text-[11px] text-zinc-400">
                          Fee: {d.addonFee}
                        </span>
                        {d.expiresAt ? (
                          <span className="text-[11px] text-zinc-400">Exp: {d.expiresAt}</span>
                        ) : null}
                        {d.lastCheckedAt ? (
                          <span className="text-[10px] text-zinc-500">
                            Checked {new Date(d.lastCheckedAt).toLocaleTimeString()}
                          </span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingPoolId(d.id);
                            setPoolDomainInput(d.domain);
                            setPoolMode(d.mode);
                            setPoolStatus(d.status);
                            setPoolFee(String(d.addonFee || 0));
                            setPoolExpiresAt(d.expiresAt || '');
                            setPoolReplacement(d.replacementDomain || '');
                          }}
                          className="rounded-lg border border-white/10 px-2.5 py-1 text-[11px] text-zinc-300 hover:text-white cursor-pointer"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeletePoolDomain(d.id)}
                          className="rounded-lg border border-rose-500/30 px-2.5 py-1 text-[11px] text-rose-300 hover:bg-rose-500/15 cursor-pointer"
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>

              {/* Non-Active / Needs Renewal Domains (Admin Only — Hidden from Users) */}
              {inactiveList.length > 0 ? (
                <div className="space-y-2 rounded-xl border border-rose-500/25 bg-rose-500/[0.04] p-3.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-rose-300">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    <span>
                      Inactive / Needs Renewal — Hidden from Users ({inactiveList.length})
                    </span>
                  </div>
                  {inactiveList.map(d => (
                    <div
                      key={d.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/20 bg-zinc-950/80 px-3.5 py-2.5 text-xs"
                    >
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono-code font-semibold text-zinc-100">
                            {d.domain}
                          </span>
                          <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
                            {d.status}
                          </span>
                          {d.expiresAt ? (
                            <span className="text-[11px] text-zinc-400">Exp: {d.expiresAt}</span>
                          ) : null}
                          {d.replacementDomain ? (
                            <span className="text-[11px] text-sky-300">
                              → {d.replacementDomain}
                            </span>
                          ) : null}
                        </div>
                        {d.lastHealthError ? (
                          <p className="text-[11px] text-rose-300/90">{d.lastHealthError}</p>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={renewingId === d.id}
                          onClick={() => void handleRenewPoolDomain(d)}
                          className="rounded-lg bg-emerald-500/20 border border-emerald-400/35 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/30 disabled:opacity-60 cursor-pointer"
                        >
                          {renewingId === d.id ? 'Checking...' : 'Renew & Reactivate'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingPoolId(d.id);
                            setPoolDomainInput(d.domain);
                            setPoolMode(d.mode);
                            setPoolStatus(d.status);
                            setPoolFee(String(d.addonFee || 0));
                            setPoolExpiresAt(d.expiresAt || '');
                            setPoolReplacement(d.replacementDomain || '');
                          }}
                          className="rounded-lg border border-white/10 px-2.5 py-1 text-[11px] text-zinc-300 hover:text-white cursor-pointer"
                        >
                          Edit / Replace
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeletePoolDomain(d.id)}
                          className="rounded-lg border border-rose-500/30 px-2.5 py-1 text-[11px] text-rose-300 hover:bg-rose-500/15 cursor-pointer"
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })()}
      </div>

      <form
        onSubmit={handleAdd}
        className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-5 space-y-3"
      >
        <h3 className="font-display text-sm font-bold text-zinc-100">
          Plan Domain → Local Origin Mapping
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <input
            type="text"
            required
            value={hostname}
            onChange={e => setHostname(e.target.value)}
            placeholder="app.yourdomain.com"
            className="rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
          />
          <input
            type="number"
            required
            min={1024}
            max={65535}
            value={port}
            onChange={e => setPort(e.target.value)}
            placeholder="3101"
            className="font-mono-code rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
          />
          <input
            type="text"
            value={notes}
            onChange={e => setNotes(e.target.value)}
            placeholder="Optional notes..."
            className="rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
          />
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-300 cursor-pointer"
          >
            <Globe className="h-3.5 w-3.5" />
            <span>Add Route</span>
          </button>
        </div>
        {msg ? (
          <p className={`text-xs ${msg.type === 'ok' ? 'text-emerald-400' : 'text-red-400'}`}>
            {msg.text}
          </p>
        ) : null}
      </form>

      {data.domains.length > 0 ? (
        <div className="space-y-2.5">
          {data.domains.map(r => (
            <div
              key={r.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.08] bg-zinc-900/60 px-4 py-3 text-xs"
            >
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono-code font-semibold text-sky-300">
                    https://{r.hostname}
                  </span>
                  <span className="text-zinc-500">→</span>
                  <span className="font-mono-code text-amber-300">{r.localOrigin}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      r.routeStatus === 'healthy' || r.routeStatus === 'published'
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : r.routeStatus === 'unreachable'
                          ? 'bg-red-500/15 text-red-300'
                          : 'bg-zinc-800/80 text-zinc-300'
                    }`}
                  >
                    {r.routeStatus}
                    {r.lastHttpStatus ? ` (HTTP ${r.lastHttpStatus})` : ''}
                  </span>
                </div>
                {r.notes ? <p className="mt-1 text-[11px] text-zinc-400">{r.notes}</p> : null}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={probingId === r.id || !data.agent.connected}
                  onClick={() => void handleProbe(r)}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 hover:bg-white/[0.08] disabled:opacity-40 cursor-pointer"
                >
                  <RefreshCw className={`h-3 w-3 ${probingId === r.id ? 'animate-spin' : ''}`} />
                  <span>Probe Origin</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleDelete(r.id)}
                  className="rounded-lg border border-red-500/20 bg-red-500/10 p-1.5 text-red-400 hover:bg-red-500/20 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {/* Non-destructive Cloudflare Tunnel Route Preview */}
      <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-display text-sm font-bold text-zinc-100">
            Cloudflare Tunnel Route Preview (Review Before Applying)
          </h3>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(data.cloudflarePreview);
              setCopiedPreview(true);
              window.setTimeout(() => setCopiedPreview(false), 1800);
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-white/[0.08] cursor-pointer"
          >
            {copiedPreview ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            <span>{copiedPreview ? 'Copied' : 'Copy YAML'}</span>
          </button>
        </div>
        <pre className="font-mono-code overflow-x-auto rounded-xl border border-white/10 bg-zinc-950 p-4 text-[11px] leading-relaxed text-zinc-300">
          {data.cloudflarePreview}
        </pre>
      </div>
    </div>
  );
}

// ============================================================================
// Tab 6: Control Plane Audit Trail (Zero Secrets)
// ============================================================================
export function HostAuditTab({ events }: { events: HostAuditEvent[] }) {
  if (events.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-white/10 bg-zinc-900/40 p-10 text-center text-xs text-zinc-400">
        No control-plane audit events yet. Every project, VPN, domain, and agent action is logged
        here without secrets.
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-5">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-white/[0.08] text-zinc-400">
              <th className="py-2 pr-4 font-medium">Time</th>
              <th className="py-2 pr-4 font-medium">Action</th>
              <th className="py-2 pr-4 font-medium">Target</th>
              <th className="py-2 pr-4 font-medium">Result</th>
              <th className="py-2 font-medium">Summary</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.06]">
            {events.map(ev => (
              <tr key={ev.id}>
                <td className="font-mono-code py-2.5 pr-4 whitespace-nowrap text-[11px] text-zinc-400">
                  {new Date(ev.timestamp).toLocaleString()}
                </td>
                <td className="font-mono-code py-2.5 pr-4 font-semibold text-zinc-200">
                  {ev.action}
                </td>
                <td className="font-mono-code py-2.5 pr-4 text-zinc-400">
                  {ev.targetType}:{ev.targetId}
                </td>
                <td className="py-2.5 pr-4">
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      ev.result === 'success'
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : ev.result === 'blocked'
                          ? 'bg-amber-400/15 text-amber-300'
                          : 'bg-red-500/15 text-red-300'
                    }`}
                  >
                    {ev.result}
                  </span>
                </td>
                <td className="py-2.5 text-zinc-300">{ev.summary}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
