'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useStore } from '@/context/StoreContext';
import { formatPrice, generateNarrationCode, toSafeHttpUrl } from '@/lib/format';
import {
  HOST_CACHE_KEY,
  hostAuthHeaders,
  writeStoredHostToken,
} from '@/lib/host-client';
import {
  HostDomainMode,
  HostEgressMode,
  HostEngine,
  HostingRequest,
  HostingStatus,
  HostPoolDomain,
  HostRuntimeType,
  HostStackType,
  HostUserNotification,
  PublicHostUser,
} from '@/lib/types';
import { inspectZipWithBuildPlan, type ZipInspectionResult } from '@/lib/zip-inspector';
import AccessKeyAuthForm, { NewlyCreatedKeyBanner } from './AccessKeyAuthForm';
import CustomDomainSetup, { type CustomDomainSelection } from './CustomDomainSetup';
import VpnRegionSelect from './VpnRegionSelect';
import GoogleSignInButton from './GoogleSignInButton';
import MotionReveal from './MotionReveal';
import {
  Check,
  Copy,
  CreditCard,
  ExternalLink,
  FileArchive,
  Globe,
  Landmark,
  LogOut,
  RefreshCw,
  Shield,
  UploadCloud,
} from 'lucide-react';
import { SFCheckCircle as CheckCircle2 } from './AppleIcons';

interface BankTransferPublicConfig {
  bankName: string;
  accountName: string;
  accountNumber: string;
  instructions?: string;
}

interface HostingPublicConfig {
  price: number;
  onshorePrice?: number;
  offshorePrice?: number;
  redirectFee?: number;
  vpnAddonFee?: number;
  exclusiveDomainFee?: number;
  customDomainFee?: number;
  platformSubdomainBase?: string;
  currencyCode: string;
  currencySymbol: string;
  badge?: string;
  title?: string;
  subtitle?: string;
  supportedStacksNotice?: string;
  availableVpnCountries?: string[];
  paystackEnabled: boolean;
  bankTransferEnabled?: boolean;
  googleAuthEnabled?: boolean;
  bankTransfer?: BankTransferPublicConfig | null;
}

const DEFAULT_CFG: HostingPublicConfig = {
  price: 50000,
  onshorePrice: 25000,
  offshorePrice: 50000,
  redirectFee: 15000,
  vpnAddonFee: 20000,
  exclusiveDomainFee: 15000,
  customDomainFee: 5000,
  platformSubdomainBase: '0uth.com',
  currencyCode: 'NGN',
  currencySymbol: '₦',
  badge: 'Managed Hosting',
  title: 'Host Your Project ZIP',
  subtitle:
    'Deploy Static, PHP, Node.js, or Python .zip projects on Onshore (Wasmer Edge) or Offshore (Ubuntu) with selectable server locations.',
  supportedStacksNotice:
    'Supports Static, PHP, Node.js / Next.js, and Python with isolated runtimes, HTTPS, and selectable server locations.',
  availableVpnCountries: ['Italy', 'USA', 'UK', 'Germany', 'Netherlands', 'Canada'],
  paystackEnabled: false,
  bankTransferEnabled: false,
  bankTransfer: null,
};

const STACK_OPTIONS: { id: HostStackType; label: string }[] = [
  { id: 'static', label: 'Static HTML' },
  { id: 'nodejs', label: 'Node.js' },
  { id: 'nextjs', label: 'Next.js' },
  { id: 'php', label: 'PHP' },
  { id: 'python', label: 'Python' },
  { id: 'docker', label: 'Docker' },
];

const HOSTING_STATUS_BADGES: Record<
  HostingStatus,
  { label: string; className: string }
> = {
  awaiting_payment: {
    label: 'Awaiting Payment',
    className: 'border-zinc-700 bg-zinc-800/80 text-zinc-300',
  },
  awaiting_upload: {
    label: 'Paid — Ready for ZIP Upload',
    className: 'border-amber-400/35 bg-amber-400/15 text-amber-300',
  },
  submitted: {
    label: 'ZIP Uploaded — Pending',
    className: 'border-sky-400/35 bg-sky-400/15 text-sky-300',
  },
  in_review: {
    label: 'Deploying / In Review',
    className: 'border-indigo-400/35 bg-indigo-400/15 text-indigo-300',
  },
  live: {
    label: 'Live — Link Shared',
    className: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300',
  },
  rejected: {
    label: 'Needs Attention',
    className: 'border-red-500/35 bg-red-500/15 text-red-300',
  },
};

export default function HostSection() {
  const { accountUser, signOutAccount, containerClass, googleAuthEnabled } = useStore();
  const [config, setConfig] = useState<HostingPublicConfig>(DEFAULT_CFG);
  const [user, setUser] = useState<PublicHostUser | null>(null);
  const [requests, setRequests] = useState<HostingRequest[]>([]);
  const [loading, setLoading] = useState(true);

  const [website] = useState('');

  const [deployStep, setDeployStep] = useState<1 | 2>(1);
  const [engine, setEngine] = useState<HostEngine>('offshore');
  const [domainMode, setDomainMode] = useState<HostDomainMode>('platform_subdomain');
  const [poolDomainId, setPoolDomainId] = useState('');
  const [poolDomains, setPoolDomains] = useState<HostPoolDomain[]>([]);
  const [userNotifications, setUserNotifications] = useState<HostUserNotification[]>([]);
  const [preflightInspection, setPreflightInspection] = useState<ZipInspectionResult | null>(null);
  const [htaccessAcknowledged, setHtaccessAcknowledged] = useState(false);

  const [projectName, setProjectName] = useState('');
  const [notes, setNotes] = useState('');
  const [stackType, setStackType] = useState<HostStackType>('nodejs');
  const [runtimeType, setRuntimeType] = useState<HostRuntimeType>('docker');
  const [egressMode, setEgressMode] = useState<HostEgressMode>('direct');
  const [vpnCountry, setVpnCountry] = useState('italy-naples');
  const [customDomain, setCustomDomain] = useState('');
  const [customDomainMeta, setCustomDomainMeta] = useState<CustomDomainSelection>({
    domain: '',
    method: 'cloudflare_connect',
  });
  const [routingDomainId, setRoutingDomainId] = useState<string | null>(null);
  const [includeRedirect, setIncludeRedirect] = useState(false);
  const [payMethod, setPayMethod] = useState<'paystack' | 'bank'>('paystack');
  const [narrationCode, setNarrationCode] = useState('');
  const [copiedNarration, setCopiedNarration] = useState(false);
  const [transferProof, setTransferProof] = useState('');
  const [copiedBankAcc, setCopiedBankAcc] = useState(false);
  const [paying, setPaying] = useState(false);
  const [payMsg, setPayMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    setNarrationCode(prev => prev || generateNarrationCode('HBT'));
  }, []);

  useEffect(() => {
    fetch('/api/host/domain-pool', { headers: hostAuthHeaders(), cache: 'no-store' })
      .then((r) => r.json())
      .then((d) => {
        if (d?.success) {
          setPoolDomains(Array.isArray(d.domains) ? d.domains : []);
          setUserNotifications(Array.isArray(d.notifications) ? d.notifications : []);
        }
      })
      .catch(() => {});
  }, [user?.id]);

  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [deployingId, setDeployingId] = useState<string | null>(null);
  const [uploadProgressMap, setUploadProgressMap] = useState<
    Record<string, { percent: number; label: string }>
  >({});
  const [selectedFiles, setSelectedFiles] = useState<Record<string, File | null>>({});
  const [uploadMsg, setUploadMsg] = useState<
    Record<string, { type: 'ok' | 'err'; text: string }>
  >({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const syncCache = useCallback(
    (nextUser: PublicHostUser | null, nextReqs: HostingRequest[]) => {
      try {
        if (!nextUser) {
          localStorage.removeItem(HOST_CACHE_KEY);
        } else {
          localStorage.setItem(
            HOST_CACHE_KEY,
            JSON.stringify({ user: nextUser, requests: nextReqs })
          );
        }
      } catch {
        // Ignore storage errors
      }
    },
    []
  );

  const loadState = useCallback(async () => {
    try {
      const res = await fetch('/api/host/requests', {
        cache: 'no-store',
        headers: hostAuthHeaders(),
      });
      const data = await res.json();
      if (res.ok && data?.success) {
        if (data.config) {
          setConfig(data.config);
          if (!data.config.paystackEnabled && data.config.bankTransferEnabled) {
            setPayMethod('bank');
          } else if (data.config.paystackEnabled && !data.config.bankTransferEnabled) {
            setPayMethod('paystack');
          }
        }
        const nextUser = data.user || null;
        const nextReqs = Array.isArray(data.requests) ? data.requests : [];
        setUser(nextUser);
        setRequests(nextReqs);
        syncCache(nextUser, nextReqs);
        if (!nextUser) writeStoredHostToken(null);
      }
    } catch {
      // Keep cached display cleanly if offline transiently
    } finally {
      setLoading(false);
    }
  }, [syncCache]);

  // Hydrate cached workspace view immediately, then validate persistent 90-day session cookie
  useEffect(() => {
    try {
      const raw = localStorage.getItem(HOST_CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          user?: PublicHostUser;
          requests?: HostingRequest[];
        };
        if (parsed.user?.id) {
          setUser(parsed.user);
          if (Array.isArray(parsed.requests)) setRequests(parsed.requests);
          setLoading(false);
        }
      }
    } catch {
      // Ignore cache read error
    }
  }, []);

  useEffect(() => {
    void loadState();
  }, [accountUser?.id, loadState]);

  // Refresh hosting workspace when PaystackReturnHandler confirms a hosting payment
  useEffect(() => {
    const onHostUpdated = () => {
      setPayMsg({
        type: 'ok',
        text: 'Payment confirmed! Upload your project .zip folder below.',
      });
      void loadState();
    };
    window.addEventListener('ish:host-updated', onHostUpdated);
    return () => window.removeEventListener('ish:host-updated', onHostUpdated);
  }, [loadState]);

  // Light poll when awaiting payment verification or admin review / link share
  useEffect(() => {
    if (!user) return;
    const hasActive = requests.some(
      r =>
        r.hostingStatus === 'submitted' ||
        r.hostingStatus === 'in_review' ||
        (r.hostingStatus === 'awaiting_payment' && r.paymentMethod === 'Bank Transfer')
    );
    if (!hasActive) return;

    const timer = window.setInterval(() => {
      void loadState();
    }, 15000);
    return () => window.clearInterval(timer);
  }, [user, requests, loadState]);

  const handleLogout = async () => {
    await signOutAccount();
    setUser(null);
    setRequests([]);
    setPayMsg(null);
    syncCache(null, []);
  };

  const handleCopyBankAccount = async () => {
    const acct = config.bankTransfer?.accountNumber;
    if (!acct) return;
    try {
      await navigator.clipboard.writeText(acct);
      setCopiedBankAcc(true);
      window.setTimeout(() => setCopiedBankAcc(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleCopyNarrationCode = async () => {
    if (!narrationCode) return;
    try {
      await navigator.clipboard.writeText(narrationCode);
      setCopiedNarration(true);
      window.setTimeout(() => setCopiedNarration(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handlePayToHost = async (e: React.FormEvent) => {
    e.preventDefault();
    const methodReady =
      payMethod === 'paystack' ? config.paystackEnabled : Boolean(config.bankTransferEnabled);
    if (!methodReady) return;
    if (!projectName.trim()) {
      setDeployStep(1);
      setPayMsg({ type: 'err', text: 'Please enter a project name first.' });
      return;
    }
    if (
      engine === 'onshore' &&
      preflightInspection?.htaccessReport.found &&
      !htaccessAcknowledged
    ) {
      setDeployStep(1);
      setPayMsg({
        type: 'err',
        text: 'Your ZIP contains .htaccess. Switch to Offshore or check "Proceed on Onshore anyway" first.',
      });
      return;
    }
    if (domainMode === 'pool_domain' && !poolDomainId) {
      setDeployStep(2);
      setPayMsg({ type: 'err', text: 'Please select a domain from the Domain Pool.' });
      return;
    }
    if (domainMode === 'custom_domain' && !customDomain.trim()) {
      setDeployStep(2);
      setPayMsg({ type: 'err', text: 'Please enter your custom domain (e.g. app.yourdomain.com).' });
      return;
    }

    if (payMethod === 'bank') {
      const codeToSend = narrationCode || generateNarrationCode('HBT');
      setPaying(true);
      setPayMsg(null);
      try {
        const res = await fetch('/api/host/bank', {
          method: 'POST',
          headers: hostAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            projectName: projectName.trim(),
            notes: notes.trim(),
            includeRedirect,
            stackType,
            engine,
            runtimeType: engine === 'offshore' ? runtimeType : 'docker',
            egressMode: engine === 'offshore' && runtimeType === 'docker' ? egressMode : 'direct',
            vpnCountry: engine === 'offshore' && runtimeType === 'docker' && egressMode === 'vpn' ? vpnCountry : '',
            domainMode,
            poolDomainId: domainMode === 'pool_domain' ? poolDomainId : '',
            ...(preflightInspection ? { htaccessReport: { ...preflightInspection.htaccessReport, acknowledgedOnshore: htaccessAcknowledged } } : {}),
            customDomain: domainMode === 'custom_domain' ? customDomain.trim().toLowerCase() : '',
            ...(domainMode === 'custom_domain'
              ? {
                  customDomainMethod: customDomainMeta.method,
                  customDomainCfAccountId: customDomainMeta.cfAccountId || '',
                  customDomainCfZoneId: customDomainMeta.cfZoneId || '',
                  customDomainVerified: Boolean(customDomainMeta.verified),
                  customDomainNameservers: customDomainMeta.nameservers || [],
                  customDomainVerifyToken: customDomainMeta.verifyToken || '',
                }
              : {}),
            narrationCode: codeToSend,
            transferProof: transferProof.trim(),
            website,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data?.success) {
          setPayMsg({
            type: 'err',
            text: data?.error || 'Could not submit bank transfer confirmation.',
          });
        } else {
          const submittedCode = data.request?.paymentReference || codeToSend;
          setProjectName('');
          setNotes('');
          setTransferProof('');
          setCustomDomain('');
          setCustomDomainMeta({ domain: '', method: 'cloudflare_connect' });
          setEgressMode('direct');
          setIncludeRedirect(false);
          setNarrationCode(generateNarrationCode('HBT'));
          setPayMsg({
            type: 'ok',
            text: `Bank transfer logged with narration code ${submittedCode}. Admin will verify and unlock your ZIP upload.`,
          });
          await loadState();
        }
      } catch {
        setPayMsg({ type: 'err', text: 'Network error submitting bank transfer.' });
      } finally {
        setPaying(false);
      }
      return;
    }

    setPaying(true);
    setPayMsg(null);
    try {
      const res = await fetch('/api/host/pay/initialize', {
        method: 'POST',
        headers: hostAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          projectName: projectName.trim(),
          notes: notes.trim(),
          includeRedirect,
          stackType,
          engine,
          runtimeType: engine === 'offshore' ? runtimeType : 'docker',
          egressMode: engine === 'offshore' && runtimeType === 'docker' ? egressMode : 'direct',
          vpnCountry: engine === 'offshore' && runtimeType === 'docker' && egressMode === 'vpn' ? vpnCountry : '',
          domainMode,
          poolDomainId: domainMode === 'pool_domain' ? poolDomainId : '',
          ...(preflightInspection ? { htaccessReport: { ...preflightInspection.htaccessReport, acknowledgedOnshore: htaccessAcknowledged } } : {}),
          customDomain: domainMode === 'custom_domain' ? customDomain.trim().toLowerCase() : '',
          ...(domainMode === 'custom_domain'
            ? {
                customDomainMethod: customDomainMeta.method,
                customDomainCfAccountId: customDomainMeta.cfAccountId || '',
                customDomainCfZoneId: customDomainMeta.cfZoneId || '',
                customDomainVerified: Boolean(customDomainMeta.verified),
                customDomainNameservers: customDomainMeta.nameservers || [],
                customDomainVerifyToken: customDomainMeta.verifyToken || '',
              }
            : {}),
          website,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success || !data?.authorizationUrl) {
        setPayMsg({ type: 'err', text: data?.error || 'Could not start Paystack checkout.' });
      } else {
        window.location.href = data.authorizationUrl;
      }
    } catch {
      setPayMsg({ type: 'err', text: 'Network error starting Paystack payment.' });
    } finally {
      setPaying(false);
    }
  };

  const handleUploadZip = async (e: React.FormEvent, reqItem: HostingRequest) => {
    e.preventDefault();
    const file = selectedFiles[reqItem.id];
    if (!file) {
      setUploadMsg(prev => ({
        ...prev,
        [reqItem.id]: { type: 'err', text: 'Please pick a .zip archive file.' },
      }));
      return;
    }

    setUploadingId(reqItem.id);
    setUploadMsg(prev => {
      const copy = { ...prev };
      delete copy[reqItem.id];
      return copy;
    });

    try {
      const CHUNK_SIZE = 3 * 1024 * 1024; // 3 MB per request (safe under Vercel's 4.5 MB limit)
      const MAX_ZIP_SIZE = 50 * 1024 * 1024;
      if (file.size <= 0 || file.size > MAX_ZIP_SIZE) {
        setUploadMsg(prev => ({
          ...prev,
          [reqItem.id]: { type: 'err', text: 'ZIP file must be between 1 byte and 50 MB.' },
        }));
        return;
      }

      if (file.size <= CHUNK_SIZE) {
        setUploadProgressMap(prev => ({
          ...prev,
          [reqItem.id]: { percent: 30, label: 'Uploading ZIP archive...' },
        }));
        const fd = new FormData();
        fd.append('requestId', reqItem.id);
        fd.append('projectName', reqItem.projectName);
        fd.append('notes', reqItem.notes || '');
        fd.append('file', file);

        const res = await fetch('/api/host/upload', {
          method: 'POST',
          headers: hostAuthHeaders(),
          body: fd,
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.success) {
          setUploadMsg(prev => ({
            ...prev,
            [reqItem.id]: {
              type: 'err',
              text: data?.error || `Upload failed (HTTP ${res.status}).`,
            },
          }));
          return;
        }
        setUploadProgressMap(prev => ({
          ...prev,
          [reqItem.id]: { percent: 65, label: 'Upload complete — building on server...' },
        }));
      } else {
        const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
        setUploadProgressMap(prev => ({
          ...prev,
          [reqItem.id]: { percent: 5, label: `Uploading chunk 1/${totalChunks}...` },
        }));
        const uploadId =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? `hup-${crypto.randomUUID()}`
            : `hup-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

        for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
          const start = chunkIndex * CHUNK_SIZE;
          const end = Math.min(file.size, start + CHUNK_SIZE);
          const slice = file.slice(start, end);

          const fd = new FormData();
          fd.append('mode', 'chunk');
          fd.append('uploadId', uploadId);
          fd.append('requestId', reqItem.id);
          fd.append('fileName', file.name);
          fd.append('chunkIndex', String(chunkIndex));
          fd.append('totalChunks', String(totalChunks));
          fd.append('chunk', slice, file.name);

          const chunkRes = await fetch('/api/host/upload', {
            method: 'POST',
            headers: hostAuthHeaders(),
            body: fd,
          });
          const chunkData = await chunkRes.json().catch(() => null);
          if (!chunkRes.ok || !chunkData?.success) {
            setUploadMsg(prev => ({
              ...prev,
              [reqItem.id]: {
                type: 'err',
                text: chunkData?.error || `Chunk upload failed (HTTP ${chunkRes.status}).`,
              },
            }));
            return;
          }

          const pct = Math.min(99, Math.round(((chunkIndex + 1) / totalChunks) * 100));
          setUploadProgressMap(prev => ({
            ...prev,
            [reqItem.id]: {
              percent: Math.max(8, Math.round(pct * 0.65)),
              label: `Uploading ZIP (${pct}% · chunk ${chunkIndex + 1}/${totalChunks})...`,
            },
          }));
          setUploadMsg(prev => ({
            ...prev,
            [reqItem.id]: { type: 'ok', text: `Uploading ZIP... ${pct}%` },
          }));
        }

        setUploadProgressMap(prev => ({
          ...prev,
          [reqItem.id]: { percent: 70, label: 'Finalizing archive & starting build...' },
        }));

        const finRes = await fetch('/api/host/upload', {
          method: 'POST',
          headers: hostAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            mode: 'finalize',
            uploadId,
            requestId: reqItem.id,
            totalChunks,
            fileName: file.name,
            projectName: reqItem.projectName,
            notes: reqItem.notes || '',
          }),
        });
        const finData = await finRes.json().catch(() => null);
        if (!finRes.ok || !finData?.success) {
          setUploadMsg(prev => ({
            ...prev,
            [reqItem.id]: {
              type: 'err',
              text: finData?.error || `Could not finalize upload (HTTP ${finRes.status}).`,
            },
          }));
          return;
        }
      }

      setSelectedFiles(prev => ({ ...prev, [reqItem.id]: null }));
      setUploadProgressMap(prev => ({
        ...prev,
        [reqItem.id]: { percent: 82, label: 'Building & deploying your project...' },
      }));
      setUploadMsg(prev => ({
        ...prev,
        [reqItem.id]: {
          type: 'ok',
          text: 'ZIP uploaded! Auto-deploying your project...',
        },
      }));
      try {
        const depRes = await fetch('/api/host/deploy', {
          method: 'POST',
          headers: hostAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ requestId: reqItem.id }),
        });
        const depData = await depRes.json().catch(() => null);
        if (depRes.ok && depData?.success && depData?.url) {
          setUploadProgressMap(prev => ({
            ...prev,
            [reqItem.id]: { percent: 100, label: 'Deployed live!' },
          }));
          setUploadMsg(prev => ({
            ...prev,
            [reqItem.id]: {
              type: 'ok',
              text: `Deployed live (${depData.deployEngineUsed || 'auto'}): ${depData.url}`,
            },
          }));
        } else if (depData?.message || depData?.error) {
          setUploadMsg(prev => ({
            ...prev,
            [reqItem.id]: {
              type: 'ok',
              text: `ZIP uploaded! ${depData.message || depData.error}`,
            },
          }));
        }
      } catch {
        // Keep uploaded state
      }
      await loadState();
    } catch {
      setUploadMsg(prev => ({
        ...prev,
        [reqItem.id]: { type: 'err', text: 'Network error uploading ZIP.' },
      }));
    } finally {
      setUploadingId(null);
      window.setTimeout(() => {
        setUploadProgressMap(prev => {
          const copy = { ...prev };
          delete copy[reqItem.id];
          return copy;
        });
      }, 4000);
    }
  };

  const handleTriggerDeploy = async (reqId: string) => {
    setDeployingId(reqId);
    setUploadMsg(prev => ({
      ...prev,
      [reqId]: { type: 'ok', text: 'Deploying your ZIP to the server...' },
    }));
    try {
      const depRes = await fetch('/api/host/deploy', {
        method: 'POST',
        headers: hostAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ requestId: reqId }),
      });
      const depData = await depRes.json().catch(() => null);
      if (depRes.ok && depData?.success && depData?.url) {
        setUploadMsg(prev => ({
          ...prev,
          [reqId]: { type: 'ok', text: `Live at ${depData.url}` },
        }));
      } else {
        setUploadMsg(prev => ({
          ...prev,
          [reqId]: {
            type: depRes.status === 202 ? 'ok' : 'err',
            text: depData?.message || depData?.error || `Deploy failed (HTTP ${depRes.status}).`,
          },
        }));
      }
      await loadState();
    } catch {
      setUploadMsg(prev => ({
        ...prev,
        [reqId]: { type: 'err', text: 'Network error triggering deployment.' },
      }));
    } finally {
      setDeployingId(null);
    }
  };

  const handleCopyUrl = async (id: string, liveUrl: string) => {
    try {
      await navigator.clipboard.writeText(liveUrl);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(prev => (prev === id ? null : prev)), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const onshoreFee = Number(config.onshorePrice ?? 25000);
  const offshoreFee = Number(config.offshorePrice ?? config.price ?? 50000);
  const baseFee = engine === 'onshore' ? onshoreFee : offshoreFee;
  const redirectAddonFee = Number(config.redirectFee ?? 15000);
  const vpnAddonFee = Number(config.vpnAddonFee ?? 20000);
  const selectedPoolDomain = poolDomains.find((d) => d.id === poolDomainId);
  const domainAddonFee =
    domainMode === 'custom_domain'
      ? Number(config.customDomainFee ?? 5000)
      : domainMode === 'pool_domain' && selectedPoolDomain
        ? Number(selectedPoolDomain.addonFee ?? 0)
        : 0;
  const vpnActive = engine === 'offshore' && runtimeType === 'docker' && egressMode === 'vpn';
  const totalFee =
    baseFee +
    domainAddonFee +
    (includeRedirect ? redirectAddonFee : 0) +
    (vpnActive ? vpnAddonFee : 0);
  const vpnCountries =
    Array.isArray(config.availableVpnCountries) && config.availableVpnCountries.length > 0
      ? config.availableVpnCountries
      : ['Italy', 'USA', 'UK', 'Germany', 'Netherlands', 'Canada'];

  const formattedFee = formatPrice(baseFee, config.currencySymbol, config.currencyCode);
  const formattedRedirectFee = formatPrice(
    redirectAddonFee,
    config.currencySymbol,
    config.currencyCode
  );
  const formattedVpnFee = formatPrice(vpnAddonFee, config.currencySymbol, config.currencyCode);
  const formattedDomainFee = formatPrice(domainAddonFee, config.currencySymbol, config.currencyCode);
  const formattedTotalFee = formatPrice(totalFee, config.currencySymbol, config.currencyCode);

  return (
    <section id="host" className="overflow-x-clip px-4 py-8 sm:px-6 sm:py-12">
      <div className={containerClass}>
        {/* Header */}
        <MotionReveal mode="mount">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-[0.14em] text-amber-300">
                {config.badge || 'Hosting'}
              </p>
              <h2 className="font-display text-3xl font-bold tracking-[-0.03em] text-zinc-100 sm:text-5xl">
                {config.title || 'Host Your Project ZIP'}
              </h2>
            </div>
          </div>
        </MotionReveal>

        {/* Newly Generated Unique Key Banner */}
        <div className="mt-6">
          <NewlyCreatedKeyBanner />
        </div>

        <div className="mt-8 grid grid-cols-1 gap-8 lg:grid-cols-12">
          {/* Left: How It Works + Signed-in Payment Card */}
          <div className="space-y-6 lg:col-span-5">
            {user ? (
              <form
                onSubmit={handlePayToHost}
                className="rounded-3xl bg-zinc-900/60 p-6 sm:p-7 space-y-4"
              >
                <div className="space-y-3 border-b border-white/[0.06] pb-3.5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      {toSafeHttpUrl(user.avatarUrl) ? (
                        <img
                          src={toSafeHttpUrl(user.avatarUrl)!}
                          alt={user.name}
                          referrerPolicy="no-referrer"
                          className="h-9 w-9 shrink-0 rounded-full border border-white/15 object-cover"
                        />
                      ) : null}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-semibold text-zinc-100">
                            {user.name}
                          </span>
                          {user.authProvider === 'google' || user.authProvider === 'both' ? (
                            <span className="rounded-md border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                              Google
                            </span>
                          ) : null}
                        </div>
                        <div className="truncate text-xs text-zinc-400">
                          {user.email}
                          {user.keyHint ? (
                            <>
                              {' '}
                              ·{' '}
                              <span className="font-mono-code text-amber-300/90">
                                Key ••••-{user.keyHint}
                              </span>
                            </>
                          ) : null}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleLogout()}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-white/10 px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/5 hover:text-white cursor-pointer"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      <span>Sign Out</span>
                    </button>
                  </div>
                  {user.authProvider === 'access_key' &&
                  (googleAuthEnabled || config.googleAuthEnabled) ? (
                    <GoogleSignInButton
                      mode="customer"
                      enabled={true}
                      returnTo="/#host"
                      size="sm"
                      label="Link Google Account"
                    />
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="font-display text-sm font-bold text-zinc-100">
                      Start a New Hosting Deployment
                    </h4>
                    <p className="mt-0.5 text-xs text-zinc-400">
                      {deployStep === 1 ? 'Step 1 of 2: Project, stack & engine' : 'Step 2 of 2: Domain, location & payment'}
                    </p>
                  </div>
                  <div className="inline-flex rounded-lg border border-white/10 bg-zinc-950 p-0.5 text-[11px] font-semibold">
                    <button
                      type="button"
                      onClick={() => setDeployStep(1)}
                      className={`rounded-md px-2.5 py-1 transition cursor-pointer ${
                        deployStep === 1 ? 'bg-amber-400 text-zinc-950' : 'text-zinc-400 hover:text-white'
                      }`}
                    >
                      1. Project
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeployStep(2)}
                      className={`rounded-md px-2.5 py-1 transition cursor-pointer ${
                        deployStep === 2 ? 'bg-amber-400 text-zinc-950' : 'text-zinc-400 hover:text-white'
                      }`}
                    >
                      2. Domain &amp; Pay
                    </button>
                  </div>
                </div>

                {deployStep === 1 && (
                <>

                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                    Project Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={projectName}
                    onChange={e => setProjectName(e.target.value)}
                    placeholder="e.g. Storefront Web App"
                    className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 outline-none focus:border-amber-400/60"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                    Application Stack
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {STACK_OPTIONS.map(opt => {
                      const active = stackType === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setStackType(opt.id);
                            if (opt.id === 'docker') {
                              setEngine('offshore');
                              setRuntimeType('docker');
                            }
                          }}
                          className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
                            active
                              ? 'bg-amber-400 text-zinc-950'
                              : 'border border-white/10 bg-zinc-950 text-zinc-300 hover:border-white/25'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Hosting Engine: Onshore (Wasmer) vs Offshore (Ubuntu) */}
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                    Hosting Engine (Onshore vs Offshore)
                  </label>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => {
                        setEngine('onshore');
                        if (stackType === 'docker') setStackType('static');
                      }}
                      className={`rounded-xl border p-3 text-left transition cursor-pointer ${
                        engine === 'onshore'
                          ? 'border-amber-400/70 bg-amber-400/10'
                          : 'border-white/10 bg-zinc-950 hover:border-white/20'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-zinc-100">Onshore · Wasmer Edge</span>
                        <span className="font-mono-code text-xs text-amber-300">
                          {formatPrice(onshoreFee, config.currencySymbol, config.currencyCode)}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-zinc-400">
                        Global Wasm edge (&lt;90ms). No .htaccess or custom location.
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => setEngine('offshore')}
                      className={`rounded-xl border p-3 text-left transition cursor-pointer ${
                        engine === 'offshore'
                          ? 'border-amber-400/70 bg-amber-400/10'
                          : 'border-white/10 bg-zinc-950 hover:border-white/20'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-zinc-100">Offshore · Ubuntu Server</span>
                        <span className="font-mono-code text-xs text-amber-300">
                          {formatPrice(offshoreFee, config.currencySymbol, config.currencyCode)}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-zinc-400">
                        Full Apache .htaccess, Docker/systemd &amp; selectable server location.
                      </p>
                    </button>
                  </div>
                </div>

                {/* Pre-Flight ZIP Scanner */}
                <div className="rounded-xl border border-white/10 bg-zinc-950/70 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-medium text-zinc-200">Pre-Flight ZIP Check (Optional)</p>
                      <p className="text-[11px] text-zinc-400">
                        Scan your .zip locally before paying to detect stack &amp; .htaccess compatibility.
                      </p>
                    </div>
                    <label className="cursor-pointer rounded-lg border border-white/15 bg-zinc-900 px-3 py-1.5 text-[11px] font-medium text-zinc-200 hover:border-amber-400/50">
                      Scan .zip
                      <input
                        type="file"
                        accept=".zip"
                        className="hidden"
                        onChange={async (e) => {
                          const f = e.target.files?.[0];
                          if (!f) return;
                          const buf = new Uint8Array(await f.arrayBuffer());
                          const res = await inspectZipWithBuildPlan(buf);
                          setPreflightInspection(res);
                          setHtaccessAcknowledged(false);
                          if (res.valid) {
                            const mapped: HostStackType =
                              res.detectedStack === 'docker' ? 'docker' :
                              res.detectedStack === 'nextjs' ? 'nextjs' :
                              res.detectedStack === 'php' ? 'php' :
                              res.detectedStack === 'python' ? 'python' :
                              res.detectedStack === 'nodejs' ? 'nodejs' : 'static';
                            setStackType(mapped);
                            if (mapped === 'docker' || mapped === 'nextjs') setEngine('offshore');
                          }
                        }}
                      />
                    </label>
                  </div>
                  {preflightInspection && (
                    <div className="mt-2.5 space-y-1.5 text-[11px]">
                      {!preflightInspection.valid ? (
                        <p className="text-rose-300">{preflightInspection.error}</p>
                      ) : (
                        <>
                          <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] p-2.5 space-y-1">
                            <p className="text-emerald-300 font-semibold">
                              Auto-Detected: {preflightInspection.buildPlan.framework} ·{' '}
                              <span className="font-mono-code">
                                {preflightInspection.buildPlan.baseImage}
                              </span>{' '}
                              ({preflightInspection.entryCount} files)
                            </p>
                            <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-zinc-300 font-mono-code">
                              <span>
                                Version: {preflightInspection.buildPlan.runtimeVersion} (
                                {preflightInspection.buildPlan.versionSource})
                              </span>
                              <span>Install: {preflightInspection.buildPlan.installCommand}</span>
                              {preflightInspection.buildPlan.buildCommand ? (
                                <span>Build: {preflightInspection.buildPlan.buildCommand}</span>
                              ) : null}
                            </div>
                          </div>
                          {preflightInspection.htaccessReport.found && engine === 'onshore' && (
                            <div className="rounded-lg border border-amber-400/40 bg-amber-400/10 p-2.5 text-amber-200">
                              <p className="font-semibold">.htaccess detected — Wasmer (Onshore) ignores .htaccess!</p>
                              <p className="mt-0.5 text-[11px] text-amber-100/80">
                                Clean URLs, redirects, and Apache rules will not run on Onshore.
                              </p>
                              <div className="mt-2 flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => setEngine('offshore')}
                                  className="rounded-md bg-amber-400 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 cursor-pointer"
                                >
                                  Switch to Offshore (Full .htaccess)
                                </button>
                                <label className="inline-flex items-center gap-1.5 text-[11px]">
                                  <input
                                    type="checkbox"
                                    checked={htaccessAcknowledged}
                                    onChange={(e) => setHtaccessAcknowledged(e.target.checked)}
                                  />
                                  Proceed on Onshore anyway
                                </label>
                              </div>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>

                {payMsg && deployStep === 1 ? (
                  <p
                    className={`rounded-lg px-3 py-2 text-xs ${
                      payMsg.type === 'ok'
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-red-500/15 text-red-300'
                    }`}
                  >
                    {payMsg.text}
                  </p>
                ) : null}

                <button
                  type="button"
                  onClick={() => {
                    if (!projectName.trim()) {
                      setPayMsg({ type: 'err', text: 'Please enter a project name first.' });
                      return;
                    }
                    if (
                      engine === 'onshore' &&
                      preflightInspection?.htaccessReport.found &&
                      !htaccessAcknowledged
                    ) {
                      setPayMsg({
                        type: 'err',
                        text: 'Your ZIP contains .htaccess. Switch to Offshore or check "Proceed on Onshore anyway" to continue.',
                      });
                      return;
                    }
                    setPayMsg(null);
                    setDeployStep(2);
                  }}
                  className="w-full rounded-xl bg-amber-400 px-4 py-2.5 text-xs font-bold text-zinc-950 transition hover:bg-amber-300 cursor-pointer"
                >
                  Continue to Domain &amp; Payment →
                </button>
                </>
                )}

                {deployStep === 2 && (
                <>
                {/* 3-Mode Domain Selector */}
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                    Domain Option
                  </label>
                  <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-white/10 bg-zinc-950 p-1">
                    {([
                      ['platform_subdomain', 'Free Subdomain'],
                      [
                        'pool_domain',
                        poolDomains.length > 0
                          ? `Domain Pool (${poolDomains.length})`
                          : 'Domain Pool',
                      ],
                      ['custom_domain', 'Own Domain'],
                    ] as const).map(([modeVal, label]) => (
                      <button
                        key={modeVal}
                        type="button"
                        onClick={() => {
                          setDomainMode(modeVal);
                          if (modeVal === 'pool_domain' && !poolDomainId && poolDomains.length > 0) {
                            setPoolDomainId(poolDomains[0].id);
                          }
                        }}
                        className={`rounded-lg px-2 py-2 text-[11px] font-semibold transition cursor-pointer ${
                          domainMode === modeVal
                            ? 'bg-amber-400 text-zinc-950'
                            : 'text-zinc-300 hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {domainMode === 'pool_domain' && (
                    poolDomains.length > 0 ? (
                      <select
                        value={poolDomainId}
                        onChange={(e) => setPoolDomainId(e.target.value)}
                        className="mt-2 w-full rounded-xl border border-white/15 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
                      >
                        <option value="">Select an available domain...</option>
                        {poolDomains.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.domain} ({d.mode === 'exclusive_apex' ? 'Exclusive' : 'Subdomain'})
                            {d.addonFee > 0 ? ` +${formatPrice(d.addonFee, config.currencySymbol, config.currencyCode)}` : ' Free'}
                            {d.status === 'expiring_soon' ? ' [Expiring Soon]' : ''}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <p className="mt-2 rounded-xl border border-dashed border-white/15 bg-zinc-950/60 px-3 py-2 text-[11px] text-zinc-400">
                        No active pool domains published yet. Use Free Subdomain or Own Domain for now.
                      </p>
                    )
                  )}
                  {domainMode === 'custom_domain' && (
                    <CustomDomainSetup
                      userSignedIn={Boolean(user)}
                      value={{ ...customDomainMeta, domain: customDomain }}
                      onChange={next => {
                        setCustomDomain(next.domain);
                        setCustomDomainMeta(next);
                      }}
                    />
                  )}
                </div>

                {/* User Domain Notifications */}
                {userNotifications.some((n) => !n.read) && (
                  <div className="rounded-xl border border-amber-400/35 bg-amber-400/10 p-3 text-xs text-amber-100">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold">Domain Notice</span>
                      <button
                        type="button"
                        onClick={() => {
                          void fetch('/api/host/domain-pool', {
                            method: 'POST',
                            headers: hostAuthHeaders(),
                          });
                          setUserNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
                        }}
                        className="text-[11px] underline cursor-pointer"
                      >
                        Dismiss
                      </button>
                    </div>
                    {userNotifications
                      .filter((n) => !n.read)
                      .slice(0, 2)
                      .map((n) => (
                        <p key={n.id} className="mt-1 text-[11px] text-amber-200/90">
                          {n.title}: {n.message}
                        </p>
                      ))}
                  </div>
                )}

                {engine === 'offshore' && (
                <>
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                    Runtime Environment
                  </label>
                  <div className="grid grid-cols-2 gap-2 rounded-xl border border-white/10 bg-zinc-950 p-1">
                    <button
                      type="button"
                      onClick={() => setRuntimeType('docker')}
                      className={`rounded-lg px-3 py-2 text-xs font-semibold transition cursor-pointer ${
                        runtimeType === 'docker'
                          ? 'bg-amber-400 text-zinc-950'
                          : 'text-zinc-400 hover:text-zinc-100'
                      }`}
                    >
                      Docker Container
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRuntimeType('systemd');
                        setEgressMode('direct');
                      }}
                      className={`rounded-lg px-3 py-2 text-xs font-semibold transition cursor-pointer ${
                        runtimeType === 'systemd'
                          ? 'bg-amber-400 text-zinc-950'
                          : 'text-zinc-400 hover:text-zinc-100'
                      }`}
                    >
                      Ubuntu systemd
                    </button>
                  </div>
                </div>

                {/* Server Location Policy */}
                <div className="space-y-2 rounded-xl border border-white/[0.08] bg-zinc-950/70 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-zinc-100">
                      Server Location
                    </span>
                    {runtimeType === 'docker' && vpnAddonFee > 0 ? (
                      <span className="font-mono-code rounded-md bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                        Location +{formattedVpnFee}
                      </span>
                    ) : null}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setEgressMode('direct')}
                      className={`rounded-lg border px-2.5 py-2 text-xs font-semibold transition cursor-pointer ${
                        egressMode === 'direct'
                          ? 'border-amber-400/50 bg-amber-400/15 text-amber-200'
                          : 'border-white/10 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      Default Location
                    </button>
                    <button
                      type="button"
                      disabled={runtimeType !== 'docker'}
                      onClick={() => setEgressMode('vpn')}
                      title={
                        runtimeType !== 'docker'
                          ? 'Switch to Docker Container runtime to pick a dedicated server location'
                          : 'Select a dedicated server location'
                      }
                      className={`rounded-lg border px-2.5 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer ${
                        vpnActive
                          ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300'
                          : 'border-white/10 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      Custom Location
                    </button>
                  </div>
                  {vpnActive ? (
                    <VpnRegionSelect
                      value={vpnCountry}
                      onChange={setVpnCountry}
                      excludeSmart
                      compact
                      ariaLabel="Preferred Server Location"
                      className="mt-1.5"
                    />
                  ) : (
                    <p className="text-[11px] text-zinc-400">
                      {runtimeType === 'systemd'
                        ? 'Host systemd services use default server location. Switch to Docker for custom locations.'
                        : 'Default server location included. Select Custom Location to pick a specific country.'}
                    </p>
                  )}
                </div>
                </>
                )}

                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                    Setup / Environment Notes (optional)
                  </label>
                  <textarea
                    rows={2}
                    value={notes}
                    onChange={e => setNotes(e.target.value)}
                    placeholder="Start command, env keys needed, or database notes..."
                    className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3.5 py-2 text-sm text-zinc-100 placeholder-zinc-500 outline-none focus:border-amber-400/60"
                  />
                </div>

                {/* Optional Redirect Add-on Checkbox */}
                <label className="flex items-start gap-3 rounded-xl border border-white/[0.08] bg-zinc-950/70 p-3.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeRedirect}
                    onChange={e => setIncludeRedirect(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-amber-400 cursor-pointer"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-zinc-100">
                        Add Link Redirect
                      </span>
                      <span className="font-mono-code rounded-md bg-amber-400/15 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
                        +{formattedRedirectFee}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-zinc-400">
                      Optional custom link redirect setup for your hosted project URL.
                    </p>
                  </div>
                </label>

                {includeRedirect || vpnActive || domainAddonFee > 0 ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/25 bg-amber-400/10 px-3.5 py-2 text-xs text-zinc-300">
                    <span>
                      {formattedFee} base
                      {domainAddonFee > 0 ? ` + ${formattedDomainFee} domain` : ''}
                      {vpnActive ? ` + ${formattedVpnFee} Location (${vpnCountry})` : ''}
                      {includeRedirect ? ` + ${formattedRedirectFee} redirect` : ''}
                    </span>
                    <span className="font-mono-code font-bold text-amber-300">
                      Total: {formattedTotalFee}
                    </span>
                  </div>
                ) : null}

                {/* Payment Method Switcher (only configured methods shown) */}
                {(() => {
                  const paystackReady = config.paystackEnabled;
                  const bankReady = Boolean(config.bankTransferEnabled);
                  if (!paystackReady && !bankReady) return null;

                  return (
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                        Payment Method
                      </label>
                      <div
                        className={`grid ${
                          paystackReady && bankReady ? 'grid-cols-2' : 'grid-cols-1'
                        } gap-2 rounded-xl border border-white/10 bg-zinc-950 p-1`}
                      >
                        {paystackReady && (
                          <button
                            type="button"
                            onClick={() => {
                              setPayMethod('paystack');
                              setPayMsg(null);
                            }}
                            className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition cursor-pointer ${
                              payMethod === 'paystack'
                                ? 'bg-amber-400 text-zinc-950'
                                : 'text-zinc-400 hover:text-zinc-100'
                            }`}
                          >
                            <CreditCard className="h-3.5 w-3.5" />
                            <span>Paystack</span>
                          </button>
                        )}
                        {bankReady && (
                          <button
                            type="button"
                            onClick={() => {
                              setPayMethod('bank');
                              setPayMsg(null);
                            }}
                            className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition cursor-pointer ${
                              payMethod === 'bank'
                                ? 'bg-emerald-400 text-zinc-950'
                                : 'text-zinc-400 hover:text-zinc-100'
                            }`}
                          >
                            <Landmark className="h-3.5 w-3.5" />
                            <span>Bank Transfer</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })()}

                {payMethod === 'bank' && config.bankTransferEnabled && config.bankTransfer ? (
                  <div className="space-y-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-emerald-300">
                        Transfer Exactly {formattedTotalFee}
                      </span>
                      <span className="font-mono-code text-[11px] text-emerald-200/80">
                        Manual Verification
                      </span>
                    </div>
                    <div className="space-y-1 text-zinc-200">
                      <div>
                        <span className="text-zinc-400">Bank:</span>{' '}
                        <span className="font-medium">{config.bankTransfer.bankName}</span>
                      </div>
                      <div>
                        <span className="text-zinc-400">Account Name:</span>{' '}
                        <span className="font-medium">{config.bankTransfer.accountName}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span>
                          <span className="text-zinc-400">Account No:</span>{' '}
                          <span className="font-mono-code font-bold text-white">
                            {config.bankTransfer.accountNumber}
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleCopyBankAccount()}
                          className="inline-flex items-center gap-1 rounded-md border border-emerald-400/30 bg-zinc-950/60 px-2 py-1 text-[11px] font-medium text-emerald-200 hover:bg-zinc-950 cursor-pointer"
                        >
                          {copiedBankAcc ? (
                            <>
                              <Check className="h-3 w-3" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                      {config.bankTransfer.instructions ? (
                        <p className="pt-1 text-[11px] text-zinc-300">
                          {config.bankTransfer.instructions}
                        </p>
                      ) : null}
                    </div>

                    <div className="rounded-lg border border-amber-400/35 bg-zinc-950/90 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-amber-300">
                          Unique Narration Code (Add to Transfer Remarks)
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleCopyNarrationCode()}
                            className="inline-flex items-center gap-1 rounded-md border border-amber-400/35 bg-amber-400/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200 hover:bg-amber-400/25 cursor-pointer"
                          >
                            {copiedNarration ? (
                              <>
                                <Check className="h-3 w-3" />
                                <span>Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="h-3 w-3" />
                                <span>Copy Code</span>
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => setNarrationCode(generateNarrationCode('HBT'))}
                            title="Generate another code"
                            className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[10px] text-zinc-300 hover:bg-white/10 cursor-pointer"
                          >
                            <RefreshCw className="h-2.5 w-2.5" />
                            <span>New</span>
                          </button>
                        </div>
                      </div>
                      <div className="mt-1.5 font-mono-code text-base font-bold tracking-wider text-white">
                        {narrationCode || '...'}
                      </div>
                      <p className="mt-1 text-[11px] text-zinc-400">
                        Paste this exact code into your bank transfer narration so admin can match
                        your payment immediately.
                      </p>
                    </div>

                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-emerald-200">
                        Sender Name / Bank Note (optional)
                      </label>
                      <input
                        type="text"
                        value={transferProof}
                        onChange={e => setTransferProof(e.target.value)}
                        placeholder="Optional — e.g. sent from Jane's GTBank"
                        className="w-full rounded-lg border border-emerald-400/30 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-emerald-400"
                      />
                    </div>
                  </div>
                ) : null}

                {payMsg ? (
                  <p
                    className={`text-xs ${
                      payMsg.type === 'ok' ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {payMsg.text}
                  </p>
                ) : null}

                {(payMethod === 'paystack'
                  ? config.paystackEnabled
                  : Boolean(config.bankTransferEnabled)) ? (
                  <button
                    type="submit"
                    disabled={paying}
                    className={`inline-flex w-full items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold text-zinc-950 transition disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500 cursor-pointer ${
                      payMethod === 'bank'
                        ? 'bg-emerald-400 hover:bg-emerald-300'
                        : 'bg-amber-400 hover:bg-amber-300'
                    }`}
                  >
                    {payMethod === 'bank' ? (
                      <Landmark className="h-4 w-4" />
                    ) : (
                      <CreditCard className="h-4 w-4" />
                    )}
                    <span>
                      {paying
                        ? payMethod === 'bank'
                          ? 'Submitting Bank Transfer...'
                          : 'Redirecting to Paystack...'
                        : payMethod === 'bank'
                          ? `Submit Bank Transfer (${formattedTotalFee})`
                          : `Pay ${formattedTotalFee} via Paystack`}
                    </span>
                  </button>
                ) : null}
              <button
                type="button"
                onClick={() => setDeployStep(1)}
                className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs font-medium text-zinc-300 transition hover:text-white cursor-pointer"
              >
                ← Back to Project &amp; Engine
              </button>
              </>
              )}
              </form>
            ) : null}
          </div>

          {/* Right: Key Generator / Key Login Card OR Paid Slots + ZIP Upload + Shared Link */}
          <div className="lg:col-span-7">
            {loading ? (
              <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/45 p-10 text-center text-sm text-zinc-400">
                Loading hosting workspace...
              </div>
            ) : !user ? (
              <AccessKeyAuthForm returnTo="/#host" onAuthenticated={() => void loadState()} />
            ) : (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="font-display text-base font-bold text-zinc-100">
                    Your Hosting Deployments ({requests.length})
                  </h3>
                </div>

                {requests.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-white/10 bg-zinc-900/35 p-10 text-center">
                    <FileArchive className="mx-auto h-8 w-8 text-zinc-600" />
                    <p className="mt-3 text-sm font-medium text-zinc-300">
                      No hosting slots yet.
                    </p>
                    <p className="mt-1 text-xs text-zinc-500">
                      Complete the {formattedFee} payment via Paystack or Bank Transfer on the left
                      to unlock ZIP upload.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {requests.map(reqItem => {
                      const badge =
                        HOSTING_STATUS_BADGES[reqItem.hostingStatus] ||
                        HOSTING_STATUS_BADGES.awaiting_payment;
                      const canUpload =
                        reqItem.paymentStatus === 'paid' && reqItem.hostingStatus !== 'live';
                      const msg = uploadMsg[reqItem.id];

                      return (
                        <div
                          key={reqItem.id}
                          className="rounded-3xl bg-zinc-900/60 p-6 sm:p-7 space-y-4"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <h4 className="font-display text-base font-bold text-zinc-100">
                                  {reqItem.projectName}
                                </h4>
                                <span className="font-mono-code text-[11px] text-zinc-500">
                                  {reqItem.id}
                                </span>
                                {reqItem.runtimeType ? (
                                  <span className="font-mono-code rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-300">
                                    {reqItem.stackType || 'app'} · {reqItem.runtimeType}
                                  </span>
                                ) : null}
                                {reqItem.engine ? (
                                  <span className="font-mono-code rounded border border-amber-400/30 bg-amber-400/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-amber-300">
                                    {reqItem.engine}
                                  </span>
                                ) : null}
                                {reqItem.egressMode === 'vpn' ? (
                                  <span className="inline-flex items-center gap-1 rounded-md border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                                    <Shield className="h-2.5 w-2.5" />
                                    <span>Location: {reqItem.vpnCountry || 'Custom'}</span>
                                  </span>
                                ) : null}
                                {reqItem.customDomain || reqItem.assignedHostname ? (
                                  <span className="font-mono-code rounded border border-sky-400/30 bg-sky-400/10 px-1.5 py-0.5 text-[10px] text-sky-300">
                                    {reqItem.customDomain || reqItem.assignedHostname}
                                  </span>
                                ) : null}
                              </div>
                              {/* 4-Stage Deployment Progress */}
                              {(() => {
                                const stage =
                                  reqItem.hostingStatus === 'live'
                                    ? 4
                                    : reqItem.hostingStatus === 'in_review'
                                      ? 3
                                      : reqItem.hostingStatus === 'submitted'
                                        ? 2
                                        : reqItem.paymentStatus === 'paid'
                                          ? 1
                                          : 0;
                                const steps = ['Paid', 'ZIP Uploaded', 'Deploying', 'Live'];
                                return (
                                  <div className="mt-2.5 grid grid-cols-4 gap-1.5">
                                    {steps.map((label, idx) => {
                                      const reached = stage >= idx + 1;
                                      return (
                                        <div key={label} className="space-y-1">
                                          <div
                                            className={`h-1 rounded-full ${
                                              reached ? 'bg-amber-400' : 'bg-white/10'
                                            }`}
                                          />
                                          <div
                                            className={`text-[10px] ${
                                              reached
                                                ? 'font-semibold text-amber-300'
                                                : 'text-zinc-500'
                                            }`}
                                          >
                                            {label}
                                          </div>
                                        </div>
                                      );
                                    })}
                                  </div>
                                );
                              })()}
                              <p className="mt-1 text-xs text-zinc-400">
                                Fee:{' '}
                                {formatPrice(
                                  reqItem.amount,
                                  reqItem.currencySymbol,
                                  reqItem.currencyCode
                                )}{' '}
                                {reqItem.paymentMethod ? (
                                  <span className="mr-1 rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-medium text-zinc-200">
                                    {reqItem.paymentMethod}
                                  </span>
                                ) : null}
                                · Payment:{' '}
                                <span
                                  className={
                                    reqItem.paymentStatus === 'paid'
                                      ? 'font-semibold text-emerald-400'
                                      : 'text-amber-300'
                                  }
                                >
                                  {reqItem.paymentStatus === 'paid' ? 'Paid' : 'Pending'}
                                </span>
                                {reqItem.redirectAddon ? (
                                  <span className="ml-2 inline-flex items-center rounded-md border border-amber-400/25 bg-amber-400/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                                    + Link Redirect
                                  </span>
                                ) : null}
                              </p>
                              {reqItem.customDomain ? (
                                <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px]">
                                  <span className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-zinc-950 px-2 py-0.5 font-mono-code text-zinc-200">
                                    <Globe className="h-3 w-3 text-sky-400" />
                                    {reqItem.customDomain}
                                  </span>
                                  <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-300">
                                    {reqItem.customDomainMethod === 'cloudflare_connect'
                                      ? 'Cloudflare Auto'
                                      : reqItem.customDomainMethod === 'nameservers'
                                        ? 'Nameservers'
                                        : 'DNS Records'}
                                  </span>
                                  {reqItem.customDomainVerified ? (
                                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                                      Verified
                                    </span>
                                  ) : reqItem.paymentStatus === 'paid' &&
                                    reqItem.customDomainMethod === 'cloudflare_connect' ? (
                                    <button
                                      type="button"
                                      disabled={routingDomainId === reqItem.id}
                                      onClick={async () => {
                                        setRoutingDomainId(reqItem.id);
                                        try {
                                          const r = await fetch('/api/host/custom-domain', {
                                            method: 'POST',
                                            headers: hostAuthHeaders({
                                              'Content-Type': 'application/json',
                                            }),
                                            body: JSON.stringify({
                                              action: 'route_paid_domain',
                                              requestId: reqItem.id,
                                            }),
                                          });
                                          const d = await r.json().catch(() => null);
                                          setUploadMsg(prev => ({
                                            ...prev,
                                            [reqItem.id]: r.ok && d?.success
                                              ? {
                                                  type: 'ok',
                                                  text: `Auto-routed https://${d.routedHostname} via your Cloudflare account!`,
                                                }
                                              : {
                                                  type: 'err',
                                                  text: d?.error || 'Could not auto-route domain.',
                                                },
                                          }));
                                          if (r.ok && d?.success) await loadState();
                                        } finally {
                                          setRoutingDomainId(null);
                                        }
                                      }}
                                      className="rounded-md bg-sky-500 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-sky-400 disabled:opacity-60 cursor-pointer"
                                    >
                                      {routingDomainId === reqItem.id
                                        ? 'Routing...'
                                        : 'Auto-Route in Cloudflare'}
                                    </button>
                                  ) : null}
                                </div>
                              ) : null}
                              {reqItem.paymentMethod === 'Bank Transfer' && reqItem.paymentStatus !== 'paid' ? (
                                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-[11px] text-amber-200">
                                  <div>
                                    <div>
                                      Narration Code:{' '}
                                      <span className="font-mono-code font-bold text-white">
                                        {reqItem.paymentReference}
                                      </span>
                                    </div>
                                    <div className="text-amber-200/80">
                                      Waiting for admin to match this code and unlock ZIP upload.
                                    </div>
                                  </div>
                                  {reqItem.paymentReference ? (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        navigator.clipboard?.writeText(reqItem.paymentReference!);
                                        setCopiedId(`${reqItem.id}-nar`);
                                        window.setTimeout(() => setCopiedId(null), 1800);
                                      }}
                                      className="inline-flex items-center gap-1 rounded-md border border-amber-400/35 bg-zinc-950/60 px-2 py-1 text-[10px] font-semibold text-amber-200 hover:bg-zinc-950 cursor-pointer"
                                    >
                                      {copiedId === `${reqItem.id}-nar` ? (
                                        <>
                                          <Check className="h-3 w-3" />
                                          <span>Copied</span>
                                        </>
                                      ) : (
                                        <>
                                          <Copy className="h-3 w-3" />
                                          <span>Copy Code</span>
                                        </>
                                      )}
                                    </button>
                                  ) : null}
                                </div>
                              ) : null}
                              {reqItem.redirectAddon && reqItem.redirectTargetUrl ? (
                                <p className="mt-1 truncate text-[11px] text-zinc-400">
                                  Redirect target: {reqItem.redirectTargetUrl}
                                </p>
                              ) : null}
                            </div>

                            <span
                              className={`inline-flex items-center rounded-full border px-3 py-1 text-[11px] font-semibold ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                          </div>

                          {reqItem.zipFileName ? (
                            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-zinc-950/70 px-4 py-2.5 text-xs">
                              <div className="flex items-center gap-2 min-w-0">
                                <FileArchive className="h-4 w-4 shrink-0 text-amber-300" />
                                <span className="truncate font-mono-code text-zinc-200">
                                  {reqItem.zipFileName}
                                </span>
                                {reqItem.zipSizeBytes ? (
                                  <span className="shrink-0 font-mono-code text-zinc-500">
                                    ({(reqItem.zipSizeBytes / (1024 * 1024)).toFixed(2)} MB)
                                  </span>
                                ) : null}
                              </div>
                              {reqItem.paymentStatus === 'paid' && reqItem.zipFileId ? (
                                <button
                                  type="button"
                                  disabled={deployingId === reqItem.id}
                                  onClick={() => void handleTriggerDeploy(reqItem.id)}
                                  className="btn-editorial-primary inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[11px] font-semibold transition disabled:opacity-60 cursor-pointer"
                                >
                                  <RefreshCw
                                    className={`h-3 w-3 ${deployingId === reqItem.id ? 'animate-spin' : ''}`}
                                  />
                                  <span>
                                    {deployingId === reqItem.id
                                      ? 'Deploying...'
                                      : reqItem.hostingStatus === 'live'
                                        ? 'Redeploy'
                                        : 'Deploy Now'}
                                  </span>
                                </button>
                              ) : null}
                            </div>
                          ) : null}

                          {toSafeHttpUrl(reqItem.liveUrl) ? (
                            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4">
                              <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
                                <CheckCircle2 className="h-4 w-4" />
                                <span>Your Hosted Project Link Is Live</span>
                              </div>
                              <div className="mt-2 flex flex-wrap items-center gap-2">
                                <a
                                  href={toSafeHttpUrl(reqItem.liveUrl)!}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-400 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-300"
                                >
                                  <span>Open Live Site</span>
                                  <ExternalLink className="h-3.5 w-3.5" />
                                </a>
                                <button
                                  type="button"
                                  onClick={() => void handleCopyUrl(reqItem.id, reqItem.liveUrl!)}
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/30 bg-zinc-950/60 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-zinc-950 cursor-pointer"
                                >
                                  {copiedId === reqItem.id ? (
                                    <>
                                      <Check className="h-3.5 w-3.5" />
                                      <span>Copied</span>
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="h-3.5 w-3.5" />
                                      <span>Copy Link</span>
                                    </>
                                  )}
                                </button>
                                <span className="truncate font-mono-code text-xs text-emerald-200/90">
                                  {reqItem.liveUrl}
                                </span>
                              </div>
                              {reqItem.adminNotes ? (
                                <p className="mt-2.5 text-xs text-zinc-300">{reqItem.adminNotes}</p>
                              ) : null}
                            </div>
                          ) : reqItem.adminNotes ? (
                            <p className="rounded-xl border border-white/[0.06] bg-zinc-950/60 p-3 text-xs text-zinc-300">
                              <span className="font-semibold text-zinc-200">Admin note:</span>{' '}
                              {reqItem.adminNotes}
                            </p>
                          ) : null}

                          {canUpload ? (
                            <form
                              onSubmit={e => void handleUploadZip(e, reqItem)}
                              className="space-y-3 rounded-xl border border-dashed border-amber-400/30 bg-zinc-950/60 p-4"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <label className="text-xs font-semibold text-zinc-200">
                                  {reqItem.zipFileName
                                    ? 'Replace ZIP Archive (.zip)'
                                    : 'Upload Project ZIP Folder (.zip, max 50 MB)'}
                                </label>
                              </div>
                              <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                                <input
                                  type="file"
                                  accept=".zip,application/zip,application/x-zip-compressed"
                                  onChange={e =>
                                    setSelectedFiles(prev => ({
                                      ...prev,
                                      [reqItem.id]: e.target.files?.[0] || null,
                                    }))
                                  }
                                  className="block w-full text-xs text-zinc-300 file:mr-3 file:rounded-lg file:border file:border-white/15 file:bg-zinc-900 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-zinc-200 hover:file:bg-zinc-800 cursor-pointer"
                                />
                                <button
                                  type="submit"
                                  disabled={uploadingId === reqItem.id}
                                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-300 disabled:opacity-60 cursor-pointer"
                                >
                                  <UploadCloud className="h-3.5 w-3.5" />
                                  <span>
                                    {uploadingId === reqItem.id ? 'Uploading...' : 'Upload ZIP'}
                                  </span>
                                </button>
                              </div>
                              {uploadProgressMap[reqItem.id] ? (
                                <div className="space-y-1.5">
                                  <div className="flex items-center justify-between text-[11px]">
                                    <span className="font-medium text-amber-300">
                                      {uploadProgressMap[reqItem.id].label}
                                    </span>
                                    <span className="font-mono-code font-bold text-amber-300">
                                      {uploadProgressMap[reqItem.id].percent}%
                                    </span>
                                  </div>
                                  <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-900 ring-1 ring-white/10">
                                    <div
                                      className={`h-full rounded-full transition-all duration-500 ease-out ${
                                        uploadProgressMap[reqItem.id].percent >= 100
                                          ? 'bg-emerald-400'
                                          : 'bg-gradient-to-r from-amber-400 to-emerald-400 animate-pulse'
                                      }`}
                                      style={{
                                        width: `${Math.max(uploadProgressMap[reqItem.id].percent, 4)}%`,
                                      }}
                                    />
                                  </div>
                                </div>
                              ) : null}
                              {msg ? (
                                <p
                                  className={`text-xs ${
                                    msg.type === 'ok' ? 'text-emerald-400' : 'text-red-400'
                                  }`}
                                >
                                  {msg.text}
                                </p>
                              ) : null}
                            </form>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
