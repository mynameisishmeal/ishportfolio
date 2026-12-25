'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import VpnRegionSelect from '@/components/VpnRegionSelect';
import LoadingScreen from '@/components/LoadingScreen';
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
  Eye,
  EyeOff,
  GitBranch,
  Hammer,
  KeyRound,
  Lock,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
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

interface ActiveTaskProgress {
  title: string;
  phase: 'uploading' | 'building' | 'done' | 'failed';
  percent: number;
  stageKey: 'upload' | 'extract' | 'build' | 'live';
  stageLabel: string;
  detail: string;
  startedAt: number;
  logText?: string;
}

function summarizeEnvText(raw: string): { count: number; error: string } {
  if (!raw.trim()) return { count: 0, error: '' };
  const keys = new Set<string>();
  const lines = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t || t.startsWith('#')) continue;
    const body = t.startsWith('export ') ? t.slice(7).trim() : t;
    const eq = body.indexOf('=');
    if (eq <= 0) return { count: keys.size, error: `Line ${i + 1}: expected KEY=VALUE` };
    const k = body.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(k)) {
      return { count: keys.size, error: `Line ${i + 1}: invalid key "${k}"` };
    }
    keys.add(k);
  }
  return { count: keys.size, error: '' };
}

function formatElapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function estimateBuildProgress(
  stageRaw: string | undefined,
  log: string | undefined
): { percent: number; stageKey: 'extract' | 'build' | 'live'; stageLabel: string; detail: string } {
  const stage = (stageRaw || 'starting').toLowerCase();
  const text = log || '';

  if (stage === 'done') {
    return { percent: 100, stageKey: 'live', stageLabel: 'Live & Running', detail: 'Container updated and verified.' };
  }
  if (stage === 'restarting' || stage === 'starting_container') {
    return { percent: 92, stageKey: 'live', stageLabel: 'Starting Container', detail: 'Switching traffic to updated app...' };
  }
  if (stage === 'starting' && text.includes('==> Starting container')) {
    return { percent: 92, stageKey: 'live', stageLabel: 'Starting Container', detail: 'Launching Docker container...' };
  }
  if (stage === 'building') {
    let pct = 52;
    let detail = 'Building Docker image & compiling app...';
    const layerMatches = Array.from(text.matchAll(/\[(?:[^\]]*?\s)?(\d+)\/(\d+)\]/g));
    if (layerMatches.length > 0) {
      const last = layerMatches[layerMatches.length - 1];
      const cur = Number(last[1]);
      const tot = Number(last[2]);
      if (tot > 0 && cur >= 0 && cur <= tot) {
        pct = Math.max(pct, Math.min(86, Math.round(45 + (cur / tot) * 40)));
        detail = `Docker build step ${cur}/${tot}...`;
      }
    }
    if (/exporting to image|writing image sha256|naming to docker\.io/i.test(text)) {
      pct = Math.max(pct, 88);
      detail = 'Finalizing Docker image layers...';
    } else if (/Compiled successfully|Generating static pages/i.test(text)) {
      pct = Math.max(pct, 82);
      detail = 'Production bundle compiled — finalizing...';
    } else if (/npm ci|npm install|pip install/i.test(text) && pct < 62) {
      pct = 62;
      detail = 'Installing runtime dependencies inside container...';
    }
    return { percent: pct, stageKey: 'build', stageLabel: 'Building on Ubuntu', detail };
  }
  if (stage === 'installing') {
    return { percent: 44, stageKey: 'build', stageLabel: 'Installing Dependencies', detail: 'Installing packages on Ubuntu...' };
  }
  if (stage === 'detecting' || stage === 'checking_vpn' || stage === 'git_pull') {
    return {
      percent: 32,
      stageKey: 'extract',
      stageLabel:
        stage === 'checking_vpn'
          ? 'Verifying VPN Gateway'
          : stage === 'git_pull'
            ? 'Pulling Git Changes'
            : 'Auto-Detecting Stack',
      detail: 'Preparing runtime & build plan...',
    };
  }
  if (stage === 'extracting') {
    return {
      percent: 18,
      stageKey: 'extract',
      stageLabel: 'Extracting Source ZIP',
      detail: 'Unpacking source files (skipping node_modules/.next)...',
    };
  }
  return { percent: 10, stageKey: 'extract', stageLabel: 'Starting Build Job', detail: 'Connected to Ubuntu Host Agent...' };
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
  const [newEnvText, setNewEnvText] = useState('');
  const [newAppZip, setNewAppZip] = useState<File | null>(null);
  const [newAppScan, setNewAppScan] = useState<ZipInspectionResult | null>(null);
  const [redeployFiles, setRedeployFiles] = useState<Record<string, File | null>>({});

  const [envModal, setEnvModal] = useState<{
    app: DeployedAdminAppLive;
    text: string;
    loading: boolean;
    saving: boolean;
    masked: boolean;
    error: string;
  } | null>(null);

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);
  const [activeTask, setActiveTask] = useState<ActiveTaskProgress | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [outputModal, setOutputModal] = useState<{
    title: string;
    text: string;
    live?: boolean;
    stage?: string;
    status?: 'running' | 'done' | 'failed';
    percent?: number;
    stageLabel?: string;
    detail?: string;
  } | null>(null);
  const logPreRef = useRef<HTMLPreElement | null>(null);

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

  // Tick elapsed timer while an upload or build is active
  useEffect(() => {
    if (!activeTask || (activeTask.phase !== 'uploading' && activeTask.phase !== 'building')) {
      return;
    }
    setElapsedSec(Math.floor((Date.now() - activeTask.startedAt) / 1000));
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - activeTask.startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeTask?.phase, activeTask?.startedAt]);

  // Auto-scroll live build terminal to bottom as logs stream in
  useEffect(() => {
    if (outputModal?.live && logPreRef.current) {
      logPreRef.current.scrollTop = logPreRef.current.scrollHeight;
    }
  }, [outputModal?.text, outputModal?.live]);

  const readApiJson = async (res: Response): Promise<Record<string, unknown> | null> => {
    const raw = await res.text().catch(() => '');
    if (!raw) {
      return res.ok
        ? null
        : { success: false, error: `Server returned empty HTTP ${res.status} response.` };
    }
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      const compact = raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 220);
      if (res.status === 413) {
        return {
          success: false,
          error: 'HTTP 413 Payload Too Large — request exceeded host body limit.',
        };
      }
      if (res.status === 504 || res.status === 524) {
        return {
          success: false,
          error: `HTTP ${res.status} Gateway Timeout — build exceeded proxy wait window.`,
        };
      }
      return {
        success: false,
        error: `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}${compact ? `: ${compact}` : ''}`,
      };
    }
  };

  const uploadZipInChunks = async (
    file: File,
    taskTitle = 'Uploading ZIP'
  ): Promise<{ ok: true; uploadId: string } | { ok: false; error: string }> => {
    const CHUNK_SIZE = 3 * 1024 * 1024; // 3 MB raw binary chunk (fits safely under Vercel's 4.5 MB limit)
    const MAX_BYTES = 500 * 1024 * 1024; // 500 MB staged directly on Ubuntu's 70 GB SSD
    const CONCURRENCY = 3;
    if (file.size <= 0 || file.size > MAX_BYTES) {
      return { ok: false, error: 'ZIP file must be between 1 byte and 500 MB.' };
    }
    const rand = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    const uploadId = `adm_${rand}`.slice(0, 48);
    const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
    const totalMb = (file.size / (1024 * 1024)).toFixed(1);
    const startedAt = Date.now();

    let nextIndex = 0;
    let uploadedBytes = 0;
    let completedChunks = 0;
    let firstError: string | null = null;

    setActiveTask({
      title: taskTitle,
      phase: 'uploading',
      percent: 0,
      stageKey: 'upload',
      stageLabel: 'Uploading Archive to Ubuntu SSD',
      detail: `0.0 / ${totalMb} MB (chunk 0/${totalChunks})`,
      startedAt,
    });

    const uploadSingleChunk = async (i: number): Promise<void> => {
      const start = i * CHUNK_SIZE;
      const end = Math.min(file.size, start + CHUNK_SIZE);
      const blob = file.slice(start, end);

      for (let attempt = 0; attempt < 3; attempt++) {
        if (firstError) return;
        try {
          const form = new FormData();
          form.append('mode', 'upload_chunk');
          form.append('uploadId', uploadId);
          form.append('chunkIndex', String(i));
          form.append('totalChunks', String(totalChunks));
          form.append('chunk', blob, `${file.name}.part${i}`);

          const res = await fetch('/api/admin/apps', { method: 'POST', body: form });
          const data = await readApiJson(res);
          if (res.ok && data?.success) {
            uploadedBytes += blob.size;
            completedChunks += 1;
            const pct = Math.min(100, Math.round((uploadedBytes / file.size) * 100));
            const doneMb = (uploadedBytes / (1024 * 1024)).toFixed(1);
            setUploadProgress(
              totalChunks > 1
                ? `Uploading ${pct}% (${doneMb}/${totalMb} MB)...`
                : 'Uploading ZIP...'
            );
            setActiveTask({
              title: taskTitle,
              phase: 'uploading',
              percent: pct,
              stageKey: 'upload',
              stageLabel: 'Uploading Archive to Ubuntu SSD',
              detail: `${doneMb} / ${totalMb} MB (chunk ${completedChunks}/${totalChunks})`,
              startedAt,
            });
            return;
          }

          // Don't retry deterministic 4xx errors (e.g. 401/403/404 upgrade required)
          if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
            firstError =
              typeof data?.error === 'string'
                ? data.error
                : `Upload failed on chunk ${i + 1}/${totalChunks} (HTTP ${res.status}).`;
            return;
          }

          if (attempt === 2) {
            firstError =
              typeof data?.error === 'string'
                ? data.error
                : `Upload failed on chunk ${i + 1}/${totalChunks} (HTTP ${res.status}).`;
            return;
          }
        } catch {
          if (attempt === 2) {
            firstError = `Network error uploading chunk ${i + 1}/${totalChunks}.`;
            return;
          }
        }
        await new Promise(r => setTimeout(r, 800 * (attempt + 1)));
      }
    };

    setUploadProgress(
      totalChunks > 1 ? `Uploading 0% (0.0/${totalMb} MB)...` : 'Uploading ZIP...'
    );

    const workerCount = Math.min(CONCURRENCY, totalChunks);
    const workers = Array.from({ length: workerCount }, async () => {
      while (!firstError) {
        const idx = nextIndex++;
        if (idx >= totalChunks) break;
        await uploadSingleChunk(idx);
      }
    });
    await Promise.all(workers);

    setUploadProgress(null);
    if (firstError) {
      setActiveTask(prev =>
        prev
          ? {
              ...prev,
              phase: 'failed',
              stageLabel: 'Upload Failed',
              detail: firstError || 'Upload interrupted.',
            }
          : null
      );
      return { ok: false, error: firstError };
    }
    return { ok: true, uploadId };
  };

  const pollBuildJob = async (
    jobId: string,
    title: string
  ): Promise<{ ok: boolean; message?: string; error?: string }> => {
    const startedAt = Date.now();
    const initialEst = estimateBuildProgress('starting', '');
    setActiveTask({
      title,
      phase: 'building',
      percent: initialEst.percent,
      stageKey: initialEst.stageKey,
      stageLabel: initialEst.stageLabel,
      detail: initialEst.detail,
      startedAt,
      logText: 'Connected to Ubuntu build runner — streaming live output...\n',
    });
    setOutputModal({
      title,
      text: 'Connected to Ubuntu build runner — streaming live output...\n',
      live: true,
      stage: 'starting',
      status: 'running',
      percent: initialEst.percent,
      stageLabel: initialEst.stageLabel,
      detail: initialEst.detail,
    });

    const maxAttempts = 360; // up to 12 minutes @ 2s interval
    let transientErrors = 0;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      await new Promise(r => setTimeout(r, attempt === 0 ? 900 : 2000));
      try {
        const res = await fetch(`/api/admin/apps?jobId=${encodeURIComponent(jobId)}`, {
          cache: 'no-store',
        });
        const data = await readApiJson(res);
        if (!res.ok || !data?.success || !data.job || typeof data.job !== 'object') {
          transientErrors++;
          if (transientErrors >= 5 || res.status === 404 || res.status === 401) {
            const errMsg =
              typeof data?.error === 'string'
                ? data.error
                : `Lost connection to build job (HTTP ${res.status}).`;
            setOutputModal(prev =>
              prev ? { ...prev, live: false, status: 'failed', stage: 'failed', detail: errMsg } : null
            );
            setActiveTask(prev =>
              prev ? { ...prev, phase: 'failed', stageLabel: 'Build Disconnected', detail: errMsg } : null
            );
            return { ok: false, error: errMsg };
          }
          continue;
        }
        transientErrors = 0;
        const job = data.job as {
          status: 'running' | 'done' | 'failed';
          stage?: string;
          message?: string;
          error?: string;
          log?: string;
        };

        const est = estimateBuildProgress(job.status === 'done' ? 'done' : job.stage, job.log);
        const logText = job.log || 'Build running on Ubuntu...';

        setActiveTask(prev => ({
          title,
          phase: job.status === 'done' ? 'done' : job.status === 'failed' ? 'failed' : 'building',
          percent: job.status === 'done' ? 100 : job.status === 'failed' ? prev?.percent || est.percent : Math.max(prev?.phase === 'building' ? prev.percent : 0, est.percent),
          stageKey: job.status === 'done' ? 'live' : est.stageKey,
          stageLabel:
            job.status === 'done'
              ? 'Build Completed'
              : job.status === 'failed'
                ? 'Build Failed'
                : est.stageLabel,
          detail:
            job.status === 'done'
              ? job.message || 'App rebuilt & restarted!'
              : job.status === 'failed'
                ? job.error || 'Build failed — inspect logs.'
                : est.detail,
          startedAt: prev?.startedAt || startedAt,
          logText,
        }));

        setOutputModal(prev =>
          prev
            ? {
                title,
                text: logText,
                live: job.status === 'running',
                stage: job.stage || job.status,
                status: job.status,
                percent:
                  job.status === 'done'
                    ? 100
                    : job.status === 'failed'
                      ? prev.percent || est.percent
                      : Math.max(prev.percent || 0, est.percent),
                stageLabel:
                  job.status === 'done'
                    ? 'Build Completed'
                    : job.status === 'failed'
                      ? 'Build Failed'
                      : est.stageLabel,
                detail:
                  job.status === 'done'
                    ? job.message || 'App rebuilt & restarted!'
                    : job.status === 'failed'
                      ? job.error || 'Build failed'
                      : est.detail,
              }
            : null
        );

        if (job.status === 'done') {
          return { ok: true, message: job.message || `${title} completed!` };
        }
        if (job.status === 'failed') {
          return { ok: false, error: job.error || `${title} failed.` };
        }
      } catch {
        transientErrors++;
        if (transientErrors >= 5) {
          setOutputModal(prev =>
            prev ? { ...prev, live: false, status: 'failed', stage: 'failed' } : null
          );
          setActiveTask(prev =>
            prev
              ? {
                  ...prev,
                  phase: 'failed',
                  stageLabel: 'Polling Error',
                  detail: 'Network error polling Ubuntu build progress.',
                }
              : null
          );
          return { ok: false, error: 'Network error polling Ubuntu build progress.' };
        }
      }
    }

    setOutputModal(prev =>
      prev ? { ...prev, live: false, status: 'failed', stage: 'timeout' } : null
    );
    setActiveTask(prev =>
      prev
        ? {
            ...prev,
            phase: 'failed',
            stageLabel: 'Timed Out',
            detail: 'Build still running after 12 minutes — check container logs.',
          }
        : null
    );
    return { ok: false, error: 'Build job still running after 12 minutes — check container logs.' };
  };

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
      const data = await readApiJson(res);
      if (!res.ok || !data?.success) {
        setFeedback({
          type: 'err',
          text: typeof data?.error === 'string' ? data.error : 'Action failed.',
        });
        if (typeof data?.output === 'string' && data.output) {
          setOutputModal({
            title: opts?.modalTitle || 'Error Output',
            text: data.output,
            status: 'failed',
          });
        }
      } else if (data.async && typeof data.jobId === 'string') {
        const result = await pollBuildJob(data.jobId, opts?.modalTitle || 'Ubuntu Build Output');
        if (result.ok) {
          setFeedback({ type: 'ok', text: result.message || 'Build completed!' });
        } else {
          setFeedback({ type: 'err', text: result.error || 'Build failed.' });
        }
        await loadApps(true);
      } else {
        if (typeof data.logs === 'string') {
          setOutputModal({
            title: opts?.modalTitle || 'Live Logs',
            text: data.logs || '(No log lines returned)',
          });
        } else if (typeof data.exitIp === 'string') {
          const geo = data.geo as GeoIpBadge | undefined;
          const loc = geo?.locationLabel
            ? ` — ${geo.locationLabel}${geo.isp ? ` · ${geo.isp}` : ''}`
            : '';
          setFeedback({
            type: 'ok',
            text: `Verified live egress for ${String(data.containerName || '')}: ${data.exitIp}${loc}`,
          });
        } else {
          setFeedback({
            type: 'ok',
            text: typeof data.message === 'string' ? data.message : 'Action completed.',
          });
          if (typeof data.output === 'string' && data.output) {
            setOutputModal({
              title: opts?.modalTitle || 'Build Output',
              text: data.output,
              status: 'done',
            });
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
    const envCheck = summarizeEnvText(newEnvText);
    if (envCheck.error) {
      setFeedback({ type: 'err', text: `Invalid .env: ${envCheck.error}` });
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
      const appName = newAppName.trim() || newAppZip.name.replace(/\.zip$/i, '');
      const uploaded = await uploadZipInChunks(newAppZip, `Deploy ${appName}`);
      if (!uploaded.ok) {
        setFeedback({ type: 'err', text: uploaded.error });
        return;
      }

      const isIsolatedVpn = newVpnProfile === '__isolated__';
      const res = await fetch('/api/admin/apps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: 'new_custom',
          action: 'start_custom_deploy',
          uploadId: uploaded.uploadId,
          fileName: newAppZip.name,
          name: appName,
          hostname: fullHostname,
          vpnProfile: isIsolatedVpn ? '' : newVpnProfile,
          vpnContainer: isIsolatedVpn,
          ...(newEnvText.trim() ? { envText: newEnvText } : {}),
        }),
      });
      const data = await readApiJson(res);
      if (!res.ok || !data?.success || typeof data.jobId !== 'string') {
        setFeedback({
          type: 'err',
          text: typeof data?.error === 'string' ? data.error : 'Could not start Admin app deploy.',
        });
        return;
      }

      const result = await pollBuildJob(data.jobId, `Deploy ${appName}`);
      if (result.ok) {
        setFeedback({ type: 'ok', text: result.message || `Deployed "${appName}"!` });
        setNewAppName('');
        setNewSubdomain('');
        setNewVpnProfile('');
        setNewEnvText('');
        setNewAppZip(null);
        setNewAppScan(null);
        setShowDeployForm(false);
      } else {
        setFeedback({ type: 'err', text: result.error || `Failed deploying "${appName}".` });
      }
      await loadApps(true);
    } catch {
      setFeedback({ type: 'err', text: 'Network error deploying Admin app.' });
    } finally {
      setUploadProgress(null);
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
      const uploaded = await uploadZipInChunks(file, `Update ${app.name}`);
      if (!uploaded.ok) {
        setFeedback({ type: 'err', text: uploaded.error });
        return;
      }

      const res = await fetch('/api/admin/apps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: 'custom',
          action: 'start_custom_deploy',
          uploadId: uploaded.uploadId,
          fileName: file.name,
          deployedAppId: app.id,
          name: app.name,
          slug: app.slug,
          hostname: app.hostname || '',
          vpnProfile: app.vpnProfile || '',
        }),
      });
      const data = await readApiJson(res);
      if (!res.ok || !data?.success || typeof data.jobId !== 'string') {
        setFeedback({
          type: 'err',
          text:
            typeof data?.error === 'string' ? data.error : `Failed to start update for ${app.name}.`,
        });
        return;
      }

      const result = await pollBuildJob(data.jobId, `Update ${app.name}`);
      if (result.ok) {
        setFeedback({ type: 'ok', text: result.message || `Updated "${app.name}"!` });
        setRedeployFiles(prev => ({ ...prev, [app.id]: null }));
      } else {
        setFeedback({ type: 'err', text: result.error || `Failed to update ${app.name}.` });
      }
      await loadApps(true);
    } catch {
      setFeedback({ type: 'err', text: `Network error updating ${app.name}.` });
    } finally {
      setUploadProgress(null);
      setBusyKey(null);
    }
  };

  const openEnvModal = async (app: DeployedAdminAppLive) => {
    setEnvModal({ app, text: '', loading: true, saving: false, masked: true, error: '' });
    try {
      const res = await fetch('/api/admin/apps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: 'custom',
          action: 'get_env',
          containerName: app.containerName,
        }),
      });
      const data = await readApiJson(res);
      if (!res.ok || !data?.success) {
        setEnvModal(prev =>
          prev
            ? {
                ...prev,
                loading: false,
                error: typeof data?.error === 'string' ? data.error : 'Could not load .env from Ubuntu host.',
              }
            : null
        );
        return;
      }
      setEnvModal(prev =>
        prev
          ? {
              ...prev,
              loading: false,
              text: typeof data.envText === 'string' ? data.envText : '',
            }
          : null
      );
    } catch {
      setEnvModal(prev =>
        prev ? { ...prev, loading: false, error: 'Network error loading .env.' } : null
      );
    }
  };

  const handleSaveEnvModal = async () => {
    if (!envModal) return;
    const check = summarizeEnvText(envModal.text);
    if (check.error) {
      setEnvModal(prev => (prev ? { ...prev, error: check.error } : null));
      return;
    }
    setEnvModal(prev => (prev ? { ...prev, saving: true, error: '' } : null));
    try {
      const res = await fetch('/api/admin/apps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: 'custom',
          action: 'set_env',
          containerName: envModal.app.containerName,
          deployedAppId: envModal.app.id,
          envText: envModal.text,
        }),
      });
      const data = await readApiJson(res);
      if (!res.ok || !data?.success) {
        setEnvModal(prev =>
          prev
            ? {
                ...prev,
                saving: false,
                error: typeof data?.error === 'string' ? data.error : 'Failed saving .env variables.',
              }
            : null
        );
        return;
      }
      setFeedback({
        type: 'ok',
        text:
          typeof data.message === 'string'
            ? data.message
            : `Updated .env for ${envModal.app.name}.`,
      });
      setEnvModal(null);
      await loadApps(true);
    } catch {
      setEnvModal(prev =>
        prev ? { ...prev, saving: false, error: 'Network error saving .env.' } : null
      );
    }
  };

  const handleZipUpdate = async (appId: 'kopi' | 'mailbox-scanner', file: File | null) => {
    if (!file) return;
    if (
      !confirm(
        `Upload "${file.name}" (${(file.size / (1024 * 1024)).toFixed(2)} MB) to update ${appId}? Existing .env files, data/, logs/, and backups/ are preserved automatically, then the app will rebuild and restart.`
      )
    ) {
      return;
    }

    setBusyKey(`${appId}-zip`);
    setFeedback(null);
    try {
      const uploaded = await uploadZipInChunks(file, `Update ${appId}`);
      if (!uploaded.ok) {
        setFeedback({ type: 'err', text: uploaded.error });
        return;
      }

      const res = await fetch('/api/admin/apps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId,
          action: 'start_zip_update',
          uploadId: uploaded.uploadId,
          fileName: file.name,
        }),
      });
      const data = await readApiJson(res);
      if (!res.ok || !data?.success || typeof data.jobId !== 'string') {
        setFeedback({
          type: 'err',
          text: typeof data?.error === 'string' ? data.error : `Failed to update ${appId}.`,
        });
        return;
      }

      const result = await pollBuildJob(data.jobId, `${appId} Build & Update`);
      if (result.ok) {
        setFeedback({ type: 'ok', text: result.message || `${appId} updated & restarted!` });
        if (appId === 'kopi') setKopiZip(null);
        else setMailboxZip(null);
      } else {
        setFeedback({ type: 'err', text: result.error || `Failed to update ${appId}.` });
      }
      await loadApps(true);
    } catch {
      setFeedback({ type: 'err', text: `Network error uploading update for ${appId}.` });
    } finally {
      setUploadProgress(null);
      setBusyKey(null);
    }
  };

  if (loading) {
    return (
      <LoadingScreen
        variant="inline"
        label="Loading My Server Apps..."
        detail="Querying Ubuntu Host Agent & Docker"
      />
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

      {/* Live Upload & Build Progress Bar Card */}
      {activeTask ? (
        <div
          className={`rounded-2xl border p-4 space-y-3 transition-colors ${
            activeTask.phase === 'done'
              ? 'border-emerald-500/35 bg-emerald-500/[0.08]'
              : activeTask.phase === 'failed'
                ? 'border-rose-500/35 bg-rose-500/[0.08]'
                : 'border-amber-400/35 bg-zinc-900/90'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                  activeTask.phase === 'done'
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : activeTask.phase === 'failed'
                      ? 'bg-rose-500/20 text-rose-300'
                      : 'bg-amber-400/20 text-amber-300'
                }`}
              >
                {activeTask.phase === 'uploading' || activeTask.phase === 'building' ? (
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-300" />
                ) : null}
                <span>
                  {activeTask.phase === 'uploading'
                    ? 'Uploading'
                    : activeTask.phase === 'building'
                      ? 'Building'
                      : activeTask.phase === 'done'
                        ? 'Complete'
                        : 'Failed'}
                </span>
              </span>
              <span className="text-xs font-bold text-zinc-100">{activeTask.title}</span>
              <span className="text-[11px] text-zinc-400">· {activeTask.stageLabel}</span>
            </div>

            <div className="flex items-center gap-2.5">
              <span className="font-mono-code text-xs font-bold text-amber-300">
                {activeTask.percent}%
              </span>
              <span className="font-mono-code text-[11px] text-zinc-400">
                {formatElapsed(elapsedSec)}
              </span>
              {activeTask.logText ? (
                <button
                  type="button"
                  onClick={() =>
                    setOutputModal({
                      title: activeTask.title,
                      text: activeTask.logText || '',
                      live: activeTask.phase === 'building',
                      status:
                        activeTask.phase === 'done'
                          ? 'done'
                          : activeTask.phase === 'failed'
                            ? 'failed'
                            : 'running',
                      percent: activeTask.percent,
                      stageLabel: activeTask.stageLabel,
                      detail: activeTask.detail,
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-zinc-950 px-2.5 py-1 text-[11px] font-semibold text-zinc-200 hover:border-amber-400/50 cursor-pointer"
                >
                  <Terminal className="h-3 w-3 text-amber-300" />
                  <span>Live Logs</span>
                </button>
              ) : null}
              {activeTask.phase === 'done' || activeTask.phase === 'failed' ? (
                <button
                  type="button"
                  onClick={() => setActiveTask(null)}
                  className="rounded-lg p-1 text-zinc-400 hover:bg-white/10 hover:text-zinc-100 cursor-pointer"
                  title="Dismiss"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
          </div>

          {/* Animated Progress Track */}
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-zinc-950/90 ring-1 ring-white/10">
            <div
              className={`h-full rounded-full transition-all duration-500 ease-out ${
                activeTask.phase === 'done'
                  ? 'bg-emerald-400'
                  : activeTask.phase === 'failed'
                    ? 'bg-rose-500'
                    : 'bg-gradient-to-r from-amber-400 via-amber-300 to-emerald-400 animate-pulse'
              }`}
              style={{ width: `${Math.max(activeTask.phase === 'uploading' && activeTask.percent === 0 ? 3 : activeTask.percent, 3)}%` }}
            />
          </div>

          {/* 4-Step Pipeline + Detail Line */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-2 font-mono-code text-[10px]">
              {(
                [
                  { key: 'upload', label: '1. Upload' },
                  { key: 'extract', label: '2. Extract' },
                  { key: 'build', label: '3. Build' },
                  { key: 'live', label: '4. Live' },
                ] as const
              ).map((step, idx) => {
                const order = { upload: 0, extract: 1, build: 2, live: 3 };
                const curIdx = activeTask.phase === 'done' ? 4 : order[activeTask.stageKey];
                const isDone = idx < curIdx;
                const isCurrent = idx === curIdx && activeTask.phase !== 'done';
                return (
                  <span
                    key={step.key}
                    className={`rounded-md px-2 py-0.5 ${
                      isDone
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : isCurrent
                          ? activeTask.phase === 'failed'
                            ? 'bg-rose-500/20 font-semibold text-rose-300'
                            : 'bg-amber-400/20 font-semibold text-amber-300'
                          : 'bg-white/[0.04] text-zinc-500'
                    }`}
                  >
                    {isDone ? '✓ ' : ''}
                    {step.label}
                  </span>
                );
              })}
            </div>
            <span className="font-mono-code text-[11px] text-zinc-300">{activeTask.detail}</span>
          </div>
        </div>
      ) : null}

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
                    <option value="">Direct Host (Cloudflare HTTPS — auto-detects VPN Dockerfile)</option>
                    <option value="__isolated__">Isolated VPN Container (NET_ADMIN + /dev/net/tun + HTTPS)</option>
                    {availableTenantVpns.map(v => (
                      <option key={v} value={v}>
                        Shared VPN Sidecar: expressvpn-{v}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Optional .env Variables for New App */}
              <div className="rounded-xl border border-white/10 bg-zinc-950/70 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-300">
                    <KeyRound className="h-3.5 w-3.5 text-amber-300" />
                    <span>Environment Variables (.env, optional — stored 0600 on host)</span>
                  </label>
                  <div className="flex items-center gap-2">
                    {(() => {
                      const info = summarizeEnvText(newEnvText);
                      if (info.error) {
                        return <span className="text-[10px] text-rose-400">{info.error}</span>;
                      }
                      if (info.count > 0) {
                        return (
                          <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono-code text-[10px] text-emerald-300">
                            {info.count} var{info.count === 1 ? '' : 's'} ready
                          </span>
                        );
                      }
                      return null;
                    })()}
                    <label className="rounded-lg border border-white/10 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-zinc-200 hover:border-amber-400/50 cursor-pointer">
                      Load .env file
                      <input
                        type="file"
                        accept=".env,.txt,text/plain"
                        className="hidden"
                        onChange={async e => {
                          const f = e.target.files?.[0];
                          if (!f) return;
                          const txt = await f.text();
                          setNewEnvText(txt);
                          e.target.value = '';
                        }}
                      />
                    </label>
                  </div>
                </div>
                <textarea
                  value={newEnvText}
                  onChange={e => setNewEnvText(e.target.value)}
                  rows={4}
                  spellCheck={false}
                  placeholder={'WEB_PIN=26062026\nGOOGLE_CLIENT_ID=...\nGOOGLE_CLIENT_SECRET=...\nPUBLIC_BASE_URL=https://app.example.com'}
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 font-mono-code text-[11px] text-zinc-100 placeholder:text-zinc-600 outline-none focus:border-amber-400/60"
                />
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
                        if (f.size <= 60 * 1024 * 1024) {
                          const buf = new Uint8Array(await f.arrayBuffer());
                          const scan = await inspectZipWithBuildPlan(buf);
                          setNewAppScan(scan);
                        }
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
                  <span>
                    {busyKey === 'deploy-new-admin'
                      ? uploadProgress || 'Building & Deploying...'
                      : 'Deploy Admin App'}
                  </span>
                </button>
              </div>

              {newAppZip && !newAppScan && newAppZip.size > 60 * 1024 * 1024 ? (
                <p className="text-[11px] text-amber-300">
                  Large ZIP ({(newAppZip.size / (1024 * 1024)).toFixed(1)} MB — max 500 MB): Ubuntu will
                  stream chunks directly to disk, auto-skip <code>node_modules/</code> &amp;{' '}
                  <code>.next/</code>, and auto-detect your framework &amp; runtime.
                </p>
              ) : null}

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
                        {(app.envCount ?? 0) > 0 ? (
                          <span className="font-mono-code inline-flex items-center gap-1 rounded bg-amber-400/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                            <KeyRound className="h-2.5 w-2.5" />
                            {app.envCount} env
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
                        onClick={() => void openEnvModal(app)}
                        className="inline-flex items-center gap-1 rounded-xl border border-amber-400/30 bg-amber-400/10 px-2.5 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-400/20 cursor-pointer"
                      >
                        <KeyRound className="h-3 w-3" />
                        <span>Env</span>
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
                      <span className="text-[11px] font-medium text-zinc-300">
                        Update ZIP <span className="text-zinc-500 font-normal">(.env &amp; /data preserved)</span>:
                      </span>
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
                      {busyKey === `redeploy-${app.id}`
                        ? uploadProgress || 'Rebuilding...'
                        : 'Upload & Rebuild'}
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
                  {busyKey === 'kopi-zip'
                    ? uploadProgress || 'Building & Updating...'
                    : 'Upload ZIP & Update'}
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
                  ? uploadProgress || 'Building Image...'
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

      {/* Output / Live Build Console Modal (High-contrast dark terminal in both Light and Dark mode) */}
      {outputModal ? (
        <div
          data-modal-open="true"
          data-live-console={outputModal.live ? 'true' : undefined}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        >
          <div className="w-full max-w-3xl overflow-hidden rounded-2xl border border-white/15 bg-[#0c0d10] shadow-2xl">
            <div className="flex items-center justify-between border-b border-white/10 bg-[#14161b] px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <Terminal className="h-4 w-4 text-[#fbbf24]" />
                <h4 className="text-xs font-bold text-[#f5f5f7]">{outputModal.title}</h4>
                {outputModal.status === 'running' ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-[#fbbf24]/15 px-2 py-0.5 text-[10px] font-semibold text-[#fbbf24]">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#fbbf24]" />
                    <span>{outputModal.stage ? `Live · ${outputModal.stage}` : 'Building...'}</span>
                  </span>
                ) : outputModal.status === 'done' ? (
                  <span className="rounded-full bg-[#10b981]/20 px-2 py-0.5 text-[10px] font-semibold text-[#34d399]">
                    Completed
                  </span>
                ) : outputModal.status === 'failed' ? (
                  <span className="rounded-full bg-[#f43f5e]/20 px-2 py-0.5 text-[10px] font-semibold text-[#fb7185]">
                    Failed
                  </span>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => setOutputModal(null)}
                className="rounded-lg p-1 text-[#9ca3af] hover:bg-white/10 hover:text-[#ffffff] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {typeof outputModal.percent === 'number' ? (
              <div className="border-b border-white/10 bg-[#101217] px-4 py-2.5 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="font-semibold text-[#f5f5f7]">
                    {outputModal.stageLabel || 'Building...'}
                    {outputModal.detail ? (
                      <span className="ml-2 font-normal text-[#9ca3af]">{outputModal.detail}</span>
                    ) : null}
                  </span>
                  <span className="font-mono-code font-bold text-[#fbbf24]">
                    {outputModal.percent}% · {formatElapsed(elapsedSec)}
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-[#1f232c]">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ease-out ${
                      outputModal.status === 'done'
                        ? 'bg-[#34d399]'
                        : outputModal.status === 'failed'
                          ? 'bg-[#fb7185]'
                          : 'bg-gradient-to-r from-[#fbbf24] to-[#34d399] animate-pulse'
                    }`}
                    style={{ width: `${Math.max(outputModal.percent, 4)}%` }}
                  />
                </div>
              </div>
            ) : null}
            <pre
              ref={logPreRef}
              className="font-mono-code max-h-[65vh] overflow-auto whitespace-pre-wrap break-words p-4 text-[11px] leading-relaxed text-[#e5e7eb]"
            >
              {outputModal.text}
            </pre>
          </div>
        </div>
      ) : null}

      {/* Live Environment Variables Modal */}
      {envModal ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-2xl overflow-hidden rounded-2xl border border-white/15 bg-[#0c0d10] shadow-2xl">
            <div className="flex items-center justify-between border-b border-white/10 bg-[#14161b] px-4 py-3">
              <div className="flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-[#fbbf24]" />
                <h4 className="text-xs font-bold text-[#f5f5f7]">
                  Environment Variables — {envModal.app.name}
                </h4>
                <span className="font-mono-code text-[10px] text-[#9ca3af]">
                  ({envModal.app.containerName})
                </span>
              </div>
              <button
                type="button"
                disabled={envModal.saving}
                onClick={() => setEnvModal(null)}
                className="rounded-lg p-1 text-[#9ca3af] hover:bg-white/10 hover:text-[#ffffff] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 p-4">
              {envModal.loading ? (
                <div className="py-10 text-center text-xs text-zinc-400">
                  Loading .env from Ubuntu host...
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="text-zinc-400">
                      Stored as <code className="text-zinc-200">0600</code> file on Ubuntu and injected via{' '}
                      <code className="text-zinc-200">--env-file</code>. Saving recreates the container.
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setEnvModal(prev => (prev ? { ...prev, masked: !prev.masked } : null))
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-200 hover:border-amber-400/50 cursor-pointer"
                      >
                        {envModal.masked ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                        <span>{envModal.masked ? 'Reveal' : 'Mask'}</span>
                      </button>
                      <label className="rounded-lg border border-white/10 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-zinc-200 hover:border-amber-400/50 cursor-pointer">
                        Load .env file
                        <input
                          type="file"
                          accept=".env,.txt,text/plain"
                          className="hidden"
                          onChange={async e => {
                            const f = e.target.files?.[0];
                            if (!f) return;
                            const txt = await f.text();
                            setEnvModal(prev => (prev ? { ...prev, text: txt, error: '' } : null));
                            e.target.value = '';
                          }}
                        />
                      </label>
                    </div>
                  </div>

                  {envModal.masked ? (
                    <div className="max-h-72 overflow-auto rounded-xl border border-white/10 bg-zinc-950 p-3 font-mono-code text-[11px] text-zinc-300 space-y-1">
                      {!envModal.text.trim() ? (
                        <div className="text-zinc-500">
                          No environment variables set. Click <strong>Reveal</strong> or <strong>Load .env file</strong> to edit.
                        </div>
                      ) : (
                        envModal.text.split(/\r?\n/).map((ln, idx) => {
                          const t = ln.trim();
                          if (!t || t.startsWith('#')) return null;
                          const eq = t.indexOf('=');
                          if (eq <= 0) return <div key={idx} className="text-rose-400">{t}</div>;
                          const k = t.slice(0, eq);
                          return (
                            <div key={idx} className="flex items-center gap-2">
                              <span className="text-amber-300">{k}</span>
                              <span className="text-zinc-600">=</span>
                              <span className="text-zinc-500">••••••••</span>
                            </div>
                          );
                        })
                      )}
                    </div>
                  ) : (
                    <textarea
                      value={envModal.text}
                      onChange={e =>
                        setEnvModal(prev => (prev ? { ...prev, text: e.target.value, error: '' } : null))
                      }
                      rows={12}
                      spellCheck={false}
                      placeholder={'KEY=VALUE\nANOTHER_KEY=value'}
                      className="w-full rounded-xl border border-white/10 bg-zinc-950 p-3 font-mono-code text-[11px] leading-relaxed text-zinc-100 placeholder:text-zinc-600 outline-none focus:border-amber-400/60"
                    />
                  )}

                  {envModal.error ? (
                    <p className="text-xs text-rose-400">{envModal.error}</p>
                  ) : null}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span className="font-mono-code text-[11px] text-zinc-400">
                      {(() => {
                        const s = summarizeEnvText(envModal.text);
                        return s.error ? s.error : `${s.count} variable${s.count === 1 ? '' : 's'}`;
                      })()}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={envModal.saving}
                        onClick={() => setEnvModal(null)}
                        className="rounded-xl border border-white/10 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-300 hover:text-white cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={envModal.saving || Boolean(summarizeEnvText(envModal.text).error)}
                        onClick={() => void handleSaveEnvModal()}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-45 cursor-pointer"
                      >
                        <Save className="h-3.5 w-3.5" />
                        <span>{envModal.saving ? 'Applying & Restarting...' : 'Save & Restart Container'}</span>
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
