#!/usr/bin/env node
/**
 * Ubuntu Host Management Agent (Zero-dependency, Loopback-only, Typed Allowlist API)
 *
 * Security invariants (from ubuntu-hosting-platform-ai-handover.md):
 * - Binds strictly to 127.0.0.1 (exposed only via Cloudflare Tunnel HTTPS).
 * - Requires Bearer token + HMAC-SHA256 request signature + 60s replay window.
 * - Uses execFile / spawn with shell:false exclusively (ZERO arbitrary shell endpoints).
 * - Hard-protects existing workloads (kopi, nginx, ssh, cloudflared, mailbox-scanner, expressvpn-italy).
 * - Enforces fail-closed VPN readiness before starting VPN-dependent Docker containers.
 * - Refuses VPN profile deletion while any container shares its network namespace.
 * - Pipes ExpressVPN activation codes via stdin only (never argv, never logged).
 */

import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const BIND_HOST = '127.0.0.1';
const PORT = Number(process.env.HOST_AGENT_PORT || 4190);
const ROUTER_PORT = Number(process.env.HOST_ROUTER_PORT || 4191);
const AUTH_TOKEN = (process.env.HOST_AGENT_TOKEN || '').trim();
const SIGNING_SECRET = (process.env.HOST_AGENT_SECRET || '').trim();
const MAX_BODY_BYTES = 64 * 1024;
const MAX_CHUNK_BODY_BYTES = 10 * 1024 * 1024; // 10 MB for a <= 4 MB binary (~5.3 MB base64) chunk
const MAX_DEPLOY_BODY_BYTES = 72 * 1024 * 1024; // 72 MB for legacy single-shot base64 ZIP
const MAX_CHUNKED_ZIP_BYTES = 500 * 1024 * 1024; // 500 MB total assembled ZIP via chunked upload
const TENANT_BASE_DIR = '/home/ab/hosted-tenants';
const ROUTES_FILE = path.join(TENANT_BASE_DIR, 'routes.json');
const CHUNK_UPLOAD_DIR = path.join(TENANT_BASE_DIR, '.uploads'); // Stored on 70 GB SSD, not /tmp RAM tmpfs
const TENANT_DATA_DIR = path.join(TENANT_BASE_DIR, '.data'); // Persistent /data mounts preserved across redeploys
const TENANT_ENV_DIR = path.join(TENANT_BASE_DIR, '.env'); // Per-tenant 0600 .env & run-spec files
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const BLOCKED_ENV_KEYS = new Set([
  'PATH',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'LD_AUDIT',
  'BASH_ENV',
  'ENV',
  'DOCKER_HOST',
]);
const MAX_ENV_VARS = 200;
const MAX_ENV_BYTES = 64 * 1024;
const UPLOAD_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const JOB_ID_RE = /^job-[a-z0-9-]{8,48}$/;
const MAX_CLOCK_SKEW_SECONDS = 60;
const HOSTNAME_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{2,48}$/;
const RESERVED_PORTS = new Set([
  22, 80, 443, 3000, 4190, 4191, 5000, 5001,
  8080, 8081, 8082, 8083, 8084, 8085,
  9081, 9082, 9083, 9084, 9085, 20241,
]);

if (AUTH_TOKEN.length < 24 || SIGNING_SECRET.length < 24) {
  console.error(
    '[host-agent] Refusing to start: HOST_AGENT_TOKEN and HOST_AGENT_SECRET must each be >= 24 characters.'
  );
  process.exit(1);
}

const PROFILE_RE = /^[a-z][a-z0-9-]{1,24}$/;
const REGION_RE = /^[a-z0-9][a-z0-9()-]{1,64}$/;
const TARGET_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}$/;
const IP_OUTPUT_RE = /^(?:\d{1,3}\.){3}\d{1,3}$|^[0-9a-f:]{3,45}$/i;

let cachedVpnRegions = { items: [], fetchedAt: 0, sourceContainer: '' };
const VPN_REGIONS_TTL_MS = 10 * 60 * 1000;

function formatVpnRegion(rawId) {
  const id = String(rawId || '').trim().toLowerCase();
  if (id === 'smart') {
    return { id: 'smart', country: 'Recommended', label: 'Smart Location (Auto)' };
  }
  const cleanWords = str =>
    str
      .split('-')
      .filter(Boolean)
      .map(w => {
        if (w === 'uk' || w === 'usa' || w === 'us' || w === 'uae' || w === 'dc' || w === 'nj' || w === 'ny' || w === 'la') {
          return w.toUpperCase();
        }
        return w.charAt(0).toUpperCase() + w.slice(1);
      })
      .join(' ');

  const multiWordCountries = [
    'united-states',
    'united-kingdom',
    'south-africa',
    'south-korea',
    'new-zealand',
    'hong-kong',
    'costa-rica',
    'czech-republic',
    'bosnia-and-herzegovina',
    'isle-of-man',
    'sri-lanka',
    'north-macedonia',
    'trinidad-and-tobago',
    'dominican-republic',
    'puerto-rico',
  ];

  let countrySlug = id.split('-')[0] || id;
  let citySlug = id.includes('-') ? id.slice(countrySlug.length + 1) : '';

  for (const mc of multiWordCountries) {
    if (id === mc) {
      countrySlug = mc;
      citySlug = '';
      break;
    }
    if (id.startsWith(`${mc}-`)) {
      countrySlug = mc;
      citySlug = id.slice(mc.length + 1);
      break;
    }
  }

  const country = cleanWords(countrySlug);
  const label = citySlug ? `${country} — ${cleanWords(citySlug)}` : country;
  return { id, country, label };
}

async function getLiveVpnRegions(forceRefresh = false) {
  if (
    !forceRefresh &&
    cachedVpnRegions.items.length > 0 &&
    Date.now() - cachedVpnRegions.fetchedAt < VPN_REGIONS_TTL_MS
  ) {
    return cachedVpnRegions;
  }

  const dockerState = await listDockerContainers();
  const runningVpn = (dockerState.containers || []).filter(
    c =>
      c.state === 'running' &&
      c.name.startsWith('expressvpn-') &&
      c.name !== 'expressvpn-diagnostic' &&
      c.name !== 'expressvpn-debug'
  );
  // Prefer expressvpn-italy first since it is always running
  runningVpn.sort((a, b) => (a.name === 'expressvpn-italy' ? -1 : b.name === 'expressvpn-italy' ? 1 : 0));

  for (const c of runningVpn) {
    const res = await runCmd(
      'docker',
      ['exec', c.name, '/opt/expressvpn/bin/expressvpnctl', 'get', 'regions'],
      10000
    );
    if (!res.ok || !res.stdout.trim()) continue;
    const seen = new Set();
    const items = [];
    for (const rawLine of res.stdout.split(/\r?\n/)) {
      const id = rawLine.trim().toLowerCase();
      if (!id || seen.has(id) || !REGION_RE.test(id)) continue;
      seen.add(id);
      items.push(formatVpnRegion(id));
    }
    if (items.length > 0) {
      items.sort((a, b) => {
        if (a.id === 'smart') return -1;
        if (b.id === 'smart') return 1;
        return a.label.localeCompare(b.label);
      });
      cachedVpnRegions = { items, fetchedAt: Date.now(), sourceContainer: c.name };
      return cachedVpnRegions;
    }
  }

  return cachedVpnRegions;
}

async function validateLiveVpnRegion(region) {
  const clean = String(region || '').trim().toLowerCase();
  if (!REGION_RE.test(clean)) {
    return { ok: false, error: `Invalid region format "${region}".` };
  }
  const live = await getLiveVpnRegions(false);
  if (live.items.length > 0) {
    const exact = live.items.find(r => r.id === clean);
    if (exact) return { ok: true, region: exact.id };
    // Allow country prefix convenience (e.g. "italy" -> "italy-naples") if unambiguous or first match?
    // Better: resolve exact country prefix only if user chose country shorthand, otherwise reject invalid region clearly!
    const prefixMatch = live.items.find(r => r.id.startsWith(`${clean}-`));
    if (prefixMatch) return { ok: true, region: prefixMatch.id };
    return {
      ok: false,
      error: `Region "${clean}" does not exist in ExpressVPN (${live.items.length} live regions available). Pick a valid region from the list.`,
    };
  }
  return { ok: true, region: clean };
}

async function handleVpnRegions(res, forceRefresh = false) {
  const [live, gwSummary] = await Promise.all([
    getLiveVpnRegions(forceRefresh),
    listVpnGatewaySlots().catch(() => null),
  ]);
  return sendJson(res, 200, {
    success: true,
    regions: live.items,
    count: live.items.length,
    sourceContainer: live.sourceContainer || null,
    gatewaySummary: gwSummary
      ? {
          totalSlots: gwSummary.totalSlots,
          loggedInSlots: gwSummary.loggedInSlots,
          connectedSlots: gwSummary.connectedSlots,
          freeSlots: gwSummary.freeSlots,
          activeRegions: gwSummary.activeRegions,
        }
      : null,
    checkedAt: new Date(live.fetchedAt || Date.now()).toISOString(),
  });
}

const PROTECTED_WORKLOADS = new Set([
  'kopi',
  'kopi.service',
  'nginx',
  'nginx.service',
  'ssh',
  'sshd',
  'cloudflared',
  'cloudflared.service',
  'mailbox-scanner',
  'mailbox-scanner.service',
  'expressvpn-italy',
  'expressvpn-diagnostic',
  'italy',
]);

function isProtectedWorkload(name) {
  const clean = String(name || '').trim().toLowerCase();
  return PROTECTED_WORKLOADS.has(clean) || clean.startsWith('kopi_broker_') || clean.startsWith('vpn-gw-slot');
}

const CORE_SYSTEMD_SERVICES = ['kopi', 'cloudflared', 'mailbox-scanner', 'nginx', 'ssh'];

function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function verifyRequestAuth(req, pathWithQuery, rawBody) {
  const authHeader = String(req.headers['authorization'] || '');
  if (!authHeader.startsWith('Bearer ')) {
    return 'Missing Bearer authorization header.';
  }
  const providedToken = authHeader.slice(7).trim();
  if (!timingSafeEqualStr(providedToken, AUTH_TOKEN)) {
    return 'Invalid authorization token.';
  }

  const tsHeader = String(req.headers['x-agent-timestamp'] || '').trim();
  const sigHeader = String(req.headers['x-agent-signature'] || '').trim().toLowerCase();
  const tsNum = Number(tsHeader);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > MAX_CLOCK_SKEW_SECONDS) {
    return 'Request timestamp expired or invalid.';
  }

  const bodyHash = crypto.createHash('sha256').update(rawBody, 'utf8').digest('hex');
  const canonical = `${tsHeader}.${(req.method || 'GET').toUpperCase()}.${pathWithQuery}.${bodyHash}`;
  const expectedSig = crypto
    .createHmac('sha256', SIGNING_SECRET)
    .update(canonical, 'utf8')
    .digest('hex');

  if (!timingSafeEqualStr(sigHeader, expectedSig)) {
    return 'Invalid request signature.';
  }
  return null;
}

async function runCmd(bin, args, timeoutOrOpts = 15000) {
  const opts =
    typeof timeoutOrOpts === 'number'
      ? { timeoutMs: timeoutOrOpts }
      : timeoutOrOpts && typeof timeoutOrOpts === 'object'
        ? timeoutOrOpts
        : {};
  const timeout = Number(opts.timeoutMs) || 15000;
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      timeout,
      maxBuffer: 4 * 1024 * 1024,
      shell: false,
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
      env: {
        ...process.env,
        PATH: `${process.env.HOME || '/home/ab'}/.wasmer/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`,
        ...(opts.env || {}),
      },
    });
    return { ok: true, stdout: stdout || '', stderr: stderr || '' };
  } catch (err) {
    return {
      ok: false,
      stdout: err?.stdout || '',
      stderr: err?.stderr || err?.message || 'Command failed',
      code: err?.code,
    };
  }
}

function runCmdStreaming(bin, args, opts = {}, onChunk = null) {
  return new Promise(resolve => {
    const timeout = Number(opts.timeoutMs) || 300000;
    const child = spawn(bin, args, {
      shell: false,
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
      env: {
        ...process.env,
        PATH: `${process.env.HOME || '/home/ab'}/.wasmer/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`,
        ...(opts.env || {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {}
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {}
      }, 4000);
    }, timeout);

    const pushBuf = (current, chunk) => {
      const next = current + chunk;
      return next.length > 65536 ? next.slice(-65536) : next;
    };

    child.stdout.on('data', d => {
      const text = d.toString('utf8');
      stdout = pushBuf(stdout, text);
      if (typeof onChunk === 'function') onChunk(text);
    });
    child.stderr.on('data', d => {
      const text = d.toString('utf8');
      stderr = pushBuf(stderr, text);
      if (typeof onChunk === 'function') onChunk(text);
    });

    child.on('error', err => {
      clearTimeout(timer);
      const msg = err?.message || 'Failed to spawn process';
      if (typeof onChunk === 'function') onChunk(`\n${msg}\n`);
      resolve({ ok: false, stdout, stderr: stderr || msg, code: -1 });
    });

    child.on('close', code => {
      clearTimeout(timer);
      if (timedOut) {
        const msg = `\nCommand timed out after ${Math.round(timeout / 1000)}s.\n`;
        if (typeof onChunk === 'function') onChunk(msg);
        resolve({ ok: false, stdout, stderr: (stderr + msg).trim(), code: 124 });
        return;
      }
      resolve({ ok: code === 0, stdout, stderr, code: code ?? -1 });
    });
  });
}

// ============================================================================
// Chunked ZIP Upload Store + Async Background Build Job Runner
// Solves Vercel's 4.5 MB payload limit & 10s-60s timeout + Cloudflare's 100s timeout.
// ============================================================================
const buildJobs = new Map();

function pruneBuildJobs() {
  const now = Date.now();
  for (const [id, job] of buildJobs.entries()) {
    const refTime = job.finishedAt ? Date.parse(job.finishedAt) : Date.parse(job.startedAt);
    if (job.status !== 'running' && now - refTime > 60 * 60 * 1000) {
      buildJobs.delete(id);
    }
  }
  while (buildJobs.size > 30) {
    const oldestKey = buildJobs.keys().next().value;
    if (!oldestKey) break;
    buildJobs.delete(oldestKey);
  }
}

function createBuildJob({ kind, appId, title, meta = {} }) {
  pruneBuildJobs();
  const id = `job-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
  const job = {
    id,
    kind,
    appId,
    title: title || appId,
    status: 'running', // 'running' | 'done' | 'failed'
    stage: 'starting',
    message: '',
    error: '',
    log: '',
    result: null,
    meta,
    startedAt: new Date().toISOString(),
    finishedAt: null,
  };
  buildJobs.set(id, job);
  return job;
}

function appendJobLog(job, text) {
  if (!job || !text) return;
  const clean = redactAgentSecrets(String(text));
  const next = job.log + clean;
  job.log = next.length > 48000 ? next.slice(-48000) : next;
}

function finishBuildJob(job, { ok, message, error, result }) {
  if (!job) return;
  job.status = ok ? 'done' : 'failed';
  job.stage = ok ? 'done' : 'failed';
  job.message = message || (ok ? 'Completed successfully.' : '');
  job.error = ok ? '' : error || 'Build failed.';
  job.result = result || null;
  job.finishedAt = new Date().toISOString();
}

function handleGetJob(res, jobId, claimFinalize = false) {
  if (!JOB_ID_RE.test(jobId)) {
    return sendJson(res, 400, { success: false, error: 'Invalid jobId format.' });
  }
  const job = buildJobs.get(jobId);
  if (!job) {
    return sendJson(res, 404, { success: false, error: 'Build job not found or expired.' });
  }
  let shouldPersist = false;
  if (claimFinalize && job.status !== 'running' && !job.persisted) {
    job.persisted = true;
    shouldPersist = true;
  }
  return sendJson(res, 200, { success: true, job, shouldPersist });
}

function cleanupStaleChunkUploads() {
  try {
    if (!fs.existsSync(CHUNK_UPLOAD_DIR)) return;
    const cutoff = Date.now() - 90 * 60 * 1000;
    for (const entry of fs.readdirSync(CHUNK_UPLOAD_DIR, { withFileTypes: true })) {
      const full = path.join(CHUNK_UPLOAD_DIR, entry.name);
      try {
        const st = fs.statSync(full);
        if (st.mtimeMs < cutoff) {
          fs.rmSync(full, { recursive: true, force: true });
        }
      } catch {}
    }
  } catch {}
}

function handleUploadChunk(res, body) {
  const uploadId = typeof body?.uploadId === 'string' ? body.uploadId.trim() : '';
  const chunkIndex = Number(body?.chunkIndex);
  const totalChunks = Number(body?.totalChunks);
  const chunkBase64 = typeof body?.chunkBase64 === 'string' ? body.chunkBase64 : '';

  if (!UPLOAD_ID_RE.test(uploadId)) {
    return sendJson(res, 400, { success: false, error: 'Invalid uploadId.' });
  }
  if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > 300) {
    return sendJson(res, 400, { success: false, error: 'totalChunks must be between 1 and 300.' });
  }
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= totalChunks) {
    return sendJson(res, 400, { success: false, error: 'Invalid chunkIndex.' });
  }
  if (!chunkBase64 || chunkBase64.length > 8 * 1024 * 1024) {
    return sendJson(res, 400, { success: false, error: 'Chunk payload empty or exceeds 6 MB limit.' });
  }

  cleanupStaleChunkUploads();
  const sessionDir = path.resolve(CHUNK_UPLOAD_DIR, uploadId);
  if (!sessionDir.startsWith(path.resolve(CHUNK_UPLOAD_DIR) + path.sep)) {
    return sendJson(res, 400, { success: false, error: 'Invalid upload path.' });
  }

  const rawBuf = Buffer.from(chunkBase64, 'base64');
  if (rawBuf.length === 0 || rawBuf.length > 6 * 1024 * 1024) {
    return sendJson(res, 400, { success: false, error: 'Decoded chunk size out of range.' });
  }

  fs.mkdirSync(sessionDir, { recursive: true });
  const partName = `part-${String(chunkIndex).padStart(5, '0')}.bin`;
  fs.writeFileSync(path.join(sessionDir, partName), rawBuf);
  fs.writeFileSync(
    path.join(sessionDir, 'meta.json'),
    JSON.stringify({ uploadId, totalChunks, updatedAt: Date.now() })
  );

  return sendJson(res, 200, {
    success: true,
    uploadId,
    chunkIndex,
    totalChunks,
    bytes: rawBuf.length,
  });
}

function assembleChunkedUpload(uploadId, destZipPath) {
  if (!UPLOAD_ID_RE.test(uploadId)) {
    return { ok: false, error: 'Invalid uploadId.' };
  }
  const sessionDir = path.resolve(CHUNK_UPLOAD_DIR, uploadId);
  if (!sessionDir.startsWith(path.resolve(CHUNK_UPLOAD_DIR) + path.sep) || !fs.existsSync(sessionDir)) {
    return { ok: false, error: 'Upload session not found or expired. Please select the ZIP and upload again.' };
  }

  try {
    const metaPath = path.join(sessionDir, 'meta.json');
    if (!fs.existsSync(metaPath)) {
      return { ok: false, error: 'Upload session metadata missing.' };
    }
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    const totalChunks = Number(meta.totalChunks);
    if (!Number.isInteger(totalChunks) || totalChunks < 1) {
      return { ok: false, error: 'Invalid upload chunk count.' };
    }

    let totalBytes = 0;
    const fd = fs.openSync(destZipPath, 'w');
    try {
      for (let i = 0; i < totalChunks; i++) {
        const partPath = path.join(sessionDir, `part-${String(i).padStart(5, '0')}.bin`);
        if (!fs.existsSync(partPath)) {
          return { ok: false, error: `Missing upload chunk ${i + 1} of ${totalChunks}.` };
        }
        const buf = fs.readFileSync(partPath);
        totalBytes += buf.length;
        if (totalBytes > MAX_CHUNKED_ZIP_BYTES) {
          return { ok: false, error: 'Assembled ZIP exceeds the 500 MB safety limit.' };
        }
        fs.writeSync(fd, buf);
      }
    } finally {
      fs.closeSync(fd);
    }

    if (totalBytes < 22) {
      return { ok: false, error: 'Uploaded ZIP file is too small or empty.' };
    }
    return { ok: true, totalBytes };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed assembling uploaded chunks.' };
  } finally {
    try {
      fs.rmSync(sessionDir, { recursive: true, force: true });
    } catch {}
  }
}

async function safeExtractZipToDir(zipPath, outDir, opts = {}) {
  const maxUncompressedMb = Number(opts.maxUncompressedMb) || 1024;
  // Safe Python extraction: skips node_modules/.next/.git/.venv/__pycache__ BEFORE symlink & size checks,
  // supports ZIP64, and strictly blocks Zip Slip (../), absolute paths, and symlinks in actual project source files.
  const pyScript = [
    'import os, sys, zipfile',
    'zpath, outdir, max_mb = sys.argv[1], os.path.realpath(sys.argv[2]), int(sys.argv[3])',
    'SKIP_DIRS = {"__MACOSX", "node_modules", ".next", ".git", ".venv", "venv", "__pycache__", ".cache"}',
    'total = 0',
    'extracted = 0',
    'skipped = 0',
    'if not zipfile.is_zipfile(zpath):',
    '  raise RuntimeError("Uploaded file is not a valid ZIP archive.")',
    'with zipfile.ZipFile(zpath, "r") as zf:',
    '  for info in zf.infolist():',
    '    name = info.filename.replace("\\\\", "/")',
    '    parts = [p for p in name.split("/") if p]',
    '    if not parts or name.endswith(".DS_Store") or any(p in SKIP_DIRS for p in parts):',
    '      skipped += 1',
    '      continue',
    '    if name.startswith("/") or ".." in parts:',
    '      raise RuntimeError("Unsafe path blocked: " + info.filename)',
    '    if (info.external_attr >> 16) & 0o170000 == 0o120000:',
    '      raise RuntimeError("Symlink entry blocked: " + info.filename)',
    '    total += info.file_size',
    '    if total > max_mb * 1024 * 1024:',
    '      raise RuntimeError(f"Uncompressed source exceeds {max_mb} MB limit")',
    '    dest = os.path.realpath(os.path.join(outdir, name))',
    '    if not (dest == outdir or dest.startswith(outdir + os.sep)):',
    '      raise RuntimeError("Path escapes target: " + info.filename)',
    '    if info.is_dir():',
    '      os.makedirs(dest, exist_ok=True)',
    '    else:',
    '      os.makedirs(os.path.dirname(dest), exist_ok=True)',
    '      with zf.open(info, "r") as src, open(dest, "wb") as dst:',
    '        dst.write(src.read())',
    '      extracted += 1',
    'print(f"Extracted {extracted} source file(s), skipped {skipped} ignored cache/dependency entries.")',
  ].join('\n');

  const pyRes = await runCmd('python3', ['-c', pyScript, zipPath, outDir, String(maxUncompressedMb)], 180000);
  if (!pyRes.ok) {
    return { ok: false, error: (pyRes.stderr || pyRes.stdout || 'Safe ZIP extraction failed.').trim() };
  }
  return { ok: true, summary: (pyRes.stdout || '').trim() };
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readRequestBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function getSystemdStatus(unitName) {
  const cleanUnit = unitName.endsWith('.service') ? unitName : `${unitName}.service`;
  const res = await runCmd('systemctl', [
    'show',
    cleanUnit,
    '--property=ActiveState,SubState',
    '--no-pager',
  ]);
  const map = {};
  for (const line of res.stdout.split('\n')) {
    const [k, v] = line.split('=');
    if (k && v !== undefined) map[k.trim()] = v.trim();
  }
  return {
    name: unitName.replace(/\.service$/, ''),
    active: map.ActiveState || 'unknown',
    subState: map.SubState || 'unknown',
  };
}

async function listDockerContainers() {
  const res = await runCmd('docker', [
    'ps',
    '-a',
    '--format',
    '{{.Names}}\t{{.Status}}\t{{.State}}\t{{.Image}}\t{{.Ports}}',
  ]);
  if (!res.ok) return { available: false, containers: [] };
  const containers = res.stdout
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
    .map(line => {
      const [name = '', status = '', state = '', image = '', ports = ''] = line.split('\t');
      return { name, status, state, image, ports };
    });
  return { available: true, containers };
}

async function findDependentContainersForVpn(vpnContainerName) {
  const inspectVpn = await runCmd('docker', ['inspect', '--format', '{{.Id}}', vpnContainerName]);
  const vpnId = inspectVpn.ok ? inspectVpn.stdout.trim() : '';

  const allRes = await runCmd('docker', [
    'ps',
    '-a',
    '--format',
    '{{.Names}}',
  ]);
  if (!allRes.ok) return [];
  const names = allRes.stdout
    .split('\n')
    .map(s => s.trim())
    .filter(s => s && s !== vpnContainerName);

  const dependents = [];
  for (const name of names) {
    const netRes = await runCmd('docker', [
      'inspect',
      '--format',
      '{{.HostConfig.NetworkMode}}',
      name,
    ]);
    if (!netRes.ok) continue;
    const mode = netRes.stdout.trim();
    if (
      mode === `container:${vpnContainerName}` ||
      (vpnId && (mode === `container:${vpnId}` || mode === `container:${vpnId.slice(0, 12)}`))
    ) {
      dependents.push(name);
    }
  }
  return dependents;
}

async function inspectVpnContainer(containerName, containerState) {
  const profileName = containerName.replace(/^expressvpn-/, '');
  const dependentContainers = await findDependentContainersForVpn(containerName);
  const protectedProfile = profileName === 'italy';

  if (containerState !== 'running') {
    return {
      name: profileName,
      containerName,
      containerState,
      status: 'stopped',
      region: '',
      exitIp: '',
      networkLock: 'unknown',
      dependentContainers,
      protectedProfile,
    };
  }

  const statusRes = await runCmd(
    'docker',
    ['exec', containerName, '/opt/expressvpn/bin/expressvpnctl', 'status'],
    10000
  );
  const raw = `${statusRes.stdout}\n${statusRes.stderr}`;

  let status = 'unknown';
  let region = '';
  let networkLock = 'unknown';

  if (/Not logged in/i.test(raw)) {
    status = 'not_logged_in';
  } else if (/Connected to\s+(.+)/i.test(raw)) {
    status = 'connected';
    const m = raw.match(/Connected to\s+([^\r\n]+)/i);
    if (m) region = m[1].trim();
  } else if (/Not connected|Disconnected/i.test(raw)) {
    status = 'disconnected';
  }

  const lockMatch = raw.match(/Network Lock:\s*([^\r\n]+)/i);
  if (lockMatch) networkLock = lockMatch[1].trim();

  let exitIp = '';
  if (status === 'connected') {
    const ipRes = await runCmd(
      'docker',
      ['exec', containerName, 'curl', '-fsS', '--max-time', '5', 'https://api.ipify.org'],
      8000
    );
    if (ipRes.ok) {
      exitIp = ipRes.stdout.trim();
    }
  }

  return {
    name: profileName,
    containerName,
    containerState,
    status,
    region,
    exitIp,
    networkLock,
    dependentContainers,
    protectedProfile,
  };
}

async function getDiskInfo() {
  const res = await runCmd('df', ['-BG', '--output=size,used,avail,pcent', '/']);
  if (!res.ok) return { totalGb: 'n/a', usedGb: 'n/a', availGb: 'n/a', percent: 'n/a' };
  const lines = res.stdout.trim().split('\n');
  const parts = (lines[lines.length - 1] || '').trim().split(/\s+/);
  return {
    totalGb: parts[0] || 'n/a',
    usedGb: parts[1] || 'n/a',
    availGb: parts[2] || 'n/a',
    percent: parts[3] || 'n/a',
  };
}

function readBatteryInfo() {
  const base = '/sys/class/power_supply';
  try {
    if (!fs.existsSync(base)) {
      return { present: false, percent: null, status: 'AC Power', acOnline: true };
    }
    const entries = fs.readdirSync(base);
    let acOnline = null;
    for (const name of entries) {
      if (/^(AC|ADP|ACAD|Mains)/i.test(name)) {
        const onlinePath = path.join(base, name, 'online');
        if (fs.existsSync(onlinePath)) {
          acOnline = fs.readFileSync(onlinePath, 'utf8').trim() === '1';
          break;
        }
      }
    }
    const batName = entries.find(n => /^BAT/i.test(n));
    if (!batName) {
      return { present: false, percent: null, status: 'AC Power', acOnline };
    }
    const batDir = path.join(base, batName);
    const capPath = path.join(batDir, 'capacity');
    const statusPath = path.join(batDir, 'status');
    const rawCap = fs.existsSync(capPath) ? Number(fs.readFileSync(capPath, 'utf8').trim()) : NaN;
    const status = fs.existsSync(statusPath) ? fs.readFileSync(statusPath, 'utf8').trim() : 'Unknown';
    return {
      present: true,
      name: batName,
      percent: Number.isFinite(rawCap) ? Math.max(0, Math.min(100, Math.round(rawCap))) : null,
      status,
      acOnline,
    };
  } catch {
    return { present: false, percent: null, status: 'Unknown', acOnline: null };
  }
}

async function handleHealth(res) {
  const totalMb = Math.round(os.totalmem() / (1024 * 1024));
  const freeMb = Math.round(os.freemem() / (1024 * 1024));
  const usedMb = Math.max(0, totalMb - freeMb);
  const percent = totalMb > 0 ? Math.round((usedMb / totalMb) * 100) : 0;

  const [disk, dockerState, coreServices] = await Promise.all([
    getDiskInfo(),
    listDockerContainers(),
    Promise.all(CORE_SYSTEMD_SERVICES.map(svc => getSystemdStatus(svc))),
  ]);

  const runningContainers = dockerState.containers.filter(c => c.state === 'running').length;
  const battery = readBatteryInfo();

  return sendJson(res, 200, {
    success: true,
    hostname: os.hostname(),
    os: `${os.type()} ${os.release()}`,
    kernel: os.release(),
    arch: os.arch(),
    uptimeSeconds: Math.floor(os.uptime()),
    loadAvg: os.loadavg().map(n => Number(n.toFixed(2))),
    memory: { totalMb, usedMb, freeMb, percent },
    disk,
    battery,
    docker: {
      available: dockerState.available,
      runningContainers,
      totalContainers: dockerState.containers.length,
    },
    coreServices,
    checkedAt: new Date().toISOString(),
  });
}

async function handleInventory(res) {
  const [dockerState, volRes, services] = await Promise.all([
    listDockerContainers(),
    runCmd('docker', ['volume', 'ls', '--format', '{{.Name}}']),
    Promise.all(CORE_SYSTEMD_SERVICES.map(svc => getSystemdStatus(svc))),
  ]);

  const volumes = volRes.ok
    ? volRes.stdout
        .split('\n')
        .map(s => s.trim())
        .filter(Boolean)
    : [];

  const vpnCliAvailable = fs.existsSync('/usr/local/bin/vpn');

  return sendJson(res, 200, {
    success: true,
    containers: dockerState.containers,
    volumes,
    services,
    vpnCliAvailable,
    checkedAt: new Date().toISOString(),
  });
}

async function handleListVpnProfiles(res) {
  const dockerState = await listDockerContainers();
  if (!dockerState.available) {
    return sendJson(res, 503, { success: false, error: 'Docker daemon is unavailable.' });
  }
  const vpnContainers = dockerState.containers.filter(c => c.name.startsWith('expressvpn-'));
  const profiles = await Promise.all(
    vpnContainers.map(c => inspectVpnContainer(c.name, c.state))
  );
  return sendJson(res, 200, {
    success: true,
    profiles,
    checkedAt: new Date().toISOString(),
  });
}

async function handleVpnCreate(res, body) {
  const profile = String(body?.profile || '').trim().toLowerCase();
  const region = String(body?.region || '').trim().toLowerCase();
  if (!PROFILE_RE.test(profile) || !REGION_RE.test(region)) {
    return sendJson(res, 400, { success: false, error: 'Invalid VPN profile name or region.' });
  }
  const run = await runCmd('/usr/local/bin/vpn', ['create', profile, region], 30000);
  if (!run.ok) {
    return sendJson(res, 400, { success: false, error: run.stderr || run.stdout || 'Failed to create VPN profile.' });
  }
  return sendJson(res, 200, { success: true, message: `Created VPN profile "${profile}" (${region}).` });
}

async function handleVpnLogin(res, profile, body) {
  const cleanProfile = profile.trim().toLowerCase();
  const activationCode = String(body?.activationCode || '').trim();
  if (!PROFILE_RE.test(cleanProfile)) {
    return sendJson(res, 400, { success: false, error: 'Invalid VPN profile name.' });
  }
  if (!activationCode || activationCode.length < 10 || activationCode.length > 128) {
    return sendJson(res, 400, { success: false, error: 'Invalid ExpressVPN activation code.' });
  }

  const containerName = `expressvpn-${cleanProfile}`;
  // Pass activation code strictly via stdin -> ephemeral 0600 file inside container (never argv / logs)
  const outcome = await runExpressVpnContainerLogin(containerName, activationCode);

  if (!outcome.ok) {
    return sendJson(res, 400, { success: false, error: outcome.error || 'VPN login failed.' });
  }
  return sendJson(res, 200, {
    success: true,
    message: `Authenticated VPN profile "${cleanProfile}".`,
  });
}

async function handleVpnConnect(res, profile, body) {
  const cleanProfile = profile.trim().toLowerCase();
  const rawRegion = String(body?.region || '').trim().toLowerCase();
  if (!PROFILE_RE.test(cleanProfile)) {
    return sendJson(res, 400, { success: false, error: 'Invalid VPN profile name.' });
  }
  const check = await validateLiveVpnRegion(rawRegion);
  if (!check.ok || !check.region) {
    return sendJson(res, 400, { success: false, error: check.error || 'Invalid VPN region.' });
  }
  const region = check.region;
  const containerName = `expressvpn-${cleanProfile}`;
  const run = await runCmd(
    'docker',
    ['exec', containerName, '/opt/expressvpn/bin/expressvpnctl', 'connect', region],
    25000
  );
  if (!run.ok) {
    return sendJson(res, 400, {
      success: false,
      error: run.stderr || run.stdout || `Could not connect "${cleanProfile}" to ${region}.`,
    });
  }
  const inspected = await inspectVpnContainer(containerName, 'running');
  return sendJson(res, 200, {
    success: true,
    message: `Connected "${cleanProfile}" to ${inspected.region || region}.`,
    exitIp: inspected.exitIp,
  });
}

async function handleVpnLogout(res, profile) {
  const cleanProfile = profile.trim().toLowerCase();
  if (!PROFILE_RE.test(cleanProfile)) {
    return sendJson(res, 400, { success: false, error: 'Invalid VPN profile.' });
  }
  if (cleanProfile === 'italy') {
    return sendJson(res, 403, {
      success: false,
      error: 'Refused: "italy" (expressvpn-italy) is protected because Mailbox Scanner depends on it.',
    });
  }
  const containerName = `expressvpn-${cleanProfile}`;
  const dependents = await findDependentContainersForVpn(containerName);
  if (dependents.length > 0) {
    return sendJson(res, 409, {
      success: false,
      error: `Refused: dependent containers are attached to ${containerName}: ${dependents.join(', ')}`,
    });
  }
  const run = await runCmd(
    'docker',
    ['exec', containerName, '/opt/expressvpn/bin/expressvpnctl', 'logout'],
    15000
  );
  if (!run.ok) {
    return sendJson(res, 400, { success: false, error: run.stderr || 'Logout failed.' });
  }
  return sendJson(res, 200, { success: true, message: `Logged out VPN profile "${cleanProfile}".` });
}

async function handleVpnDelete(res, profile) {
  const cleanProfile = profile.trim().toLowerCase();
  if (!PROFILE_RE.test(cleanProfile)) {
    return sendJson(res, 400, { success: false, error: 'Invalid VPN profile.' });
  }
  if (cleanProfile === 'italy') {
    return sendJson(res, 403, {
      success: false,
      error: 'Refused: "italy" (expressvpn-italy) is protected because Mailbox Scanner depends on it.',
    });
  }
  const containerName = `expressvpn-${cleanProfile}`;
  const dependents = await findDependentContainersForVpn(containerName);
  if (dependents.length > 0) {
    return sendJson(res, 409, {
      success: false,
      error: `Cannot delete ${containerName} while dependent containers use it: ${dependents.join(', ')}`,
    });
  }
  // Best-effort logout to free ExpressVPN device slot before removal
  await runCmd(
    'docker',
    ['exec', containerName, '/opt/expressvpn/bin/expressvpnctl', 'logout'],
    10000
  );
  await runCmd('docker', ['rm', '-f', containerName], 15000);
  await runCmd(
    'docker',
    ['volume', 'rm', `${containerName}-config`, `${containerName}-data`],
    15000
  );
  return sendJson(res, 200, {
    success: true,
    message: `Removed ${containerName} and its dedicated volumes.`,
  });
}

// ============================================================================
// Dynamic Layer-3 Multi-Tenant VPN Gateway Slots (vpn-gw-slot1..30)
// ============================================================================
let vpnSlotMutexChain = Promise.resolve();
function withVpnSlotMutex(fn) {
  const next = vpnSlotMutexChain.then(fn, fn);
  vpnSlotMutexChain = next.catch(() => {});
  return next;
}

function parseVpnSlotNumber(raw) {
  const s = String(raw ?? '').trim().toLowerCase().replace(/^vpn-gw-/, '').replace(/^slot/, '');
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isInteger(n) && n >= 1 && n <= 30 ? n : null;
}

function runExpressVpnContainerLogin(containerName, activationCode) {
  return new Promise(resolve => {
    const child = spawn(
      'docker',
      [
        'exec',
        '-i',
        containerName,
        'sh',
        '-c',
        'umask 077; f="$(mktemp /tmp/evpn-login.XXXXXX)"; cat > "$f"; /opt/expressvpn/bin/expressvpnctl login "$f"; r=$?; rm -f "$f"; exit $r',
      ],
      { shell: false, stdio: ['pipe', 'pipe', 'pipe'] }
    );
    let stderr = '';
    let stdout = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      resolve({ ok: false, error: 'VPN login timed out.' });
    }, 25000);

    child.stdout.on('data', chunk => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', chunk => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', err => {
      clearTimeout(timer);
      resolve({ ok: false, error: err.message });
    });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve({ ok: true });
      else resolve({ ok: false, error: (stderr || stdout).trim() || `VPN login exited with code ${code}` });
    });

    child.stdin.write(`${activationCode}\n`);
    child.stdin.end();
  });
}

async function listAttachedTenantsOnSlot(slotNum) {
  const netName = `vpn-net-slot${slotNum}`;
  const res = await runCmd(
    'docker',
    ['network', 'inspect', '-f', '{{range .Containers}}{{.Name}}|{{.IPv4Address}}\n{{end}}', netName],
    6000
  );
  if (!res.ok) return [];
  const items = [];
  for (const line of res.stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [name, cidr] = trimmed.split('|');
    if (name && name.startsWith('tenant-')) {
      items.push({ name, ip: (cidr || '').split('/')[0] });
    }
  }
  return items;
}

async function inspectVpnGatewaySlot(slotNum, containerState = 'running') {
  const containerName = `vpn-gw-slot${slotNum}`;
  const tenantNetwork = `vpn-net-slot${slotNum}`;
  const transitNetwork = `vpn-transit-slot${slotNum}`;
  const subnet = `172.30.${slotNum}.0/24`;
  const gatewayIp = `172.31.${slotNum}.2`;
  const attached = await listAttachedTenantsOnSlot(slotNum);
  const attachedTenants = attached.map(a => a.name);

  if (containerState !== 'running') {
    return {
      slot: slotNum,
      name: `slot${slotNum}`,
      containerName,
      tenantNetwork,
      transitNetwork,
      subnet,
      gatewayIp,
      containerState,
      status: 'stopped',
      loggedIn: false,
      region: '',
      exitIp: '',
      tunUp: false,
      dnsServer: '',
      attachedTenants,
    };
  }

  const [stRes, tunRes, dnsRes] = await Promise.all([
    runCmd('docker', ['exec', containerName, '/opt/expressvpn/bin/expressvpnctl', 'status'], 8000),
    runCmd('docker', ['exec', containerName, 'ip', 'link', 'show', 'tun0'], 5000),
    runCmd(
      'docker',
      ['exec', containerName, 'awk', '/^nameserver[[:space:]]+/{print $2}', '/etc/resolv.conf'],
      5000
    ),
  ]);

  const raw = `${stRes.stdout}\n${stRes.stderr}`.trim();
  const tunUp = Boolean(tunRes.ok);
  const dnsLines = (dnsRes.ok ? dnsRes.stdout : '')
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(ip => ip && !ip.startsWith('127.') && !/^172\.(17|28|30|31)\./.test(ip));
  const dnsServer = dnsLines[0] || '';

  let status = 'unknown';
  let loggedIn = true;
  let region = '';
  let exitIp = '';

  const connMatch = raw.match(/Connected to\s+([^\r\n]+)/i);
  if (connMatch) {
    status = 'connected';
    region = connMatch[1].trim().toLowerCase();
  } else if (/Not logged in/i.test(raw)) {
    status = 'not_logged_in';
    loggedIn = false;
  } else if (/Disconnected|Not connected/i.test(raw)) {
    status = 'disconnected';
  } else if (/Connecting|Reconnecting/i.test(raw)) {
    status = 'connecting';
  }

  if (status === 'connected') {
    const ipRes = await runCmd(
      'docker',
      ['exec', containerName, '/opt/expressvpn/bin/expressvpnctl', 'get', 'vpnip'],
      6000
    );
    const candidate = (ipRes.stdout || '').trim();
    if (IP_OUTPUT_RE.test(candidate)) exitIp = candidate;
  }

  return {
    slot: slotNum,
    name: `slot${slotNum}`,
    containerName,
    tenantNetwork,
    transitNetwork,
    subnet,
    gatewayIp,
    containerState,
    status,
    loggedIn,
    region,
    exitIp,
    tunUp,
    dnsServer,
    attachedTenants,
  };
}

async function listVpnGatewaySlots() {
  const dockerState = await listDockerContainers();
  if (!dockerState.available) {
    return {
      available: false,
      slots: [],
      totalSlots: 0,
      loggedInSlots: 0,
      connectedSlots: 0,
      freeSlots: 0,
      activeRegions: [],
    };
  }
  const gwContainers = dockerState.containers
    .map(c => ({ container: c, slot: parseVpnSlotNumber(c.name) }))
    .filter(x => x.container.name.startsWith('vpn-gw-slot') && x.slot !== null)
    .sort((a, b) => a.slot - b.slot);

  const slots = await Promise.all(
    gwContainers.map(x => inspectVpnGatewaySlot(x.slot, x.container.state))
  );

  const loggedInSlots = slots.filter(s => s.containerState === 'running' && s.loggedIn).length;
  const connectedSlots = slots.filter(s => s.status === 'connected' && s.tunUp).length;
  const freeSlots = slots.filter(
    s => s.containerState === 'running' && s.loggedIn && s.attachedTenants.length === 0
  ).length;
  const activeRegions = Array.from(
    new Set(slots.filter(s => s.status === 'connected' && s.tunUp && s.region).map(s => s.region))
  );

  return {
    available: true,
    slots,
    totalSlots: slots.length,
    loggedInSlots,
    connectedSlots,
    freeSlots,
    activeRegions,
  };
}

async function ensureVpnGatewaySlotReady(slotNum) {
  const state = await inspectVpnGatewaySlot(slotNum, 'running');
  if (state.status !== 'connected' || !state.tunUp) {
    return {
      ok: false,
      state,
      error: `Fail-closed block: vpn-gw-slot${slotNum} is ${state.status} (tun0 ${state.tunUp ? 'up' : 'down'}).`,
    };
  }
  await runCmd(
    'docker',
    ['exec', `vpn-gw-slot${slotNum}`, '/usr/local/sbin/vpn-gw-entrypoint', '--sync-only'],
    8000
  );
  return { ok: true, state };
}

async function connectVpnGatewaySlot(slotNum, region, emitLog = null) {
  const containerName = `vpn-gw-slot${slotNum}`;
  emitLog?.(`==> Connecting ${containerName} to ExpressVPN region "${region}"...\n`);
  await runCmd(
    'docker',
    ['exec', containerName, '/opt/expressvpn/bin/expressvpnctl', 'disconnect'],
    12000
  );
  const connRes = await runCmd(
    'docker',
    ['exec', containerName, '/opt/expressvpn/bin/expressvpnctl', 'connect', region],
    30000
  );
  if (!connRes.ok) {
    return {
      ok: false,
      error: connRes.stderr || connRes.stdout || `Could not connect ${containerName} to ${region}.`,
    };
  }

  let live = null;
  for (let i = 0; i < 12; i += 1) {
    live = await inspectVpnGatewaySlot(slotNum, 'running');
    if (live.status === 'connected' && live.tunUp && live.dnsServer) break;
    await new Promise(r => setTimeout(r, 1500));
  }

  await runCmd(
    'docker',
    ['exec', containerName, '/usr/local/sbin/vpn-gw-entrypoint', '--sync-only'],
    8000
  );
  live = await inspectVpnGatewaySlot(slotNum, 'running');
  if (live.status !== 'connected' || !live.tunUp) {
    return {
      ok: false,
      error: `Fail-closed block: ${containerName} did not establish tun0 for "${region}" (status: ${live.status}).`,
      state: live,
    };
  }
  return { ok: true, state: live };
}

async function allocateFreeVpnSlotIp(slotNum, preferredIp = '', slug = '') {
  const prefix = `172.30.${slotNum}.`;
  const used = new Set();

  const attached = await listAttachedTenantsOnSlot(slotNum);
  for (const item of attached) {
    if (slug && item.name === `tenant-${slug}`) continue;
    if (item.ip && item.ip.startsWith(prefix)) used.add(item.ip);
  }

  const routes = loadTenantRoutes();
  for (const entry of Object.values(routes)) {
    if (slug && entry?.slug === slug) continue;
    if (typeof entry?.host === 'string' && entry.host.startsWith(prefix)) {
      used.add(entry.host);
    }
  }

  if (preferredIp && preferredIp.startsWith(prefix)) {
    const last = Number(preferredIp.slice(prefix.length));
    if (Number.isInteger(last) && last >= 10 && last <= 250 && !used.has(preferredIp)) {
      return preferredIp;
    }
  }

  for (let hostOctet = 10; hostOctet <= 250; hostOctet += 1) {
    const candidate = `${prefix}${hostOctet}`;
    if (!used.has(candidate)) return candidate;
  }
  return null;
}

async function resolveOrAssignVpnGatewaySlot(requestedRegionRaw, slug, emitLog = null) {
  return withVpnSlotMutex(async () => {
    const check = await validateLiveVpnRegion(requestedRegionRaw);
    if (!check.ok || !check.region) {
      return { ok: false, status: 400, error: check.error || 'Invalid VPN region.' };
    }
    const targetRegion = check.region;
    const inventory = await listVpnGatewaySlots();
    if (!inventory.available) {
      return { ok: false, status: 503, error: 'Docker daemon is unavailable.' };
    }

    const runningLoggedIn = inventory.slots.filter(s => s.containerState === 'running' && s.loggedIn);
    if (runningLoggedIn.length === 0) {
      return {
        ok: false,
        status: 503,
        error:
          'No authenticated VPN gateway slots (vpn-gw-slot1..N) are online yet. Create and log in a gateway slot in Admin -> Hosting -> VPN.',
      };
    }

    // 1. Reuse an already-connected slot matching the exact requested region (unlimited apps share 1 slot)
    const warmMatch = runningLoggedIn.find(
      s => s.status === 'connected' && s.tunUp && s.region === targetRegion
    );
    if (warmMatch) {
      const verified = await ensureVpnGatewaySlotReady(warmMatch.slot);
      if (verified.ok) {
        emitLog?.(`==> Reusing live VPN gateway slot ${warmMatch.slot} (${warmMatch.region}, IP ${warmMatch.exitIp || 'active'}).\n`);
        return { ok: true, slot: verified.state, switched: false };
      }
    }

    // 2. Auto-switch a free logged-in slot (0 OTHER attached tenants) to the customer's chosen region
    const selfContainer = `tenant-${slug}`;
    const freeCandidates = runningLoggedIn
      .filter(s => s.attachedTenants.filter(name => name !== selfContainer).length === 0)
      .sort((a, b) => {
        // Prefer disconnected/idle slots first before switching a connected idle slot
        const aScore = a.status === 'connected' ? 1 : 0;
        const bScore = b.status === 'connected' ? 1 : 0;
        return aScore - bScore || a.slot - b.slot;
      });

    if (freeCandidates.length > 0) {
      const chosen = freeCandidates[0];
      const conn = await connectVpnGatewaySlot(chosen.slot, targetRegion, emitLog);
      if (!conn.ok) {
        return { ok: false, status: 503, error: conn.error };
      }
      emitLog?.(`==> Assigned VPN gateway slot ${chosen.slot} -> ${conn.state.region} (exit IP ${conn.state.exitIp || 'active'}).\n`);
      return { ok: true, slot: conn.state, switched: true };
    }

    // 3. All logged-in slots currently serve other active customer regions
    const activeList = inventory.activeRegions.length > 0 ? inventory.activeRegions.join(', ') : 'none';
    return {
      ok: false,
      status: 503,
      error: `All ${runningLoggedIn.length} VPN gateway slot(s) are currently serving other active regions (${activeList}). Pick one of those active regions for instant deploy, or add another gateway slot in Admin.`,
    };
  });
}

async function handleListVpnGateways(res) {
  const inventory = await listVpnGatewaySlots();
  if (!inventory.available) {
    return sendJson(res, 503, { success: false, error: 'Docker daemon is unavailable.' });
  }
  return sendJson(res, 200, {
    success: true,
    ...inventory,
    checkedAt: new Date().toISOString(),
  });
}

async function handleVpnGatewayLogin(res, rawSlot, body) {
  const slotNum = parseVpnSlotNumber(rawSlot);
  if (!slotNum) {
    return sendJson(res, 400, { success: false, error: 'Invalid gateway slot number (use 1..30).' });
  }
  const activationCode = String(body?.activationCode || '').trim();
  if (!activationCode || activationCode.length < 10 || activationCode.length > 128) {
    return sendJson(res, 400, { success: false, error: 'Invalid ExpressVPN activation code.' });
  }
  const containerName = `vpn-gw-slot${slotNum}`;
  const outcome = await runExpressVpnContainerLogin(containerName, activationCode);
  if (!outcome.ok) {
    return sendJson(res, 400, { success: false, error: outcome.error || 'Gateway login failed.' });
  }
  await runCmd('docker', ['exec', containerName, '/opt/expressvpn/bin/expressvpnctl', 'background', 'enable'], 8000);
  await runCmd('docker', ['exec', containerName, '/opt/expressvpn/bin/expressvpnctl', 'set', 'allowlan', 'true'], 8000);
  const state = await inspectVpnGatewaySlot(slotNum, 'running');
  return sendJson(res, 200, {
    success: true,
    message: `Authenticated ${containerName}.`,
    slot: state,
  });
}

async function handleVpnGatewayConnect(res, rawSlot, body) {
  const slotNum = parseVpnSlotNumber(rawSlot);
  if (!slotNum) {
    return sendJson(res, 400, { success: false, error: 'Invalid gateway slot number (use 1..30).' });
  }
  const rawRegion = String(body?.region || '').trim().toLowerCase();
  const force = Boolean(body?.force);
  const check = await validateLiveVpnRegion(rawRegion);
  if (!check.ok || !check.region) {
    return sendJson(res, 400, { success: false, error: check.error || 'Invalid VPN region.' });
  }
  const current = await inspectVpnGatewaySlot(slotNum, 'running');
  if (current.attachedTenants.length > 0 && current.region !== check.region && !force) {
    return sendJson(res, 409, {
      success: false,
      error: `Refused: vpn-gw-slot${slotNum} has active tenants (${current.attachedTenants.join(', ')}) on "${current.region}".`,
    });
  }
  const conn = await connectVpnGatewaySlot(slotNum, check.region);
  if (!conn.ok) {
    return sendJson(res, 400, { success: false, error: conn.error });
  }
  return sendJson(res, 200, {
    success: true,
    message: `Connected vpn-gw-slot${slotNum} to ${conn.state.region}${conn.state.exitIp ? ` (${conn.state.exitIp})` : ''}.`,
    slot: conn.state,
  });
}

async function handleVpnGatewayDisconnect(res, rawSlot, body) {
  const slotNum = parseVpnSlotNumber(rawSlot);
  if (!slotNum) {
    return sendJson(res, 400, { success: false, error: 'Invalid gateway slot number (use 1..30).' });
  }
  const force = Boolean(body?.force);
  const current = await inspectVpnGatewaySlot(slotNum, 'running');
  if (current.attachedTenants.length > 0 && !force) {
    return sendJson(res, 409, {
      success: false,
      error: `Refused: vpn-gw-slot${slotNum} has active tenants (${current.attachedTenants.join(', ')}).`,
    });
  }
  const containerName = `vpn-gw-slot${slotNum}`;
  await runCmd('docker', ['exec', containerName, '/opt/expressvpn/bin/expressvpnctl', 'disconnect'], 15000);
  await runCmd('docker', ['exec', containerName, '/usr/local/sbin/vpn-gw-entrypoint', '--sync-only'], 8000);
  const state = await inspectVpnGatewaySlot(slotNum, 'running');
  return sendJson(res, 200, {
    success: true,
    message: `Disconnected ${containerName}.`,
    slot: state,
  });
}

async function handleVpnGatewayLogout(res, rawSlot) {
  const slotNum = parseVpnSlotNumber(rawSlot);
  if (!slotNum) {
    return sendJson(res, 400, { success: false, error: 'Invalid gateway slot number (use 1..30).' });
  }
  const current = await inspectVpnGatewaySlot(slotNum, 'running');
  if (current.attachedTenants.length > 0) {
    return sendJson(res, 409, {
      success: false,
      error: `Refused: vpn-gw-slot${slotNum} has active tenants (${current.attachedTenants.join(', ')}).`,
    });
  }
  const containerName = `vpn-gw-slot${slotNum}`;
  const run = await runCmd('docker', ['exec', containerName, '/opt/expressvpn/bin/expressvpnctl', 'logout'], 15000);
  await runCmd('docker', ['exec', containerName, '/usr/local/sbin/vpn-gw-entrypoint', '--sync-only'], 8000);
  if (!run.ok) {
    return sendJson(res, 400, { success: false, error: run.stderr || 'Gateway logout failed.' });
  }
  const state = await inspectVpnGatewaySlot(slotNum, 'running');
  return sendJson(res, 200, {
    success: true,
    message: `Logged out ${containerName} (ExpressVPN device slot freed).`,
    slot: state,
  });
}

async function handleProjectAction(res, target, action, body) {
  if (!TARGET_RE.test(target)) {
    return sendJson(res, 400, { success: false, error: 'Invalid project target name.' });
  }
  const runtimeType = body?.runtimeType === 'systemd' ? 'systemd' : 'docker';
  const vpnProfile = typeof body?.vpnProfile === 'string' ? body.vpnProfile.trim().toLowerCase() : '';
  const confirmProtected = Boolean(body?.confirmProtected);

  if (PROTECTED_WORKLOADS.has(target.toLowerCase()) && !confirmProtected) {
    return sendJson(res, 403, {
      success: false,
      error: `"${target}" is a protected server workload. Explicit confirmation is required before running ${action}.`,
    });
  }

  // Fail-closed invariant: refuse starting a VPN-dependent Docker container unless VPN is Connected
  if (runtimeType === 'docker' && (action === 'start' || action === 'restart')) {
    const netInspect = await runCmd('docker', ['inspect', '--format', '{{.HostConfig.NetworkMode}}', target], 6000);
    const slotMatch = netInspect.ok ? netInspect.stdout.trim().match(/^vpn-net-slot(\d+)$/) : null;
    if (slotMatch) {
      const check = await ensureVpnGatewaySlotReady(Number(slotMatch[1]));
      if (!check.ok) {
        return sendJson(res, 409, { success: false, error: check.error });
      }
    } else if (vpnProfile) {
      if (!PROFILE_RE.test(vpnProfile)) {
        return sendJson(res, 400, { success: false, error: 'Invalid VPN profile name.' });
      }
      const vpnState = await inspectVpnContainer(`expressvpn-${vpnProfile}`, 'running');
      if (vpnState.status !== 'connected') {
        return sendJson(res, 409, {
          success: false,
          error: `Fail-closed guard: Refused to ${action} "${target}" because expressvpn-${vpnProfile} is "${vpnState.status}" (must be connected).`,
        });
      }
    }
  }

  if (runtimeType === 'systemd') {
    const unit = target.endsWith('.service') ? target : `${target}.service`;
    const run = await runCmd('systemctl', [action, unit], 20000);
    if (!run.ok) {
      return sendJson(res, 400, { success: false, error: run.stderr || `systemctl ${action} failed.` });
    }
    return sendJson(res, 200, { success: true, message: `Executed systemctl ${action} ${unit}.` });
  }

  const run = await runCmd('docker', [action, target], 20000);
  if (!run.ok) {
    return sendJson(res, 400, { success: false, error: run.stderr || `docker ${action} failed.` });
  }
  return sendJson(res, 200, { success: true, message: `Executed docker ${action} ${target}.` });
}

async function handleProjectLogs(res, target, runtimeType, lines) {
  if (!TARGET_RE.test(target)) {
    return sendJson(res, 400, { success: false, error: 'Invalid target name.' });
  }
  const safeLines = Math.max(10, Math.min(200, Number(lines) || 80));

  if (runtimeType === 'systemd') {
    const unit = target.endsWith('.service') ? target : `${target}.service`;
    const run = await runCmd(
      'journalctl',
      ['-u', unit, '-n', String(safeLines), '--no-pager', '--output=short-iso'],
      10000
    );
    if (!run.ok) {
      return sendJson(res, 400, { success: false, error: run.stderr || 'Failed to read journal logs.' });
    }
    return sendJson(res, 200, { success: true, logs: run.stdout });
  }

  const run = await runCmd('docker', ['logs', '--tail', String(safeLines), target], 10000);
  if (!run.ok) {
    return sendJson(res, 400, { success: false, error: run.stderr || 'Failed to read container logs.' });
  }
  return sendJson(res, 200, {
    success: true,
    logs: [run.stdout, run.stderr].filter(Boolean).join('\n'),
  });
}

async function handleProjectEgressCheck(res, containerName) {
  if (!TARGET_RE.test(containerName)) {
    return sendJson(res, 400, { success: false, error: 'Invalid container name.' });
  }
  const netRes = await runCmd('docker', [
    'inspect',
    '--format',
    '{{.HostConfig.NetworkMode}}',
    containerName,
  ]);
  if (!netRes.ok) {
    return sendJson(res, 404, { success: false, error: `Container "${containerName}" not found.` });
  }
  const networkMode = netRes.stdout.trim();

  // Verify outbound IP from INSIDE the target application container across any base image
  const probes = [
    ['exec', containerName, 'curl', '-fsS', '--max-time', '6', 'https://api.ipify.org'],
    ['exec', containerName, 'wget', '-qO-', '--timeout=6', 'https://api.ipify.org'],
    [
      'exec',
      containerName,
      'node',
      '-e',
      "fetch('https://api.ipify.org').then(r=>r.text()).then(t=>process.stdout.write(t.trim()))",
    ],
    [
      'exec',
      containerName,
      'python3',
      '-c',
      "import urllib.request; print(urllib.request.urlopen('https://api.ipify.org', timeout=6).read().decode().strip())",
    ],
    [
      'exec',
      containerName,
      'bash',
      '-c',
      'exec 3<>/dev/tcp/api.ipify.org/80 && printf "GET / HTTP/1.0\\r\\nHost: api.ipify.org\\r\\nConnection: close\\r\\n\\r\\n" >&3 && cat <&3 | tr -d "\\r" | tail -n 1',
    ],
  ];

  let exitIp = '';
  for (const args of probes) {
    const r = await runCmd('docker', args, 10000);
    const candidate = (r.stdout || '').trim().split(/\r?\n/).pop()?.trim() || '';
    if (r.ok && IP_OUTPUT_RE.test(candidate)) {
      exitIp = candidate;
      break;
    }
  }

  if (!exitIp) {
    return sendJson(res, 502, {
      success: false,
      error: `Could not query outbound IP inside "${containerName}" (container stopped, network disconnected, or blocked).`,
    });
  }

  return sendJson(res, 200, {
    success: true,
    containerName,
    exitIp,
    networkMode,
    checkedAt: new Date().toISOString(),
  });
}

async function handleDomainProbe(res, body) {
  const port = Number(body?.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    return sendJson(res, 400, { success: false, error: 'Port must be an integer between 1024 and 65535.' });
  }
  const started = Date.now();
  try {
    // Strictly loopback only — prevents SSRF to external or LAN targets
    const r = await fetch(`http://127.0.0.1:${port}/`, {
      method: 'HEAD',
      signal: AbortSignal.timeout(4000),
      redirect: 'manual',
    });
    return sendJson(res, 200, {
      success: true,
      port,
      reachable: true,
      httpStatus: r.status,
      latencyMs: Date.now() - started,
    });
  } catch {
    return sendJson(res, 200, {
      success: true,
      port,
      reachable: false,
      latencyMs: Date.now() - started,
    });
  }
}

function ensureTenantConfigFiles() {
  const cfgDir = '/home/ab/hosted-tenants/.tenant-configs';
  fs.mkdirSync(cfgDir, { recursive: true });

  const phpIniPath = path.join(cfgDir, 'php-security.ini');
  fs.writeFileSync(
    phpIniPath,
    [
      'expose_php = Off',
      'allow_url_include = Off',
      'display_errors = Off',
      'log_errors = On',
      'open_basedir = /var/www/html:/tmp',
      'disable_functions = exec,passthru,shell_exec,system,proc_open,popen,pcntl_exec,curl_multi_exec,show_source,highlight_file',
    ].join('\n') + '\n'
  );

  const phpApacheConf = path.join(cfgDir, 'php-htaccess.conf');
  fs.writeFileSync(
    phpApacheConf,
    [
      '<Directory /var/www/html>',
      '  Options -Indexes +FollowSymLinks',
      '  AllowOverride All',
      '  Require all granted',
      '</Directory>',
    ].join('\n') + '\n'
  );

  const staticHttpdConf = path.join(cfgDir, 'static-htaccess.conf');
  fs.writeFileSync(
    staticHttpdConf,
    [
      'LoadModule rewrite_module modules/mod_rewrite.so',
      'LoadModule headers_module modules/mod_headers.so',
      'LoadModule expires_module modules/mod_expires.so',
      '<Directory "/usr/local/apache2/htdocs">',
      '  Options -Indexes +FollowSymLinks',
      '  AllowOverride All',
      '  Require all granted',
      '</Directory>',
    ].join('\n') + '\n'
  );

  return { phpIniPath, phpApacheConf, staticHttpdConf };
}

function loadTenantRoutes() {
  try {
    if (!fs.existsSync(ROUTES_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(ROUTES_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveTenantRoute(hostname, targetHost, targetPort, slug) {
  fs.mkdirSync(TENANT_BASE_DIR, { recursive: true });
  const routes = loadTenantRoutes();
  routes[hostname] = {
    host: targetHost,
    port: Number(targetPort),
    slug,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(ROUTES_FILE, JSON.stringify(routes, null, 2) + '\n', { mode: 0o640 });
}

async function allocateFreeTenantPort(requestedPort, hostname) {
  const used = new Set(RESERVED_PORTS);
  const routes = loadTenantRoutes();
  for (const [host, entry] of Object.entries(routes)) {
    if (hostname && host === hostname && entry?.port) return Number(entry.port);
    if (entry?.port) used.add(Number(entry.port));
  }

  const psPorts = await runCmd('docker', ['ps', '-a', '--format', '{{.Ports}}'], 5000);
  if (psPorts.ok) {
    for (const m of psPorts.stdout.matchAll(/127\.0\.0\.1:(\d+)->/g)) {
      used.add(Number(m[1]));
    }
  }

  if (
    Number.isInteger(requestedPort) &&
    requestedPort >= 3200 &&
    requestedPort <= 3999 &&
    !used.has(requestedPort)
  ) {
    return requestedPort;
  }

  for (let p = 3200; p <= 3999; p += 1) {
    if (!used.has(p)) return p;
  }
  return null;
}

function unwrapSingleRootFolder(dir) {
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter(e => e.name !== '__MACOSX' && e.name !== '.DS_Store');
  if (entries.length === 1 && entries[0].isDirectory()) {
    const nestedDir = path.join(dir, entries[0].name);
    for (const child of fs.readdirSync(nestedDir)) {
      fs.renameSync(path.join(nestedDir, child), path.join(dir, child));
    }
    fs.rmdirSync(nestedDir);
  }
}

function resolveTenantNodeMajor(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '22';
  if (s.includes('hydrogen')) return '18';
  if (s.includes('iron')) return '20';
  if (s.includes('jod')) return '22';
  const m = s.match(/(\d{2})/);
  if (!m) return '22';
  const n = Number(m[1]);
  if ([18, 20, 22, 24].includes(n)) return String(n);
  if (n <= 18) return '18';
  if (n <= 20) return '20';
  if (n <= 22) return '22';
  return '24';
}

function resolveTenantPythonMinor(raw) {
  const s = String(raw || '').trim().toLowerCase();
  const m = s.match(/3\.(\d{1,2})/);
  if (!m) return '3.12';
  const minor = Number(m[1]);
  const tag = `3.${minor}`;
  if (['3.9', '3.10', '3.11', '3.12', '3.13'].includes(tag)) return tag;
  return minor <= 9 ? '3.9' : '3.13';
}

function resolveTenantPhpMinor(raw) {
  const s = String(raw || '').trim().toLowerCase();
  const m = s.match(/8\.(\d)/);
  if (!m) return '8.3';
  const tag = `8.${m[1]}`;
  if (['8.1', '8.2', '8.3', '8.4'].includes(tag)) return tag;
  return Number(m[1]) <= 1 ? '8.1' : '8.4';
}

function safeReadText(filePath, maxBytes = 65536) {
  try {
    if (!fs.existsSync(filePath)) return '';
    return fs.readFileSync(filePath, 'utf8').slice(0, maxBytes);
  } catch {
    return '';
  }
}

function findDjangoWsgiModule(dir) {
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'venv' || entry.name === '__pycache__') continue;
      if (fs.existsSync(path.join(dir, entry.name, 'wsgi.py'))) {
        return `${entry.name}.wsgi:application`;
      }
    }
  } catch {}
  return '';
}

function detectPythonAppTarget(dir, framework) {
  const candidates = ['main.py', 'app.py', 'server.py', 'wsgi.py', 'app/main.py', 'src/main.py'];
  for (const rel of candidates) {
    const full = path.join(dir, rel);
    if (!fs.existsSync(full)) continue;
    const mod = rel.replace(/\.py$/, '').replace(/\//g, '.');
    const content = safeReadText(full, 16384);
    if (framework === 'FastAPI') {
      const m = content.match(/^(\w+)\s*=\s*FastAPI\s*\(/m);
      return { file: rel, target: `${mod}:${m ? m[1] : 'app'}` };
    }
    if (framework === 'Flask') {
      const m = content.match(/^(\w+)\s*=\s*Flask\s*\(/m);
      return { file: rel, target: `${mod}:${m ? m[1] : 'app'}` };
    }
    return { file: rel, target: `${mod}:app` };
  }
  return { file: 'app.py', target: 'app:app' };
}

/**
 * Vercel-style auto-detector on the extracted tenant directory.
 * Reads .nvmrc, .node-version, package.json, lockfiles, .python-version, runtime.txt,
 * requirements.txt, pyproject.toml, composer.json, and Dockerfile to select the exact
 * runtime version image, package manager, install step, build step, and start command.
 */
function detectTenantBuildPlan(tenantDir) {
  const exists = rel => fs.existsSync(path.join(tenantDir, rel));

  // 1. Custom Dockerfile
  if (exists('Dockerfile')) {
    const dfText = safeReadText(path.join(tenantDir, 'Dockerfile'));
    const exposeMatch = dfText.match(/^\s*EXPOSE\s+(\d{2,5})/im);
    const exposedPort = exposeMatch ? Number(exposeMatch[1]) : exists('package.json') ? 3000 : 8080;
    const isVpnContainerWorkload =
      /ish\.profile\s*=\s*["']?vpn(?:-browser)?["']?|ish\.vpn\s*=\s*["']?isolated["']?|^\s*FROM\s+expressvpn-/im.test(
        dfText
      );
    const isBrowserWorkload =
      isVpnContainerWorkload ||
      /ish\.profile\s*=\s*["']?browser["']?|chromium|brave-browser|google-chrome|playwright|puppeteer|xvfb/i.test(
        dfText
      );
    const usesPersistentData =
      /^\s*VOLUME\s+.*\/data\b/im.test(dfText) || /APP_DATA_DIR\s*=\s*["']?\/data\b/i.test(dfText);
    return {
      framework: isVpnContainerWorkload
        ? 'Custom Docker App (Isolated VPN + Browser)'
        : isBrowserWorkload
          ? 'Custom Docker App (Browser)'
          : 'Custom Docker App',
      runtime: 'docker',
      runtimeVersion: 'custom',
      versionSource: 'Dockerfile',
      packageManager: 'Dockerfile',
      installCommand: 'Defined in Dockerfile',
      buildCommand: 'docker build',
      startCommand: 'Defined in Dockerfile',
      baseImage: 'Custom Dockerfile',
      containerPort: exposedPort >= 1 && exposedPort <= 65535 ? exposedPort : 8080,
      needsDockerBuild: true,
      useExistingDockerfile: true,
      isBrowserWorkload,
      isVpnContainerWorkload,
      usesPersistentData,
    };
  }

  // 2. Node.js / Bun / Next.js / Vite / Astro / CRA
  if (exists('package.json')) {
    let pkg = {};
    try {
      pkg = JSON.parse(safeReadText(path.join(tenantDir, 'package.json')) || '{}');
    } catch {
      pkg = {};
    }
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    const scripts = pkg.scripts || {};

    const isBun =
      exists('bun.lockb') ||
      exists('bun.lock') ||
      (typeof pkg.packageManager === 'string' && pkg.packageManager.startsWith('bun@'));
    const isPnpm =
      !isBun &&
      (exists('pnpm-lock.yaml') ||
        (typeof pkg.packageManager === 'string' && pkg.packageManager.startsWith('pnpm@')));
    const isYarn =
      !isBun &&
      !isPnpm &&
      (exists('yarn.lock') ||
        (typeof pkg.packageManager === 'string' && pkg.packageManager.startsWith('yarn@')));

    const packageManager = isBun ? 'bun' : isPnpm ? 'pnpm' : isYarn ? 'yarn' : 'npm';

    let runtimeVersion = '22';
    let versionSource = 'default (Node 22 LTS)';
    const nvmrc = safeReadText(path.join(tenantDir, '.nvmrc')).trim();
    const nodeVerFile = safeReadText(path.join(tenantDir, '.node-version')).trim();
    if (isBun) {
      runtimeVersion = '1';
      versionSource = 'bun.lock';
    } else if (nvmrc) {
      runtimeVersion = resolveTenantNodeMajor(nvmrc);
      versionSource = `.nvmrc (${nvmrc})`;
    } else if (nodeVerFile) {
      runtimeVersion = resolveTenantNodeMajor(nodeVerFile);
      versionSource = `.node-version (${nodeVerFile})`;
    } else if (pkg.engines?.node) {
      runtimeVersion = resolveTenantNodeMajor(pkg.engines.node);
      versionSource = `package.json engines.node (${pkg.engines.node})`;
    }

    const baseImage = isBun ? 'oven/bun:1-alpine' : `node:${runtimeVersion}-alpine`;
    const installCmd = isBun
      ? 'bun install'
      : isPnpm
        ? 'corepack enable && pnpm install --no-frozen-lockfile'
        : isYarn
          ? 'corepack enable && yarn install'
          : exists('package-lock.json')
            ? 'npm ci --no-audit --no-fund || npm install --no-audit --no-fund'
            : 'npm install --no-audit --no-fund';

    const hasNext = Boolean(deps.next) || exists('next.config.js') || exists('next.config.mjs') || exists('next.config.ts');
    const hasVite = Boolean(deps.vite) || exists('vite.config.js') || exists('vite.config.ts') || exists('vite.config.mjs');
    const hasAstro = Boolean(deps.astro) || exists('astro.config.mjs') || exists('astro.config.ts');
    const hasCra = Boolean(deps['react-scripts']);
    const hasServerDep = Boolean(deps.express || deps.fastify || deps.koa || deps.hono || deps['@nestjs/core']);

    if (hasNext) {
      return {
        framework: 'Next.js',
        runtime: isBun ? 'bun' : 'node',
        runtimeVersion,
        versionSource,
        packageManager,
        installCommand: installCmd,
        buildCommand: `${packageManager} run build`,
        startCommand: scripts.start
          ? `${packageManager} start`
          : 'npx next start -H 0.0.0.0 -p 3000',
        baseImage,
        containerPort: 3000,
        needsDockerBuild: true,
        isStaticSpa: false,
      };
    }

    if ((hasVite || hasAstro || hasCra) && !hasServerDep && scripts.build) {
      const staticOutputDir = hasCra ? 'build' : 'dist';
      return {
        framework: hasAstro ? 'Astro (Static)' : hasCra ? 'Create React App' : 'Vite (Static SPA)',
        runtime: isBun ? 'bun' : 'node',
        runtimeVersion,
        versionSource,
        packageManager,
        installCommand: installCmd,
        buildCommand: `${packageManager} run build`,
        startCommand: `Apache HTTPD (${staticOutputDir}/)`,
        staticOutputDir,
        baseImage,
        containerPort: 80,
        needsDockerBuild: true,
        isStaticSpa: true,
      };
    }

    const fw = deps['@nestjs/core']
      ? 'NestJS'
      : deps.express
        ? 'Express / Node.js'
        : deps.fastify
          ? 'Fastify / Node.js'
          : deps.hono
            ? 'Hono / Node.js'
            : 'Node.js';

    let startCommand = '';
    if (scripts.start) {
      startCommand = `${packageManager} start`;
    } else if (pkg.main && exists(pkg.main)) {
      startCommand = `${isBun ? 'bun' : 'node'} ${pkg.main}`;
    } else if (exists('server.js')) {
      startCommand = `${isBun ? 'bun' : 'node'} server.js`;
    } else if (exists('index.js')) {
      startCommand = `${isBun ? 'bun' : 'node'} index.js`;
    } else if (exists('app.js')) {
      startCommand = `${isBun ? 'bun' : 'node'} app.js`;
    } else {
      startCommand = 'npx -y serve -s . -l 8080';
    }

    return {
      framework: fw,
      runtime: isBun ? 'bun' : 'node',
      runtimeVersion,
      versionSource,
      packageManager,
      installCommand: installCmd,
      buildCommand: scripts.build ? `${packageManager} run build` : '',
      startCommand,
      baseImage,
      containerPort: 8080,
      needsDockerBuild: true,
      isStaticSpa: false,
    };
  }

  // 3. Python (Django / FastAPI / Flask / Streamlit / Plain Python)
  if (
    exists('requirements.txt') ||
    exists('pyproject.toml') ||
    exists('Pipfile') ||
    exists('manage.py') ||
    exists('app.py') ||
    exists('main.py')
  ) {
    let runtimeVersion = '3.12';
    let versionSource = 'default (Python 3.12)';
    const pyVer = safeReadText(path.join(tenantDir, '.python-version')).trim();
    const runtimeTxt = safeReadText(path.join(tenantDir, 'runtime.txt')).trim();
    const pyproject = safeReadText(path.join(tenantDir, 'pyproject.toml'));

    if (pyVer) {
      runtimeVersion = resolveTenantPythonMinor(pyVer);
      versionSource = `.python-version (${pyVer})`;
    } else if (runtimeTxt) {
      runtimeVersion = resolveTenantPythonMinor(runtimeTxt);
      versionSource = `runtime.txt (${runtimeTxt})`;
    } else {
      const m = pyproject.match(/requires-python\s*=\s*["']([^"']+)["']/i);
      if (m) {
        runtimeVersion = resolveTenantPythonMinor(m[1]);
        versionSource = `pyproject.toml (${m[1]})`;
      }
    }

    const reqText = `${safeReadText(path.join(tenantDir, 'requirements.txt'))}\n${pyproject}`.toLowerCase();
    const isPoetry = exists('poetry.lock');
    const isPipenv = !isPoetry && exists('Pipfile');
    const packageManager = isPoetry ? 'poetry' : isPipenv ? 'pipenv' : 'pip';

    let installCmd = '';
    if (isPoetry) {
      installCmd = 'pip install --no-cache-dir poetry && poetry config virtualenvs.create false && poetry install --no-interaction --no-ansi --only main';
    } else if (isPipenv) {
      installCmd = 'pip install --no-cache-dir pipenv && pipenv install --system --skip-lock';
    } else if (exists('requirements.txt')) {
      installCmd = 'pip install --no-cache-dir -r requirements.txt';
    } else if (exists('pyproject.toml')) {
      installCmd = 'pip install --no-cache-dir .';
    }

    let framework = 'Python';
    let buildCmd = '';
    let startCommand = 'python3 -m http.server 8080';
    let extraPip = '';

    if (exists('manage.py')) {
      framework = 'Django';
      const wsgiMod = findDjangoWsgiModule(tenantDir);
      if (!reqText.includes('gunicorn')) extraPip = 'gunicorn';
      buildCmd = 'python3 manage.py collectstatic --noinput || true';
      startCommand = wsgiMod
        ? `gunicorn ${wsgiMod} --bind 0.0.0.0:8080 --workers 2`
        : 'python3 manage.py runserver 0.0.0.0:8080';
    } else if (reqText.includes('fastapi')) {
      framework = 'FastAPI';
      const detected = detectPythonAppTarget(tenantDir, 'FastAPI');
      if (!reqText.includes('uvicorn')) extraPip = 'uvicorn';
      startCommand = `uvicorn ${detected.target} --host 0.0.0.0 --port 8080`;
    } else if (reqText.includes('flask')) {
      framework = 'Flask';
      const detected = detectPythonAppTarget(tenantDir, 'Flask');
      if (!reqText.includes('gunicorn')) extraPip = 'gunicorn';
      startCommand = `gunicorn ${detected.target} --bind 0.0.0.0:8080 --workers 2`;
    } else if (reqText.includes('streamlit')) {
      framework = 'Streamlit';
      const entry = exists('app.py') ? 'app.py' : 'main.py';
      startCommand = `streamlit run ${entry} --server.port=8080 --server.address=0.0.0.0 --server.headless=true`;
    } else if (exists('app.py')) {
      startCommand = 'python3 app.py';
    } else if (exists('main.py')) {
      startCommand = 'python3 main.py';
    } else if (exists('server.py')) {
      startCommand = 'python3 server.py';
    }

    if (extraPip) {
      installCmd = installCmd
        ? `${installCmd} && pip install --no-cache-dir ${extraPip}`
        : `pip install --no-cache-dir ${extraPip}`;
    }

    return {
      framework,
      runtime: 'python',
      runtimeVersion,
      versionSource,
      packageManager,
      installCommand: installCmd || 'None',
      buildCommand: buildCmd,
      startCommand,
      baseImage: `python:${runtimeVersion}-slim`,
      containerPort: 8080,
      needsDockerBuild: true,
    };
  }

  // 4. PHP (Laravel / Composer / Vanilla PHP)
  const hasPhpFiles = (() => {
    try {
      return fs.readdirSync(tenantDir).some(f => f.toLowerCase().endsWith('.php'));
    } catch {
      return false;
    }
  })();

  if (exists('composer.json') || hasPhpFiles || exists('public/index.php')) {
    let runtimeVersion = '8.3';
    let versionSource = 'default (PHP 8.3)';
    let isLaravel = exists('artisan') && exists('public/index.php');
    if (exists('composer.json')) {
      try {
        const comp = JSON.parse(safeReadText(path.join(tenantDir, 'composer.json')) || '{}');
        if (comp?.require?.php) {
          runtimeVersion = resolveTenantPhpMinor(comp.require.php);
          versionSource = `composer.json (${comp.require.php})`;
        }
        if (comp?.require?.['laravel/framework']) isLaravel = true;
      } catch {}
    }
    const usePublicRoot = exists('public/index.php');
    const needsComposer = exists('composer.json');
    return {
      framework: isLaravel ? 'Laravel (PHP)' : needsComposer ? 'PHP + Composer' : 'PHP (Apache)',
      runtime: 'php',
      runtimeVersion,
      versionSource,
      packageManager: needsComposer ? 'composer' : 'none',
      installCommand: needsComposer ? 'composer install --no-dev --optimize-autoloader' : 'None',
      buildCommand: '',
      startCommand: usePublicRoot ? 'Apache (/var/www/html/public)' : 'Apache (.htaccess enabled)',
      baseImage: `php:${runtimeVersion}-apache`,
      containerPort: 80,
      needsDockerBuild: needsComposer || usePublicRoot,
      usePublicRoot,
    };
  }

  // 5. Static HTML / CSS / JS
  return {
    framework: 'Static HTML / CSS / JS',
    runtime: 'static',
    runtimeVersion: '2.4',
    versionSource: 'default',
    packageManager: 'none',
    installCommand: 'None',
    buildCommand: '',
    startCommand: 'Apache HTTPD (.htaccess enabled)',
    baseImage: 'httpd:2.4-alpine',
    containerPort: 80,
    needsDockerBuild: false,
  };
}

function generateTenantDockerfile(plan) {
  if (plan.runtime === 'node' || plan.runtime === 'bun') {
    if (plan.isStaticSpa) {
      const outDir = plan.staticOutputDir || 'dist';
      return [
        `FROM ${plan.baseImage} AS builder`,
        'WORKDIR /app',
        'COPY . .',
        `RUN ${plan.installCommand}`,
        `RUN ${plan.buildCommand}`,
        '',
        'FROM httpd:2.4-alpine',
        'RUN sed -i "s/^#LoadModule rewrite_module/LoadModule rewrite_module/" /usr/local/apache2/conf/httpd.conf \\',
        '  && sed -i "s/AllowOverride None/AllowOverride All/g" /usr/local/apache2/conf/httpd.conf',
        `COPY --from=builder /app/${outDir}/ /usr/local/apache2/htdocs/`,
        'RUN if [ ! -f /usr/local/apache2/htdocs/.htaccess ]; then printf "RewriteEngine On\\nRewriteBase /\\nRewriteCond %%{REQUEST_FILENAME} !-f\\nRewriteCond %%{REQUEST_FILENAME} !-d\\nRewriteRule . /index.html [L]\\n" > /usr/local/apache2/htdocs/.htaccess; fi',
        'EXPOSE 80',
        'CMD ["httpd-foreground"]',
      ].join('\n') + '\n';
    }

    const lines = [
      `FROM ${plan.baseImage}`,
      'WORKDIR /app',
      'COPY . .',
      `RUN ${plan.installCommand}`,
    ];
    if (plan.buildCommand) {
      lines.push(`RUN ${plan.buildCommand}`);
    }
    lines.push(
      `ENV NODE_ENV=production PORT=${plan.containerPort} HOST=0.0.0.0 HOSTNAME=0.0.0.0`,
      `EXPOSE ${plan.containerPort}`,
      `CMD ["sh", "-c", ${JSON.stringify(plan.startCommand)}]`
    );
    return lines.join('\n') + '\n';
  }

  if (plan.runtime === 'python') {
    const lines = [
      `FROM ${plan.baseImage}`,
      'WORKDIR /app',
      'ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PORT=8080',
      'COPY . .',
    ];
    if (plan.installCommand && plan.installCommand !== 'None') {
      lines.push(`RUN ${plan.installCommand}`);
    }
    if (plan.buildCommand) {
      lines.push(`RUN ${plan.buildCommand}`);
    }
    lines.push(
      'EXPOSE 8080',
      `CMD ["sh", "-c", ${JSON.stringify(plan.startCommand)}]`
    );
    return lines.join('\n') + '\n';
  }

  if (plan.runtime === 'php') {
    const docRoot = plan.usePublicRoot ? '/var/www/html/public' : '/var/www/html';
    const lines = [
      `FROM ${plan.baseImage}`,
      'WORKDIR /var/www/html',
      'RUN a2enmod rewrite headers expires',
    ];
    if (plan.packageManager === 'composer') {
      lines.push('COPY --from=composer:2 /usr/bin/composer /usr/bin/composer');
    }
    lines.push('COPY . .');
    if (plan.packageManager === 'composer') {
      lines.push('RUN composer install --no-dev --optimize-autoloader --no-interaction || true');
    }
    if (plan.usePublicRoot) {
      lines.push(
        `RUN sed -ri -e 's!/var/www/html!${docRoot}!g' /etc/apache2/sites-available/*.conf /etc/apache2/apache2.conf`
      );
    }
    lines.push('EXPOSE 80', 'CMD ["apache2-foreground"]');
    return lines.join('\n') + '\n';
  }

  return '';
}

function getTenantEnvPaths(slug) {
  if (!SLUG_RE.test(slug)) return null;
  const root = path.resolve(TENANT_ENV_DIR);
  const envPath = path.resolve(root, `${slug}.env`);
  const runSpecPath = path.resolve(root, `${slug}.run.json`);
  if (!envPath.startsWith(root + path.sep) || !runSpecPath.startsWith(root + path.sep)) {
    return null;
  }
  return { root, envPath, runSpecPath };
}

function unquoteEnvValue(rawVal) {
  const s = String(rawVal ?? '').trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return s
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1);
  }
  return s;
}

function parseAndValidateEnvInput(rawInput) {
  const entries = [];
  const seen = new Map();

  const addEntry = (rawKey, rawVal, lineHint = '') => {
    const key = String(rawKey || '').trim();
    if (!ENV_KEY_RE.test(key)) {
      return `Invalid env variable name "${key || '(empty)'}"${lineHint}. Use letters, numbers, and underscores only.`;
    }
    if (BLOCKED_ENV_KEYS.has(key.toUpperCase())) {
      return `Env variable "${key}" is restricted for container security.`;
    }
    const val = String(rawVal ?? '');
    if (val.includes('\0') || val.includes('\n') || val.includes('\r')) {
      return `Env variable "${key}" contains invalid newline or NUL characters.`;
    }
    if (seen.has(key)) {
      entries[seen.get(key)].value = val;
    } else {
      seen.set(key, entries.length);
      entries.push({ key, value: val });
    }
    return '';
  };

  if (typeof rawInput === 'string') {
    if (Buffer.byteLength(rawInput, 'utf8') > MAX_ENV_BYTES) {
      return { ok: false, error: 'Environment variables exceed 64 KB limit.' };
    }
    const lines = rawInput.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const body = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
      const eq = body.indexOf('=');
      if (eq <= 0) {
        return { ok: false, error: `Invalid .env syntax on line ${i + 1}: expected KEY=VALUE.` };
      }
      const key = body.slice(0, eq).trim();
      const val = unquoteEnvValue(body.slice(eq + 1));
      const err = addEntry(key, val, ` on line ${i + 1}`);
      if (err) return { ok: false, error: err };
    }
  } else if (Array.isArray(rawInput)) {
    for (const item of rawInput) {
      if (!item || typeof item !== 'object') continue;
      const err = addEntry(item.key, item.value);
      if (err) return { ok: false, error: err };
    }
  } else if (rawInput && typeof rawInput === 'object') {
    for (const [k, v] of Object.entries(rawInput)) {
      const err = addEntry(k, v);
      if (err) return { ok: false, error: err };
    }
  } else if (rawInput !== undefined && rawInput !== null) {
    return { ok: false, error: 'Unsupported envVars format.' };
  }

  if (entries.length > MAX_ENV_VARS) {
    return { ok: false, error: `Too many environment variables (${entries.length} > ${MAX_ENV_VARS}).` };
  }

  const envFileContent = entries.map(e => `${e.key}=${e.value}`).join('\n') + (entries.length ? '\n' : '');
  if (Buffer.byteLength(envFileContent, 'utf8') > MAX_ENV_BYTES) {
    return { ok: false, error: 'Environment variables exceed 64 KB limit.' };
  }

  return {
    ok: true,
    entries,
    keys: entries.map(e => e.key),
    envFileContent,
  };
}

function readTenantEnv(slug) {
  const paths = getTenantEnvPaths(slug);
  if (!paths || !fs.existsSync(paths.envPath)) {
    return { entries: [], keys: [], envText: '', envPath: paths?.envPath || '' };
  }
  try {
    const raw = fs.readFileSync(paths.envPath, 'utf8');
    const parsed = parseAndValidateEnvInput(raw);
    if (!parsed.ok) {
      return { entries: [], keys: [], envText: '', envPath: paths.envPath };
    }
    return {
      entries: parsed.entries,
      keys: parsed.keys,
      envText: parsed.entries.map(e => `${e.key}=${e.value}`).join('\n'),
      envPath: paths.envPath,
    };
  } catch {
    return { entries: [], keys: [], envText: '', envPath: paths.envPath };
  }
}

function writeTenantEnv(slug, entries) {
  const paths = getTenantEnvPaths(slug);
  if (!paths) return null;
  fs.mkdirSync(paths.root, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(paths.root, 0o700);
  } catch {}
  if (!entries || entries.length === 0) {
    try {
      fs.unlinkSync(paths.envPath);
    } catch {}
    return '';
  }
  const content = entries.map(e => `${e.key}=${e.value}`).join('\n') + '\n';
  fs.writeFileSync(paths.envPath, content, { mode: 0o600 });
  try {
    fs.chmodSync(paths.envPath, 0o600);
  } catch {}
  return paths.envPath;
}

function writeTenantRunSpec(slug, spec) {
  const paths = getTenantEnvPaths(slug);
  if (!paths) return;
  fs.mkdirSync(paths.root, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(paths.root, 0o700);
  } catch {}
  fs.writeFileSync(paths.runSpecPath, JSON.stringify(spec, null, 2) + '\n', { mode: 0o600 });
  try {
    fs.chmodSync(paths.runSpecPath, 0o600);
  } catch {}
}

function readTenantRunSpec(slug) {
  const paths = getTenantEnvPaths(slug);
  if (!paths || !fs.existsSync(paths.runSpecPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(paths.runSpecPath, 'utf8'));
  } catch {
    return null;
  }
}

const PROTECTED_VPN_VOLUMES = new Set(['expressvpn-config', 'expressvpn-data']);

function sanitizeIsolatedVpnVolume(name, fallback) {
  const clean = String(name || '').trim();
  if (!clean || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,80}$/.test(clean) || PROTECTED_VPN_VOLUMES.has(clean)) {
    return fallback;
  }
  return clean;
}

function buildTenantDockerRunArgs(spec, envPath, nonEmptyEnvKeys = []) {
  const useIsolatedVpn = Boolean(spec.allowVpnContainer) && !spec.vpnProfile && !spec.vpnSlot;
  const dockerArgs = [
    'run', '-d',
    '--name', spec.containerName,
    '--restart', 'unless-stopped',
    `--memory=${spec.memLimit || '256m'}`,
    `--cpus=${spec.cpuLimit || '0.5'}`,
    `--pids-limit=${spec.pidsLimit || '128'}`,
  ];

  if (useIsolatedVpn) {
    // Admin-only isolated VPN container: dedicated netns + TUN device (never --privileged, never host network)
    dockerArgs.push(
      '--cap-add=NET_ADMIN',
      '--cap-add=SYS_PTRACE',
      '--device=/dev/net/tun:/dev/net/tun',
      '--shm-size=512m'
    );
  } else {
    dockerArgs.push(
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges:true'
    );
    if (spec.allowBrowserProfile) {
      dockerArgs.push('--shm-size=512m');
    }
  }

  if (envPath && fs.existsSync(envPath)) {
    dockerArgs.push('--env-file', envPath);
  }

  if (spec.persistentDataDir) {
    fs.mkdirSync(spec.persistentDataDir, { recursive: true });
    try {
      fs.chmodSync(spec.persistentDataDir, 0o777);
    } catch {}
    dockerArgs.push('-v', `${spec.persistentDataDir}:/data`);
    if (!nonEmptyEnvKeys.includes('APP_DATA_DIR')) {
      dockerArgs.push('-e', 'APP_DATA_DIR=/data');
    }
  }

  if (useIsolatedVpn) {
    const cfgVol = sanitizeIsolatedVpnVolume(spec.vpnConfigVolume, `evpn-${spec.slug}-config`);
    const dataVol = sanitizeIsolatedVpnVolume(spec.vpnDataVolume, `evpn-${spec.slug}-data`);
    dockerArgs.push('-v', `${cfgVol}:/opt/expressvpn/etc`, '-v', `${dataVol}:/opt/expressvpn/var`);
  }

  if (spec.mountTarget && spec.tenantDir) {
    dockerArgs.push('-v', `${spec.tenantDir}:${spec.mountTarget}`);
  }
  if (Array.isArray(spec.extraVolumes) && spec.extraVolumes.length > 0) {
    dockerArgs.push(...spec.extraVolumes);
  }

  if (spec.vpnSlot && spec.vpnTenantIp) {
    dockerArgs.push(
      '--network', `vpn-net-slot${spec.vpnSlot}`,
      '--ip', spec.vpnTenantIp,
      '--dns', `172.31.${spec.vpnSlot}.2`
    );
  } else if (spec.vpnProfile) {
    dockerArgs.push('--network', `container:expressvpn-${spec.vpnProfile}`);
  } else if (spec.internalPort && spec.containerPort) {
    dockerArgs.push('--network', 'host-tenants-net', '-p', `127.0.0.1:${spec.internalPort}:${spec.containerPort}`);
  }

  dockerArgs.push(spec.image);
  if (Array.isArray(spec.containerCmd) && spec.containerCmd.length > 0) {
    dockerArgs.push(...spec.containerCmd);
  }
  return dockerArgs;
}

async function inferRunSpecFromContainer(containerName, slug) {
  const ins = await runCmd('docker', ['inspect', containerName], 10000);
  if (!ins.ok || !ins.stdout) return null;
  try {
    const arr = JSON.parse(ins.stdout);
    const info = Array.isArray(arr) ? arr[0] : null;
    if (!info) return null;
    const hc = info.HostConfig || {};
    const cfg = info.Config || {};
    const image = cfg.Image || `tenant-img-${slug}:latest`;
    const netMode = String(hc.NetworkMode || '');
    const vpnProfile = netMode.startsWith('container:expressvpn-')
      ? netMode.replace(/^container:expressvpn-/, '')
      : '';
    const vpnSlotMatch = netMode.match(/^vpn-net-slot(\d+)$/);
    const vpnSlot = vpnSlotMatch ? Number(vpnSlotMatch[1]) : null;
    const vpnTenantIp =
      vpnSlot && info.NetworkSettings?.Networks?.[netMode]?.IPAddress
        ? String(info.NetworkSettings.Networks[netMode].IPAddress)
        : '';
    let internalPort = null;
    let containerPort = 80;
    const pb = hc.PortBindings || {};
    for (const [cPortKey, bindings] of Object.entries(pb)) {
      if (Array.isArray(bindings) && bindings[0]?.HostPort) {
        containerPort = parseInt(cPortKey, 10) || 80;
        internalPort = parseInt(bindings[0].HostPort, 10) || null;
        break;
      }
    }
    if (vpnSlot && !internalPort) {
      const routes = loadTenantRoutes();
      for (const entry of Object.values(routes)) {
        if (entry?.slug === slug && entry?.port) {
          containerPort = Number(entry.port) || 80;
          break;
        }
      }
    }
    const extraVolumes = [];
    let persistentDataDir = '';
    let vpnConfigVolume = '';
    let vpnDataVolume = '';
    const binds = Array.isArray(hc.Binds) ? hc.Binds : [];
    for (const b of binds) {
      if (b.endsWith(':/data')) {
        persistentDataDir = b.slice(0, -':/data'.length);
      } else if (b.endsWith(':/opt/expressvpn/etc')) {
        vpnConfigVolume = b.slice(0, -':/opt/expressvpn/etc'.length);
      } else if (b.endsWith(':/opt/expressvpn/var')) {
        vpnDataVolume = b.slice(0, -':/opt/expressvpn/var'.length);
      } else {
        extraVolumes.push('-v', b);
      }
    }
    const capAdd = Array.isArray(hc.CapAdd) ? hc.CapAdd.map(c => String(c).toUpperCase()) : [];
    const devices = Array.isArray(hc.Devices) ? hc.Devices : [];
    const hasNetAdmin = capAdd.includes('NET_ADMIN') || capAdd.includes('CAP_NET_ADMIN');
    const hasTun = devices.some(d => d?.PathInContainer === '/dev/net/tun' || d?.PathOnHost === '/dev/net/tun');
    const allowVpnContainer = !vpnProfile && hasNetAdmin && hasTun;
    const memBytes = Number(hc.Memory || 0);
    const memLimit = memBytes > 0 ? `${Math.max(128, Math.round(memBytes / (1024 * 1024)))}m` : '512m';
    const nanoCpus = Number(hc.NanoCpus || 0);
    const cpuLimit = nanoCpus > 0 ? String(Number((nanoCpus / 1e9).toFixed(2))) : '0.75';
    const pidsLimit = Number(hc.PidsLimit || 0) > 0 ? String(hc.PidsLimit) : '128';
    const allowBrowserProfile = allowVpnContainer || Number(hc.ShmSize || 0) >= 256 * 1024 * 1024;
    return {
      slug,
      containerName,
      image,
      containerPort,
      internalPort,
      memLimit,
      cpuLimit,
      pidsLimit,
      allowBrowserProfile,
      allowVpnContainer,
      vpnConfigVolume: allowVpnContainer ? sanitizeIsolatedVpnVolume(vpnConfigVolume, `evpn-${slug}-config`) : '',
      vpnDataVolume: allowVpnContainer ? sanitizeIsolatedVpnVolume(vpnDataVolume, `evpn-${slug}-data`) : '',
      persistentDataDir,
      mountTarget: '',
      tenantDir: '',
      extraVolumes,
      vpnProfile,
      vpnSlot,
      vpnTenantIp,
      containerCmd: [],
    };
  } catch {
    return null;
  }
}

async function runDeployZipCore(body, onLog = null, onStage = null) {
  const emitLog = msg => {
    if (typeof onLog === 'function' && msg) onLog(msg);
  };
  const setStage = s => {
    if (typeof onStage === 'function') onStage(s);
  };

  const slug = String(body?.slug || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const engine = body?.engine === 'onshore' ? 'onshore' : 'offshore';
  const rawStack = String(body?.stackType || 'static').trim().toLowerCase();
  const zipBase64 = typeof body?.zipBase64 === 'string' ? body.zipBase64 : '';
  const uploadId = typeof body?.uploadId === 'string' ? body.uploadId.trim() : '';
  const hostname = String(body?.hostname || '').trim().toLowerCase();
  const rawVpnRequest = String(body?.vpnRegion || body?.vpnProfile || '').trim().toLowerCase();
  const requestedPort = Number(body?.internalPort);

  if (!SLUG_RE.test(slug) || (!zipBase64 && !uploadId)) {
    return { status: 400, payload: { success: false, ok: false, error: 'Missing valid slug or ZIP payload.' } };
  }
  if (isProtectedWorkload(slug)) {
    return { status: 403, payload: { success: false, ok: false, error: `Slug "${slug}" is reserved.` } };
  }
  if (hostname && !HOSTNAME_RE.test(hostname)) {
    return { status: 400, payload: { success: false, ok: false, error: 'Invalid hostname format.' } };
  }
  const hasExplicitEnv = body?.envText !== undefined || body?.envVars !== undefined;
  let resolvedEnvEntries = null;
  if (hasExplicitEnv) {
    const rawEnv = body?.envText !== undefined ? body.envText : body.envVars;
    const parsedEnv = parseAndValidateEnvInput(rawEnv);
    if (!parsedEnv.ok) {
      return { status: 400, payload: { success: false, ok: false, error: parsedEnv.error } };
    }
    resolvedEnvEntries = parsedEnv.entries;
  }
  if (rawVpnRequest && !REGION_RE.test(rawVpnRequest)) {
    return { status: 400, payload: { success: false, ok: false, error: 'Invalid VPN region format.' } };
  }

  const tenantBase = '/home/ab/hosted-tenants';
  const tenantDir = path.resolve(tenantBase, slug);
  if (!tenantDir.startsWith(path.resolve(tenantBase) + path.sep)) {
    return { status: 400, payload: { success: false, ok: false, error: 'Invalid tenant directory path.' } };
  }

  fs.mkdirSync(CHUNK_UPLOAD_DIR, { recursive: true });
  const zipPath = path.join(CHUNK_UPLOAD_DIR, `${slug}-${Date.now()}.zip`);

  setStage('extracting');
  emitLog(`==> Preparing source archive for ${slug}...\n`);
  try {
    if (uploadId) {
      const assembled = assembleChunkedUpload(uploadId, zipPath);
      if (!assembled.ok) {
        return { status: 400, payload: { success: false, ok: false, error: assembled.error } };
      }
      emitLog(`Assembled uploaded ZIP (${(assembled.totalBytes / (1024 * 1024)).toFixed(2)} MB).\n`);
    } else {
      fs.writeFileSync(zipPath, Buffer.from(zipBase64, 'base64'));
    }

    fs.rmSync(tenantDir, { recursive: true, force: true });
    fs.mkdirSync(tenantDir, { recursive: true });
    const extRes = await safeExtractZipToDir(zipPath, tenantDir, { maxUncompressedMb: 1024 });
    if (!extRes.ok) {
      return { status: 400, payload: { success: false, ok: false, error: extRes.error } };
    }
    emitLog(`${extRes.summary || 'ZIP extracted.'}\n`);
    unwrapSingleRootFolder(tenantDir);
  } finally {
    try { fs.unlinkSync(zipPath); } catch {}
  }

  // Auto-detect exact project framework, runtime version, package manager, & build/start commands
  setStage('detecting');
  const plan = detectTenantBuildPlan(tenantDir);
  const publicBuildPlan = {
    framework: plan.framework,
    runtime: plan.runtime,
    runtimeVersion: plan.runtimeVersion,
    versionSource: plan.versionSource,
    packageManager: plan.packageManager,
    installCommand: plan.installCommand,
    buildCommand: plan.buildCommand,
    startCommand: plan.startCommand,
    baseImage: plan.baseImage,
    ...(plan.staticOutputDir ? { staticOutputDir: plan.staticOutputDir } : {}),
  };
  emitLog(`==> Detected ${plan.framework} (${plan.baseImage}) · Install: ${plan.installCommand}\n`);

  if (engine === 'onshore') {
    const owner = (process.env.WASMER_OWNER || '').trim();
    const token = (process.env.WASMER_TOKEN || '').trim();
    if (!token || !owner) {
      fs.rmSync(tenantDir, { recursive: true, force: true });
      return { status: 400, payload: { success: false, ok: false, error: 'WASMER_TOKEN / WASMER_OWNER not configured on Ubuntu host.' } };
    }
    const effectiveStack = plan.runtime !== 'static' ? plan.runtime : rawStack;
    const pkg =
      effectiveStack === 'php' ? 'wasmer/php' :
      effectiveStack === 'python' ? 'wasmer/python' :
      effectiveStack === 'node' || effectiveStack === 'nodejs' ? 'wasmer/winterjs' :
      'wasmer/static-web-server';

    fs.writeFileSync(
      path.join(tenantDir, 'app.yaml'),
      `kind: wasmer.io/App.v0\nowner: ${owner}\nname: ${slug}\npackage: ${pkg}\n`
    );

    setStage('building');
    const out = await runCmdStreaming(
      'wasmer',
      ['deploy', '--non-interactive', '--build-remote'],
      { cwd: tenantDir, env: { WASMER_TOKEN: token }, timeoutMs: 180000 },
      emitLog
    );
    fs.rmSync(tenantDir, { recursive: true, force: true });
    if (!out.ok) {
      return { status: 500, payload: { success: false, ok: false, error: out.stderr || out.stdout || 'wasmer deploy failed' } };
    }
    return {
      status: 200,
      payload: {
        success: true,
        ok: true,
        engine: 'ubuntu_wasmer_cli',
        url: `https://${slug}.wasmer.app`,
        buildPlan: publicBuildPlan,
        output: out.stdout.slice(0, 500),
      },
    };
  }

  // Offshore hardened Docker deployment
  const containerName = `tenant-${slug}`;
  const prevSpec = readTenantRunSpec(slug) || (await inferRunSpecFromContainer(containerName, slug));

  // If a VPN region was requested, resolve/auto-switch a Layer-3 VPN gateway slot (fail-closed)
  let assignedVpnSlot = null;
  let vpnTenantIp = '';
  let internalPort = null;

  if (rawVpnRequest) {
    setStage('vpn');
    const slotRes = await resolveOrAssignVpnGatewaySlot(rawVpnRequest, slug, emitLog);
    if (!slotRes.ok) {
      return {
        status: slotRes.status || 503,
        payload: { success: false, ok: false, error: slotRes.error },
      };
    }
    assignedVpnSlot = slotRes.slot;
    const preferredIp = prevSpec?.vpnSlot === assignedVpnSlot.slot ? (prevSpec.vpnTenantIp || '') : '';
    vpnTenantIp = await allocateFreeVpnSlotIp(assignedVpnSlot.slot, preferredIp, slug);
    if (!vpnTenantIp) {
      return {
        status: 503,
        payload: { success: false, ok: false, error: `No free static IPs remaining on vpn-net-slot${assignedVpnSlot.slot}.` },
      };
    }
  } else {
    internalPort = await allocateFreeTenantPort(requestedPort, hostname);
    if (!internalPort) {
      return { status: 503, payload: { success: false, ok: false, error: 'No free tenant ports available (3200-3999).' } };
    }
  }

  await runCmd('docker', ['rm', '-f', containerName], 15000);

  const { phpIniPath, phpApacheConf, staticHttpdConf } = ensureTenantConfigFiles();

  let image = plan.baseImage;
  let containerPort = plan.containerPort || 80;
  let mountTarget = '';
  let extraVolumes = [];
  let containerCmd = [];
  let buildLog = '';

  if (plan.needsDockerBuild) {
    setStage('building');
    const customImg = `tenant-img-${slug}:latest`;
    // Always ensure stale Windows/macOS node_modules or .venv inside ZIP do not pollute Linux container builds
    const dockerIgnorePath = path.join(tenantDir, '.dockerignore');
    if (!fs.existsSync(dockerIgnorePath)) {
      fs.writeFileSync(
        dockerIgnorePath,
        ['node_modules', '.next', '.venv', 'venv', '__pycache__', '.git', '.DS_Store', '.ish.Dockerfile'].join('\n') + '\n'
      );
    }

    const buildArgs = ['build', '--progress=plain', '-t', customImg];
    if (!plan.useExistingDockerfile) {
      const genPath = path.join(tenantDir, '.ish.Dockerfile');
      fs.writeFileSync(genPath, generateTenantDockerfile(plan));
      buildArgs.push('-f', genPath);
    }
    buildArgs.push(tenantDir);

    emitLog(`==> Running docker build (${customImg})...\n`);
    const buildTimeoutMs = plan.isVpnContainerWorkload || plan.isBrowserWorkload ? 600000 : 360000;
    const buildRes = await runCmdStreaming(
      'docker',
      buildArgs,
      { timeoutMs: buildTimeoutMs, env: { DOCKER_BUILDKIT: '1' } },
      emitLog
    );
    buildLog = [buildRes.stdout, buildRes.stderr].filter(Boolean).join('\n').slice(-16000);
    if (!buildRes.ok) {
      return {
        status: 500,
        payload: {
          success: false,
          ok: false,
          buildPlan: publicBuildPlan,
          buildLog,
          error: `Auto-build failed for ${plan.framework} (${plan.baseImage}): ${(buildRes.stderr || buildRes.stdout || 'docker build error').slice(-400)}`,
        },
      };
    }

    image = customImg;
    if (plan.runtime === 'php') {
      extraVolumes = [
        '-v', `${phpIniPath}:/usr/local/etc/php/conf.d/99-tenant-security.ini:ro`,
        '-v', `${phpApacheConf}:/etc/apache2/conf-enabled/99-tenant-htaccess.conf:ro`,
      ];
    }
  } else if (plan.runtime === 'php') {
    image = plan.baseImage;
    containerPort = 80;
    mountTarget = '/var/www/html';
    extraVolumes = [
      '-v', `${phpIniPath}:/usr/local/etc/php/conf.d/99-tenant-security.ini:ro`,
      '-v', `${phpApacheConf}:/etc/apache2/conf-enabled/99-tenant-htaccess.conf:ro`,
    ];
    containerCmd = [
      'sh',
      '-c',
      'a2enmod rewrite headers expires >/dev/null 2>&1 || true; exec apache2-foreground',
    ];
  } else {
    // Static HTML/CSS/JS
    image = 'httpd:2.4-alpine';
    containerPort = 80;
    mountTarget = '/usr/local/apache2/htdocs';
    extraVolumes = ['-v', `${staticHttpdConf}:/usr/local/apache2/conf/extra/tenant-htaccess.conf:ro`];
    containerCmd = [
      'sh',
      '-c',
      'grep -q tenant-htaccess.conf /usr/local/apache2/conf/httpd.conf || echo "Include conf/extra/tenant-htaccess.conf" >> /usr/local/apache2/conf/httpd.conf; exec httpd-foreground',
    ];
  }

  setStage('starting');
  emitLog(`==> Starting container ${containerName}...\n`);
  // Only HMAC-verified Admin deploys (body.adminOwned === true) can unlock elevated browser or isolated VPN container caps
  const allowVpnContainer =
    Boolean(body?.adminOwned) &&
    !rawVpnRequest &&
    (Boolean(body?.vpnContainer) || Boolean(plan.isVpnContainerWorkload) || Boolean(prevSpec?.allowVpnContainer));
  const allowBrowserProfile =
    Boolean(body?.adminOwned) && (Boolean(plan.isBrowserWorkload) || allowVpnContainer);
  const memLimit = allowVpnContainer
    ? '2g'
    : allowBrowserProfile
      ? '1536m'
      : plan.needsDockerBuild && !plan.isStaticSpa
        ? '512m'
        : '256m';
  const cpuLimit = allowBrowserProfile
    ? '1.5'
    : plan.needsDockerBuild && !plan.isStaticSpa
      ? '0.75'
      : '0.5';
  const pidsLimit = allowBrowserProfile ? '512' : '128';

  const vpnConfigVolume = allowVpnContainer
    ? sanitizeIsolatedVpnVolume(prevSpec?.vpnConfigVolume, `evpn-${slug}-config`)
    : '';
  const vpnDataVolume = allowVpnContainer
    ? sanitizeIsolatedVpnVolume(prevSpec?.vpnDataVolume, `evpn-${slug}-data`)
    : '';

  if (allowVpnContainer) {
    await runCmd('docker', ['volume', 'create', vpnConfigVolume], 10000);
    await runCmd('docker', ['volume', 'create', vpnDataVolume], 10000);
    emitLog(
      `==> Admin isolated VPN container profile enabled (NET_ADMIN, SYS_PTRACE, /dev/net/tun, volumes ${vpnConfigVolume} & ${vpnDataVolume}, RAM ${memLimit}, CPU ${cpuLimit}, /dev/shm 512m — host IP isolated).\n`
    );
  } else if (allowBrowserProfile) {
    emitLog(`==> Admin browser workload profile enabled (RAM ${memLimit}, CPU ${cpuLimit}, PIDs ${pidsLimit}, /dev/shm 512m).\n`);
  }

  let persistentDataDir = '';
  if (Boolean(body?.adminOwned) && plan.usesPersistentData) {
    fs.mkdirSync(TENANT_DATA_DIR, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(TENANT_DATA_DIR, 0o700);
    } catch {}
    const resolvedDataDir = path.resolve(TENANT_DATA_DIR, slug);
    if (resolvedDataDir.startsWith(path.resolve(TENANT_DATA_DIR) + path.sep)) {
      fs.mkdirSync(resolvedDataDir, { recursive: true });
      try {
        // Required when container runs with --cap-drop=ALL (no CAP_DAC_OVERRIDE)
        fs.chmodSync(resolvedDataDir, 0o777);
      } catch {}
      persistentDataDir = resolvedDataDir;
      emitLog(`==> Mounted persistent data volume ${persistentDataDir} -> /data (preserved across redeploys).\n`);
    }
  }

  // Persist or reuse per-app 0600 .env file (never passed as CLI -e flags)
  let envPath = '';
  let envKeys = [];
  let nonEmptyEnvKeys = [];
  if (resolvedEnvEntries !== null) {
    envPath = writeTenantEnv(slug, resolvedEnvEntries) || '';
    envKeys = resolvedEnvEntries.map(e => e.key);
    nonEmptyEnvKeys = resolvedEnvEntries.filter(e => String(e.value || '').trim() !== '').map(e => e.key);
    if (envKeys.length > 0) {
      emitLog(`==> Saved ${envKeys.length} environment variable(s) to 0600 env-file (keys: ${envKeys.join(', ')}).\n`);
    } else {
      emitLog(`==> Cleared custom environment variables for ${slug}.\n`);
    }
  } else {
    const existingEnv = readTenantEnv(slug);
    if (existingEnv.keys.length > 0) {
      envPath = existingEnv.envPath;
      envKeys = existingEnv.keys;
      nonEmptyEnvKeys = existingEnv.entries.filter(e => String(e.value || '').trim() !== '').map(e => e.key);
      emitLog(`==> Preserved ${envKeys.length} existing environment variable(s) from saved .env.\n`);
    }
  }

  const runSpec = {
    slug,
    containerName,
    image,
    containerPort,
    internalPort: assignedVpnSlot ? null : internalPort,
    memLimit,
    cpuLimit,
    pidsLimit,
    allowBrowserProfile,
    allowVpnContainer,
    vpnConfigVolume,
    vpnDataVolume,
    persistentDataDir,
    mountTarget,
    tenantDir: mountTarget ? tenantDir : '',
    extraVolumes,
    vpnProfile: '',
    vpnSlot: assignedVpnSlot ? assignedVpnSlot.slot : null,
    vpnTenantIp: assignedVpnSlot ? vpnTenantIp : '',
    vpnRegion: assignedVpnSlot ? assignedVpnSlot.region : '',
    hostname,
    containerCmd,
  };

  if (assignedVpnSlot) {
    const preStart = await ensureVpnGatewaySlotReady(assignedVpnSlot.slot);
    if (!preStart.ok) {
      return {
        status: 503,
        payload: { success: false, ok: false, buildPlan: publicBuildPlan, buildLog, error: preStart.error },
      };
    }
  }

  const dockerArgs = buildTenantDockerRunArgs(runSpec, envPath, nonEmptyEnvKeys);
  const runRes = await runCmd('docker', dockerArgs, 90000);
  if (!runRes.ok) {
    return {
      status: 500,
      payload: {
        success: false,
        ok: false,
        buildPlan: publicBuildPlan,
        buildLog,
        error: runRes.stderr || 'Failed to start tenant container.',
      },
    };
  }

  writeTenantRunSpec(slug, runSpec);

  if (hostname) {
    if (assignedVpnSlot && vpnTenantIp) {
      saveTenantRoute(hostname, vpnTenantIp, containerPort, slug);
    } else if (internalPort) {
      saveTenantRoute(hostname, '127.0.0.1', internalPort, slug);
    }
  }

  const finalUrl = hostname
    ? `https://${hostname}`
    : assignedVpnSlot && vpnTenantIp
      ? `http://${vpnTenantIp}:${containerPort}`
      : `http://127.0.0.1:${internalPort}`;
  emitLog(`==> Deployed ${containerName} (${finalUrl})\n`);

  return {
    status: 200,
    payload: {
      success: true,
      ok: true,
      engine: 'ubuntu_docker',
      containerName,
      internalPort: assignedVpnSlot ? null : internalPort,
      vpnAttached: Boolean(assignedVpnSlot),
      vpnSlot: assignedVpnSlot ? assignedVpnSlot.slot : null,
      vpnRegion: assignedVpnSlot ? assignedVpnSlot.region : '',
      vpnExitIp: assignedVpnSlot ? assignedVpnSlot.exitIp : '',
      vpnTenantIp: assignedVpnSlot ? vpnTenantIp : '',
      envCount: envKeys.length,
      envKeys,
      buildPlan: publicBuildPlan,
      ...(buildLog ? { buildLog } : {}),
      url: finalUrl,
    },
  };
}

async function handleDeployZip(res, body) {
  if (body?.async === true) {
    const slug = String(body?.slug || '').trim().toLowerCase();
    const job = createBuildJob({
      kind: 'custom_deploy',
      appId: slug || 'custom',
      title: `Deploy ${body?.meta?.name || slug || 'Admin App'}`,
      meta: body?.meta && typeof body.meta === 'object' ? body.meta : {},
    });
    void (async () => {
      try {
        const out = await runDeployZipCore(
          body,
          chunk => appendJobLog(job, chunk),
          stage => { job.stage = stage; }
        );
        finishBuildJob(job, {
          ok: Boolean(out.payload?.ok),
          message: out.payload?.ok
            ? `Deployed ${out.payload.containerName || slug}${out.payload.url ? ` (${out.payload.url})` : ''}!`
            : '',
          error: out.payload?.error || 'Deploy failed.',
          result: out.payload,
        });
      } catch (err) {
        finishBuildJob(job, { ok: false, error: err?.message || 'Unexpected deploy error.' });
      }
    })();
    return sendJson(res, 202, { success: true, ok: true, async: true, jobId: job.id, status: job.status });
  }

  const out = await runDeployZipCore(body);
  return sendJson(res, out.status, out.payload);
}

async function handleTunnelConnect(res, body) {
  const key = String(body?.accountKey || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
    .slice(0, 24);
  const tunnelToken = typeof body?.tunnelToken === 'string' ? body.tunnelToken.trim() : '';

  if (!key || key.length < 3 || tunnelToken.length < 20) {
    return sendJson(res, 400, {
      success: false,
      error: 'Valid accountKey and tunnelToken are required.',
    });
  }

  const containerName = `cf-pool-${key}`;
  if (isProtectedWorkload(containerName)) {
    return sendJson(res, 403, { success: false, error: 'Protected workload name.' });
  }

  await runCmd('docker', ['rm', '-f', containerName], 15000);

  // Pass TUNNEL_TOKEN solely through child env (`-e TUNNEL_TOKEN` without `=value` keeps it out of argv/ps)
  const runRes = await runCmd(
    'docker',
    [
      'run',
      '-d',
      '--name',
      containerName,
      '--restart',
      'unless-stopped',
      '--network',
      'host',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges:true',
      '--memory=128m',
      '--cpus=0.25',
      '-e',
      'TUNNEL_TOKEN',
      'cloudflare/cloudflared:latest',
      'tunnel',
      '--no-autoupdate',
      'run',
    ],
    {
      timeoutMs: 90000,
      env: { TUNNEL_TOKEN: tunnelToken },
    }
  );

  if (!runRes.ok) {
    return sendJson(res, 500, {
      success: false,
      error: 'Could not start extra Cloudflare Tunnel connector container on Ubuntu.',
    });
  }

  return sendJson(res, 200, {
    success: true,
    containerName,
  });
}

const CONSOLE_HOME_DIR = process.env.HOME || '/home/ab';
const MAX_CONSOLE_OUTPUT_BYTES = 64 * 1024;
const BLOCKED_CONSOLE_PATTERNS = [
  { re: /\/etc\/cloudflared\/token/i, reason: 'Access to /etc/cloudflared/token is blocked.' },
  { re: /\/etc\/ish-host-agent/i, reason: 'Access to /etc/ish-host-agent secrets is blocked.' },
  { re: /\brm\s+-[a-z]*r[a-z]*f[a-z]*\s+\/(?:\s|$|\*)/i, reason: 'Destructive root rm command is blocked.' },
  { re: /\b(mkfs|dd\s+if=|shutdown|reboot|poweroff|halt|init\s+0)\b/i, reason: 'Host power/disk-destructive command is blocked.' },
  { re: /:\(\)\s*\{/, reason: 'Fork bomb pattern is blocked.' },
  {
    re: /\b(docker\s+(stop|rm|kill|restart)|systemctl\s+(stop|restart|disable|mask))\b[^\n;]*\b(kopi|kopi_broker_|cloudflared|mailbox-scanner|expressvpn-italy|nginx|ssh|sshd|ish-host-agent)\b/i,
    reason: 'Protected server workloads cannot be stopped or modified from the web console.',
  },
];

function validateConsoleCommand(cmd) {
  const trimmed = String(cmd || '').trim();
  if (!trimmed) return 'Command cannot be empty.';
  if (trimmed.length > 2000) return 'Command exceeds 2000 character limit.';
  if (/[\0]/.test(trimmed)) return 'Invalid null byte in command.';
  for (const rule of BLOCKED_CONSOLE_PATTERNS) {
    if (rule.re.test(trimmed)) return rule.reason;
  }
  return null;
}

function resolveConsoleCwd(rawCwd) {
  const candidate = typeof rawCwd === 'string' && rawCwd.trim()
    ? rawCwd.trim().replace(/^~(?=\/|$)/, CONSOLE_HOME_DIR)
    : CONSOLE_HOME_DIR;
  try {
    const resolved = path.resolve(CONSOLE_HOME_DIR, candidate);
    const stat = fs.statSync(resolved);
    if (stat.isDirectory()) return fs.realpathSync(resolved);
  } catch {
    // Fallback to home dir if requested directory no longer exists
  }
  return CONSOLE_HOME_DIR;
}

function redactAgentSecrets(text) {
  let out = String(text || '');
  if (AUTH_TOKEN) out = out.split(AUTH_TOKEN).join('[REDACTED]');
  if (SIGNING_SECRET) out = out.split(SIGNING_SECRET).join('[REDACTED]');
  return out;
}

async function handleConsoleExec(res, body) {
  const command = typeof body?.command === 'string' ? body.command.trim() : '';
  const blockErr = validateConsoleCommand(command);
  if (blockErr) {
    return sendJson(res, 403, { success: false, blocked: true, error: blockErr });
  }

  const cwd = resolveConsoleCwd(body?.cwd);
  const timeoutMs = Math.max(3000, Math.min(60000, Number(body?.timeoutMs) || 25000));
  const started = Date.now();

  // Handle pure `cd <dir>` directly so the web terminal tracks working directory cleanly
  const pureCdMatch = command.match(/^cd(?:\s+([^;&|`$()<>]+))?$/);
  if (pureCdMatch) {
    const rawTarget = (pureCdMatch[1] || '').trim().replace(/^['"]|['"]$/g, '') || CONSOLE_HOME_DIR;
    const expanded = rawTarget.replace(/^~(?=\/|$)/, CONSOLE_HOME_DIR);
    const nextPath = path.resolve(cwd, expanded);
    try {
      const stat = fs.statSync(nextPath);
      if (!stat.isDirectory()) {
        return sendJson(res, 200, {
          success: true,
          cwd,
          nextCwd: cwd,
          exitCode: 1,
          stdout: '',
          stderr: `cd: not a directory: ${rawTarget}\n`,
          durationMs: Date.now() - started,
          truncated: false,
        });
      }
      const realNext = fs.realpathSync(nextPath);
      return sendJson(res, 200, {
        success: true,
        cwd,
        nextCwd: realNext,
        exitCode: 0,
        stdout: '',
        stderr: '',
        durationMs: Date.now() - started,
        truncated: false,
      });
    } catch {
      return sendJson(res, 200, {
        success: true,
        cwd,
        nextCwd: cwd,
        exitCode: 1,
        stdout: '',
        stderr: `cd: no such directory: ${rawTarget}\n`,
        durationMs: Date.now() - started,
        truncated: false,
      });
    }
  }

  // Strip sensitive agent credentials from child shell environment
  const childEnv = { ...process.env };
  delete childEnv.HOST_AGENT_TOKEN;
  delete childEnv.HOST_AGENT_SECRET;
  delete childEnv.WASMER_TOKEN;
  childEnv.HOME = CONSOLE_HOME_DIR;
  childEnv.TERM = 'dumb';
  childEnv.PATH = `${path.dirname(process.execPath)}:${CONSOLE_HOME_DIR}/.wasmer/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`;

  return await new Promise(resolve => {
    const child = spawn('/bin/bash', ['-c', command], {
      cwd,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let totalBytes = 0;
    let truncated = false;
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {}
    }, timeoutMs);

    const appendChunk = (target, chunk) => {
      const text = chunk.toString('utf8');
      if (totalBytes >= MAX_CONSOLE_OUTPUT_BYTES) {
        truncated = true;
        return target;
      }
      const remaining = MAX_CONSOLE_OUTPUT_BYTES - totalBytes;
      if (Buffer.byteLength(text, 'utf8') > remaining) {
        truncated = true;
        totalBytes = MAX_CONSOLE_OUTPUT_BYTES;
        return target + text.slice(0, remaining);
      }
      totalBytes += Buffer.byteLength(text, 'utf8');
      return target + text;
    };

    child.stdout.on('data', chunk => {
      stdout = appendChunk(stdout, chunk);
    });
    child.stderr.on('data', chunk => {
      stderr = appendChunk(stderr, chunk);
    });

    child.on('error', err => {
      clearTimeout(timer);
      sendJson(res, 500, {
        success: false,
        error: err?.message || 'Failed to spawn command.',
      });
      resolve();
    });

    child.on('close', code => {
      clearTimeout(timer);
      const finalStderr = timedOut
        ? `${stderr}${stderr && !stderr.endsWith('\n') ? '\n' : ''}[Command timed out after ${Math.round(timeoutMs / 1000)}s]\n`
        : stderr;
      sendJson(res, 200, {
        success: true,
        cwd,
        nextCwd: cwd,
        exitCode: timedOut ? 124 : Number.isInteger(code) ? code : 1,
        stdout: redactAgentSecrets(stdout),
        stderr: redactAgentSecrets(finalStderr),
        durationMs: Date.now() - started,
        truncated,
      });
      resolve();
    });
  });
}

// ============================================================================
// Admin-Owned Private Server Apps (Kopi, Mailbox Scanner, ExpressVPN Italy & Diagnostic)
// ============================================================================
const ADMIN_APP_PATHS = {
  kopi: '/home/ab/kopi',
  'mailbox-scanner': '/home/ab/mymailboxscanner',
};

const ADMIN_PRESERVED_ENTRIES = new Set([
  '.env',
  '.env.local',
  '.env.production',
  '.env.development',
  '.git',
  'node_modules',
  '.next',
  'data',
  'logs',
  'backups',
]);

function readPkgMeta(dirPath) {
  try {
    const raw = fs.readFileSync(path.join(dirPath, 'package.json'), 'utf8');
    const pkg = JSON.parse(raw);
    return {
      name: String(pkg.name || ''),
      version: String(pkg.version || ''),
      description: String(pkg.description || ''),
    };
  } catch {
    return { name: '', version: '', description: '' };
  }
}

async function readSystemdDetails(unit) {
  const res = await runCmd('systemctl', [
    'show',
    '-p',
    'ActiveState,SubState,MainPID,MemoryCurrent,ActiveEnterTimestamp',
    unit,
  ]);
  const out = { activeState: 'unknown', subState: 'unknown', mainPid: 0, memoryMb: null, startedAt: '' };
  if (!res.ok) return out;
  for (const line of res.stdout.split('\n')) {
    const idx = line.indexOf('=');
    if (idx === -1) continue;
    const k = line.slice(0, idx).trim();
    const v = line.slice(idx + 1).trim();
    if (k === 'ActiveState') out.activeState = v;
    if (k === 'SubState') out.subState = v;
    if (k === 'MainPID') out.mainPid = Number(v) || 0;
    if (k === 'MemoryCurrent') {
      const bytes = Number(v);
      if (Number.isFinite(bytes) && bytes > 0 && bytes < 1e15) {
        out.memoryMb = Math.round(bytes / (1024 * 1024));
      }
    }
    if (k === 'ActiveEnterTimestamp') out.startedAt = v;
  }
  return out;
}

async function readGitMeta(dirPath) {
  if (!fs.existsSync(path.join(dirPath, '.git'))) {
    return { isGit: false, branch: '', remote: '', dirtyCount: 0, lastCommit: '' };
  }
  const [branchRes, remoteRes, statusRes, logRes] = await Promise.all([
    runCmd('git', ['-C', dirPath, 'branch', '--show-current'], 5000),
    runCmd('git', ['-C', dirPath, 'remote', 'get-url', 'origin'], 5000),
    runCmd('git', ['-C', dirPath, 'status', '--porcelain'], 5000),
    runCmd('git', ['-C', dirPath, 'log', '-1', '--format=%h %s (%cr)'], 5000),
  ]);
  const dirtyLines = statusRes.ok ? statusRes.stdout.trim().split('\n').filter(Boolean).length : 0;
  return {
    isGit: true,
    branch: branchRes.ok ? branchRes.stdout.trim() : '',
    remote: remoteRes.ok ? remoteRes.stdout.trim() : '',
    dirtyCount: dirtyLines,
    lastCommit: logRes.ok ? logRes.stdout.trim() : '',
  };
}

async function gracefulRestartKopi() {
  const details = await readSystemdDetails('kopi.service');
  if (!details.mainPid || details.mainPid <= 1) {
    return { ok: false, error: 'kopi.service is not running (no MainPID). Restart via ssh: sudo systemctl restart kopi.' };
  }
  try {
    process.kill(details.mainPid, 'SIGTERM');
  } catch (err) {
    return { ok: false, error: `Could not signal kopi PID ${details.mainPid}: ${err?.message || err}` };
  }
  // Wait briefly for systemd Restart=always (RestartSec=5) to respawn kopi
  await new Promise(r => setTimeout(r, 6500));
  const after = await readSystemdDetails('kopi.service');
  return {
    ok: after.activeState === 'active',
    previousPid: details.mainPid,
    newPid: after.mainPid,
    activeState: after.activeState,
    message:
      after.activeState === 'active'
        ? `Kopi restarted cleanly (PID ${details.mainPid} -> ${after.mainPid}).`
        : `Signaled Kopi (PID ${details.mainPid}); current systemd state: ${after.activeState}/${after.subState}.`,
  };
}

async function rebuildAndRecreateMailboxScanner(onLog = null, onStage = null) {
  const emitLog = msg => {
    if (typeof onLog === 'function' && msg) onLog(msg);
  };
  const setStage = s => {
    if (typeof onStage === 'function') onStage(s);
  };

  const dir = ADMIN_APP_PATHS['mailbox-scanner'];
  setStage('checking_vpn');
  emitLog('==> Checking expressvpn-italy connection...\n');
  const vpnState = await inspectVpnContainer('expressvpn-italy', 'running');
  if (vpnState.status !== 'connected') {
    return {
      ok: false,
      error: `Fail-closed guard: expressvpn-italy is "${vpnState.status}" (must be connected before rebuilding/starting mailbox-scanner).`,
    };
  }
  emitLog(`expressvpn-italy connected (${vpnState.region || 'italy'}${vpnState.exitIp ? ` · ${vpnState.exitIp}` : ''}).\n`);

  const secretEnvFile = fs.existsSync(path.join(dir, '.env.production'))
    ? path.join(dir, '.env.production')
    : path.join(dir, '.env');
  const runtimeEnvFile = path.join(dir, '.env');

  if (!fs.existsSync(runtimeEnvFile)) {
    return { ok: false, error: 'Missing /home/ab/mymailboxscanner/.env required for container mount.' };
  }

  const buildArgs = ['build', '--progress=plain', '-t', 'mailbox-scanner:1.0'];
  if (fs.existsSync(secretEnvFile)) {
    buildArgs.push('--secret', `id=app_env,src=${secretEnvFile}`);
  }
  buildArgs.push(dir);

  setStage('building');
  emitLog('==> Building mailbox-scanner:1.0 Docker image (BuildKit)...\n');
  const buildRes = await runCmdStreaming(
    'docker',
    buildArgs,
    { timeoutMs: 420000, env: { DOCKER_BUILDKIT: '1' } },
    emitLog
  );
  const buildLog = [buildRes.stdout, buildRes.stderr].filter(Boolean).join('\n').slice(-24000);
  if (!buildRes.ok) {
    return { ok: false, error: 'Docker build failed for mailbox-scanner:1.0.', output: buildLog };
  }

  // Stop & recreate container attached strictly to expressvpn-italy's network namespace
  setStage('restarting');
  emitLog('==> Recreating mailbox-scanner container on expressvpn-italy network...\n');
  await runCmd('docker', ['stop', '-t', '15', 'mailbox-scanner'], 25000);
  await runCmd('docker', ['rm', '-f', 'mailbox-scanner'], 15000);

  const runRes = await runCmd(
    'docker',
    [
      'run',
      '-d',
      '--name',
      'mailbox-scanner',
      '--network',
      'container:expressvpn-italy',
      '-v',
      `${runtimeEnvFile}:/app/.env`,
      'mailbox-scanner:1.0',
    ],
    30000
  );
  if (!runRes.ok) {
    return {
      ok: false,
      error: `Image built, but failed to start mailbox-scanner container: ${runRes.stderr || 'unknown error'}`,
      output: buildLog,
    };
  }

  emitLog('==> mailbox-scanner:1.0 is live on https://s.0uth.com!\n');
  return {
    ok: true,
    message: 'Rebuilt mailbox-scanner:1.0 and started container on expressvpn-italy network.',
    output: buildLog,
  };
}

function copyDirectoryPreserving(srcDir, destDir) {
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (ADMIN_PRESERVED_ENTRIES.has(entry.name)) continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      fs.mkdirSync(destPath, { recursive: true });
      copyDirectoryPreserving(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

async function extractAdminZipUpdate(appId, zipInput, onLog = null) {
  const emitLog = msg => {
    if (typeof onLog === 'function' && msg) onLog(msg);
  };
  const targetDir = ADMIN_APP_PATHS[appId];
  if (!targetDir || !fs.existsSync(targetDir)) {
    return { ok: false, error: `App directory not found for ${appId}.` };
  }

  const stamp = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  fs.mkdirSync(CHUNK_UPLOAD_DIR, { recursive: true });
  const tmpZip = path.join(CHUNK_UPLOAD_DIR, `admin-app-${appId}-${stamp}.zip`);
  const stageDir = path.join(CHUNK_UPLOAD_DIR, `admin-app-${appId}-${stamp}-stage`);

  try {
    if (typeof zipInput === 'object' && zipInput?.uploadId) {
      const assembled = assembleChunkedUpload(zipInput.uploadId, tmpZip);
      if (!assembled.ok) {
        return { ok: false, error: assembled.error };
      }
      emitLog(`Assembled chunked ZIP (${(assembled.totalBytes / (1024 * 1024)).toFixed(2)} MB).\n`);
    } else {
      const zipBase64 = typeof zipInput === 'string' ? zipInput : zipInput?.zipBase64 || '';
      const rawBuf = Buffer.from(zipBase64, 'base64');
      if (rawBuf.length < 22 || rawBuf.length > MAX_CHUNKED_ZIP_BYTES) {
        return { ok: false, error: 'ZIP must be between 22 bytes and 500 MB.' };
      }
      fs.writeFileSync(tmpZip, rawBuf);
    }

    fs.mkdirSync(stageDir, { recursive: true });
    const ext = await safeExtractZipToDir(tmpZip, stageDir, { maxUncompressedMb: 1024 });
    if (!ext.ok) {
      return { ok: false, error: ext.error };
    }
    emitLog(`${ext.summary || 'ZIP extracted.'}\n`);

    // Unwrap single top-level folder if present
    const topEntries = fs
      .readdirSync(stageDir, { withFileTypes: true })
      .filter(e => e.name !== '__MACOSX' && e.name !== '.DS_Store');
    const sourceRoot =
      topEntries.length === 1 && topEntries[0].isDirectory()
        ? path.join(stageDir, topEntries[0].name)
        : stageDir;

    copyDirectoryPreserving(sourceRoot, targetDir);
    emitLog(`Applied updated files into ${targetDir} (preserved .env*, data/, logs/, backups/).\n`);
    return { ok: true, summary: ext.summary || '' };
  } finally {
    try {
      fs.rmSync(tmpZip, { force: true });
      fs.rmSync(stageDir, { recursive: true, force: true });
    } catch {}
  }
}

async function handleAdminAppsInventory(res) {
  const [kopiSvc, mailboxSvc, dockerState, italyVpn, kopiGit, mailboxGit] = await Promise.all([
    readSystemdDetails('kopi.service'),
    readSystemdDetails('mailbox-scanner.service'),
    listDockerContainers(),
    inspectVpnContainer('expressvpn-italy', 'running'),
    readGitMeta(ADMIN_APP_PATHS.kopi),
    readGitMeta(ADMIN_APP_PATHS['mailbox-scanner']),
  ]);

  const containers = dockerState.containers || [];
  const mailboxContainer = containers.find(c => c.name === 'mailbox-scanner') || null;
  const italyContainer = containers.find(c => c.name === 'expressvpn-italy') || null;
  const diagContainer = containers.find(c => c.name === 'expressvpn-diagnostic') || null;
  const brokerContainers = containers.filter(c => c.name.startsWith('kopi_broker_'));

  const kopiPkg = readPkgMeta(ADMIN_APP_PATHS.kopi);
  const mailboxPkg = readPkgMeta(ADMIN_APP_PATHS['mailbox-scanner']);

  return sendJson(res, 200, {
    success: true,
    checkedAt: new Date().toISOString(),
    apps: {
      kopi: {
        id: 'kopi',
        name: 'Kopi',
        description: kopiPkg.description || 'Headless Broker Engine & Connection Web Panel',
        version: kopiPkg.version || '1.0.0',
        url: 'https://kopimie.0uth.com',
        sourcePath: ADMIN_APP_PATHS.kopi,
        runtime: 'systemd',
        activeState: kopiSvc.activeState,
        subState: kopiSvc.subState,
        mainPid: kopiSvc.mainPid,
        memoryMb: kopiSvc.memoryMb,
        startedAt: kopiSvc.startedAt,
        git: kopiGit,
        brokers: brokerContainers,
      },
      mailboxScanner: {
        id: 'mailbox-scanner',
        name: 'Mailbox Scanner',
        description: mailboxPkg.description || 'Mailbox Keyword Monitor & Telegram Alert System',
        version: mailboxPkg.version || '2.0.0',
        url: 'https://s.0uth.com',
        sourcePath: ADMIN_APP_PATHS['mailbox-scanner'],
        runtime: 'docker',
        containerState: mailboxContainer?.state || 'missing',
        containerStatus: mailboxContainer?.status || 'Not found',
        image: mailboxContainer?.image || 'mailbox-scanner:1.0',
        supervisorState: mailboxSvc.activeState,
        vpnDependency: 'expressvpn-italy',
        vpnConnected: italyVpn.status === 'connected',
        vpnLocation: italyVpn.region || '',
        vpnExitIp: italyVpn.exitIp || '',
        git: mailboxGit,
      },
      expressvpnItaly: {
        id: 'expressvpn-italy',
        name: 'ExpressVPN Italy',
        description: 'Dedicated Italy VPN gateway for Mailbox Scanner (127.0.0.1:5001 -> :5000)',
        containerState: italyContainer?.state || 'missing',
        containerStatus: italyContainer?.status || 'Not found',
        image: italyContainer?.image || 'expressvpn-italy:14.3.1',
        vpnStatus: italyVpn.status,
        region: italyVpn.region || '',
        exitIp: italyVpn.exitIp || '',
        networkLock: italyVpn.networkLock,
        dependentContainers: italyVpn.dependentContainers || [],
      },
      expressvpnDiagnostic: {
        id: 'expressvpn-diagnostic',
        name: 'ExpressVPN Diagnostic',
        description: 'Diagnostic utility container',
        containerState: diagContainer?.state || 'missing',
        containerStatus: diagContainer?.status || 'Not found',
        image: diagContainer?.image || 'ubuntu:24.04',
      },
    },
    customContainers: containers
      .filter(c => c.name.startsWith('tenant-'))
      .map(c => {
        const slug = c.name.replace(/^tenant-/, '');
        const envInfo = readTenantEnv(slug);
        return {
          ...c,
          envCount: envInfo.keys.length,
          envKeys: envInfo.keys,
        };
      }),
    availableTenantVpns: containers
      .filter(
        c =>
          c.state === 'running' &&
          c.name.startsWith('expressvpn-') &&
          c.name !== 'expressvpn-italy' &&
          c.name !== 'expressvpn-diagnostic' &&
          c.name !== 'expressvpn-debug'
      )
      .map(c => c.name.replace(/^expressvpn-/, '')),
  });
}

async function handleAdminAppsAction(res, body) {
  const appId = typeof body?.appId === 'string' ? body.appId.trim() : '';
  const action = typeof body?.action === 'string' ? body.action.trim() : '';
  const targetContainer = typeof body?.containerName === 'string' ? body.containerName.trim() : '';
  const lines = Math.max(10, Math.min(250, Number(body?.lines) || 100));

  const nodeBinDir = path.dirname(process.execPath);
  const buildEnv = {
    PATH: `${nodeBinDir}:${CONSOLE_HOME_DIR}/.wasmer/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`,
  };

  if (appId === 'kopi') {
    if (
      targetContainer &&
      targetContainer.startsWith('kopi_broker_') &&
      TARGET_RE.test(targetContainer)
    ) {
      if (action === 'logs') {
        const r = await runCmd('docker', ['logs', '--tail', String(lines), targetContainer], 10000);
        return sendJson(res, r.ok ? 200 : 400, {
          success: r.ok,
          logs: redactAgentSecrets([r.stdout, r.stderr].filter(Boolean).join('\n')),
          error: r.ok ? undefined : r.stderr,
        });
      }
      if (action === 'start' || action === 'stop' || action === 'restart') {
        const r = await runCmd('docker', [action, targetContainer], 20000);
        return sendJson(res, r.ok ? 200 : 400, {
          success: r.ok,
          message: r.ok ? `Executed docker ${action} ${targetContainer}.` : undefined,
          error: r.ok ? undefined : r.stderr,
        });
      }
    }
    if (action === 'logs') {
      const r = await runCmd(
        'journalctl',
        ['-u', 'kopi.service', '-n', String(lines), '--no-pager', '--output=short-iso'],
        10000
      );
      return sendJson(res, r.ok ? 200 : 500, {
        success: r.ok,
        logs: redactAgentSecrets(r.stdout || r.stderr),
        error: r.ok ? undefined : r.stderr || 'Could not read Kopi logs.',
      });
    }
    if (action === 'restart') {
      const out = await gracefulRestartKopi();
      return sendJson(res, out.ok ? 200 : 500, { success: out.ok, ...out });
    }
    if (action === 'rebuild') {
      const runKopiRebuild = async (onLog, onStage) => {
        const dir = ADMIN_APP_PATHS.kopi;
        onStage?.('installing');
        onLog?.('==> Running npm install for Kopi...\n');
        const inst = await runCmdStreaming(
          'npm',
          ['install', '--no-audit', '--no-fund'],
          { cwd: dir, timeoutMs: 240000, env: buildEnv },
          onLog
        );
        if (!inst.ok) {
          return {
            ok: false,
            error: 'npm install failed for Kopi.',
            output: [inst.stdout, inst.stderr].filter(Boolean).join('\n').slice(-16000),
          };
        }
        onStage?.('building');
        onLog?.('==> Running npm run build for Kopi...\n');
        const bld = await runCmdStreaming(
          'npm',
          ['run', 'build'],
          { cwd: dir, timeoutMs: 300000, env: buildEnv },
          onLog
        );
        const buildLog = [inst.stdout, bld.stdout, bld.stderr].filter(Boolean).join('\n').slice(-16000);
        if (!bld.ok) {
          return { ok: false, error: 'npm run build failed for Kopi.', output: buildLog };
        }
        onStage?.('restarting');
        onLog?.('==> Restarting kopi.service...\n');
        const rst = await gracefulRestartKopi();
        onLog?.(`${rst.message || rst.error || ''}\n`);
        return {
          ok: rst.ok,
          message: rst.message || 'Kopi rebuilt and restarted.',
          output: buildLog,
          error: rst.error,
        };
      };

      if (body?.async === true) {
        const job = createBuildJob({ kind: 'admin_rebuild', appId: 'kopi', title: 'Rebuild Kopi' });
        void (async () => {
          try {
            const out = await runKopiRebuild(
              chunk => appendJobLog(job, chunk),
              stage => { job.stage = stage; }
            );
            finishBuildJob(job, { ok: out.ok, message: out.message, error: out.error });
          } catch (err) {
            finishBuildJob(job, { ok: false, error: err?.message || 'Kopi rebuild failed.' });
          }
        })();
        return sendJson(res, 202, { success: true, async: true, jobId: job.id, status: job.status });
      }

      const out = await runKopiRebuild();
      return sendJson(res, out.ok ? 200 : 500, { success: out.ok, ...out });
    }
    if (action === 'rebuild_broker_image') {
      const runBrokerBuild = async (onLog, onStage) => {
        const dir = ADMIN_APP_PATHS.kopi;
        onStage?.('building');
        onLog?.('==> Building kopi-broker-terminal:latest...\n');
        const bld = await runCmdStreaming(
          'docker',
          ['build', '--progress=plain', '-f', path.join(dir, 'docker', 'Dockerfile'), '-t', 'kopi-broker-terminal:latest', dir],
          { timeoutMs: 360000, env: { DOCKER_BUILDKIT: '1' } },
          onLog
        );
        const output = [bld.stdout, bld.stderr].filter(Boolean).join('\n').slice(-16000);
        return {
          ok: bld.ok,
          message: bld.ok ? 'Rebuilt kopi-broker-terminal:latest.' : undefined,
          error: bld.ok ? undefined : 'Failed to rebuild kopi-broker-terminal image.',
          output,
        };
      };

      if (body?.async === true) {
        const job = createBuildJob({ kind: 'admin_rebuild', appId: 'kopi', title: 'Rebuild Kopi Broker Image' });
        void (async () => {
          try {
            const out = await runBrokerBuild(
              chunk => appendJobLog(job, chunk),
              stage => { job.stage = stage; }
            );
            finishBuildJob(job, { ok: out.ok, message: out.message, error: out.error });
          } catch (err) {
            finishBuildJob(job, { ok: false, error: err?.message || 'Broker image build failed.' });
          }
        })();
        return sendJson(res, 202, { success: true, async: true, jobId: job.id, status: job.status });
      }

      const out = await runBrokerBuild();
      return sendJson(res, out.ok ? 200 : 500, { success: out.ok, ...out });
    }
  }

  if (appId === 'mailbox-scanner') {
    if (action === 'logs') {
      const r = await runCmd('docker', ['logs', '--tail', String(lines), 'mailbox-scanner'], 10000);
      return sendJson(res, r.ok ? 200 : 400, {
        success: r.ok,
        logs: redactAgentSecrets([r.stdout, r.stderr].filter(Boolean).join('\n')),
        error: r.ok ? undefined : r.stderr,
      });
    }
    if (action === 'egress_check') {
      return await handleProjectEgressCheck(res, 'mailbox-scanner');
    }
    if (action === 'start' || action === 'restart') {
      const vpnState = await inspectVpnContainer('expressvpn-italy', 'running');
      if (vpnState.status !== 'connected') {
        return sendJson(res, 409, {
          success: false,
          error: `Fail-closed guard: Refused to ${action} mailbox-scanner because expressvpn-italy is "${vpnState.status}".`,
        });
      }
      const r = await runCmd('docker', [action, 'mailbox-scanner'], 25000);
      return sendJson(res, r.ok ? 200 : 400, {
        success: r.ok,
        message: r.ok ? `Executed docker ${action} mailbox-scanner.` : undefined,
        error: r.ok ? undefined : r.stderr,
      });
    }
    if (action === 'stop') {
      const r = await runCmd('docker', ['stop', '-t', '15', 'mailbox-scanner'], 25000);
      return sendJson(res, r.ok ? 200 : 400, {
        success: r.ok,
        message: r.ok ? 'Stopped mailbox-scanner container (note: mailbox-scanner.service supervisor may auto-restart it).' : undefined,
        error: r.ok ? undefined : r.stderr,
      });
    }
    if (action === 'rebuild') {
      if (body?.async === true) {
        const job = createBuildJob({
          kind: 'admin_rebuild',
          appId: 'mailbox-scanner',
          title: 'Rebuild Mailbox Scanner',
        });
        void (async () => {
          try {
            const out = await rebuildAndRecreateMailboxScanner(
              chunk => appendJobLog(job, chunk),
              stage => { job.stage = stage; }
            );
            finishBuildJob(job, { ok: out.ok, message: out.message, error: out.error });
          } catch (err) {
            finishBuildJob(job, { ok: false, error: err?.message || 'Rebuild failed.' });
          }
        })();
        return sendJson(res, 202, { success: true, async: true, jobId: job.id, status: job.status });
      }
      const out = await rebuildAndRecreateMailboxScanner();
      return sendJson(res, out.ok ? 200 : 500, { success: out.ok, ...out });
    }
  }

  if (appId === 'expressvpn-italy') {
    if (action === 'logs') {
      const r = await runCmd('docker', ['logs', '--tail', String(lines), 'expressvpn-italy'], 10000);
      return sendJson(res, r.ok ? 200 : 400, {
        success: r.ok,
        logs: redactAgentSecrets([r.stdout, r.stderr].filter(Boolean).join('\n')),
        error: r.ok ? undefined : r.stderr,
      });
    }
    if (action === 'egress_check') {
      return await handleProjectEgressCheck(res, 'expressvpn-italy');
    }
    if (action === 'reconnect') {
      const requested = typeof body?.region === 'string' && body.region.trim() ? body.region.trim() : 'italy-naples';
      const check = await validateLiveVpnRegion(requested);
      if (!check.ok || !check.region) {
        return sendJson(res, 400, { success: false, error: check.error || 'Invalid ExpressVPN region.' });
      }
      const region = check.region;
      await runCmd('docker', ['exec', 'expressvpn-italy', '/opt/expressvpn/bin/expressvpnctl', 'disconnect'], 15000);
      const r = await runCmd(
        'docker',
        ['exec', 'expressvpn-italy', '/opt/expressvpn/bin/expressvpnctl', 'connect', region],
        30000
      );
      const live = await inspectVpnContainer('expressvpn-italy', 'running');
      return sendJson(res, r.ok ? 200 : 500, {
        success: r.ok,
        message: r.ok ? `Connected expressvpn-italy to ${live.region || region} (IP: ${live.exitIp || 'checking'}).` : undefined,
        error: r.ok ? undefined : r.stderr || r.stdout || 'Reconnect failed.',
        vpn: live,
      });
    }
    if (action === 'restart') {
      const r = await runCmd('docker', ['restart', 'expressvpn-italy'], 30000);
      return sendJson(res, r.ok ? 200 : 400, {
        success: r.ok,
        message: r.ok ? 'Restarted expressvpn-italy container.' : undefined,
        error: r.ok ? undefined : r.stderr,
      });
    }
  }

  if (appId === 'expressvpn-diagnostic') {
    if (action === 'logs') {
      const r = await runCmd('docker', ['logs', '--tail', String(lines), 'expressvpn-diagnostic'], 10000);
      return sendJson(res, r.ok ? 200 : 400, {
        success: r.ok,
        logs: redactAgentSecrets([r.stdout, r.stderr].filter(Boolean).join('\n')),
        error: r.ok ? undefined : r.stderr,
      });
    }
    if (action === 'egress_check') {
      return await handleProjectEgressCheck(res, 'expressvpn-diagnostic');
    }
    if (action === 'start' || action === 'stop' || action === 'restart') {
      const r = await runCmd('docker', [action, 'expressvpn-diagnostic'], 20000);
      return sendJson(res, r.ok ? 200 : 400, {
        success: r.ok,
        message: r.ok ? `Executed docker ${action} expressvpn-diagnostic.` : undefined,
        error: r.ok ? undefined : r.stderr,
      });
    }
  }

  if (appId === 'custom') {
    if (
      !targetContainer ||
      !targetContainer.startsWith('tenant-') ||
      !TARGET_RE.test(targetContainer) ||
      isProtectedWorkload(targetContainer)
    ) {
      return sendJson(res, 400, { success: false, error: 'Invalid custom app container name.' });
    }
    if (action === 'logs') {
      const r = await runCmd('docker', ['logs', '--tail', String(lines), targetContainer], 10000);
      return sendJson(res, r.ok ? 200 : 400, {
        success: r.ok,
        logs: redactAgentSecrets([r.stdout, r.stderr].filter(Boolean).join('\n')),
        error: r.ok ? undefined : r.stderr,
      });
    }
    if (action === 'egress_check') {
      return await handleProjectEgressCheck(res, targetContainer);
    }
    if (action === 'start' || action === 'stop' || action === 'restart') {
      if (action === 'start' || action === 'restart') {
        const slug = targetContainer.replace(/^tenant-/, '');
        const existingSpec = readTenantRunSpec(slug) || (await inferRunSpecFromContainer(targetContainer, slug));
        if (existingSpec?.vpnSlot) {
          const check = await ensureVpnGatewaySlotReady(existingSpec.vpnSlot);
          if (!check.ok) {
            return sendJson(res, 409, { success: false, error: check.error });
          }
        }
      }
      const r = await runCmd('docker', [action, targetContainer], 20000);
      return sendJson(res, r.ok ? 200 : 400, {
        success: r.ok,
        message: r.ok ? `Executed docker ${action} ${targetContainer}.` : undefined,
        error: r.ok ? undefined : r.stderr,
      });
    }
    if (action === 'get_env') {
      const slug = targetContainer.replace(/^tenant-/, '');
      if (!SLUG_RE.test(slug)) {
        return sendJson(res, 400, { success: false, error: 'Invalid app slug.' });
      }
      const envInfo = readTenantEnv(slug);
      return sendJson(res, 200, {
        success: true,
        envText: envInfo.envText,
        entries: envInfo.entries,
        envKeys: envInfo.keys,
        envCount: envInfo.keys.length,
      });
    }
    if (action === 'set_env') {
      const slug = targetContainer.replace(/^tenant-/, '');
      if (!SLUG_RE.test(slug)) {
        return sendJson(res, 400, { success: false, error: 'Invalid app slug.' });
      }
      const rawEnv = body?.envText !== undefined ? body.envText : body?.envVars ?? '';
      const parsed = parseAndValidateEnvInput(rawEnv);
      if (!parsed.ok) {
        return sendJson(res, 400, { success: false, error: parsed.error });
      }
      let spec = readTenantRunSpec(slug);
      if (!spec) {
        spec = await inferRunSpecFromContainer(targetContainer, slug);
      }
      const envPath = writeTenantEnv(slug, parsed.entries) || '';
      if (!spec) {
        return sendJson(res, 200, {
          success: true,
          restarted: false,
          envCount: parsed.keys.length,
          envKeys: parsed.keys,
          message: `Saved ${parsed.keys.length} env var(s). Redeploy ZIP to apply to a missing container.`,
        });
      }
      if (spec.vpnSlot) {
        const check = await ensureVpnGatewaySlotReady(spec.vpnSlot);
        if (!check.ok) {
          return sendJson(res, 409, {
            success: false,
            error: `Saved .env, but refused to restart container: ${check.error}`,
          });
        }
      } else if (spec.vpnProfile) {
        const vpnStatus = await runCmd(
          'docker',
          ['exec', `expressvpn-${spec.vpnProfile}`, '/opt/expressvpn/bin/expressvpnctl', 'status'],
          10000
        );
        if (!vpnStatus.ok || !/connected to/i.test(vpnStatus.stdout)) {
          return sendJson(res, 409, {
            success: false,
            error: `Saved .env, but refused to restart container: expressvpn-${spec.vpnProfile} is not connected.`,
          });
        }
      }
      await runCmd('docker', ['rm', '-f', targetContainer], 20000);
      const nonEmptyKeys = parsed.entries
        .filter(e => String(e.value || '').trim() !== '')
        .map(e => e.key);
      const dockerArgs = buildTenantDockerRunArgs(spec, envPath, nonEmptyKeys);
      const runRes = await runCmd('docker', dockerArgs, 90000);
      if (!runRes.ok) {
        return sendJson(res, 500, {
          success: false,
          error: runRes.stderr || 'Saved .env but failed to recreate container.',
        });
      }
      writeTenantRunSpec(slug, spec);
      return sendJson(res, 200, {
        success: true,
        restarted: true,
        envCount: parsed.keys.length,
        envKeys: parsed.keys,
        message: `Applied ${parsed.keys.length} env var(s) and restarted ${targetContainer}.`,
      });
    }
    if (action === 'delete') {
      const slug = targetContainer.replace(/^tenant-/, '');
      if (!SLUG_RE.test(slug)) {
        return sendJson(res, 400, { success: false, error: 'Invalid app slug.' });
      }
      await runCmd('docker', ['rm', '-f', targetContainer], 20000);
      await runCmd('docker', ['rmi', '-f', `tenant-img-${slug}:latest`], 20000);
      // Clean up strictly per-slug isolated VPN volumes (never touches expressvpn-config / expressvpn-data)
      await runCmd('docker', ['volume', 'rm', '-f', `evpn-${slug}-config`, `evpn-${slug}-data`], 15000);
      const envPaths = getTenantEnvPaths(slug);
      if (envPaths) {
        try { fs.unlinkSync(envPaths.envPath); } catch {}
        try { fs.unlinkSync(envPaths.runSpecPath); } catch {}
      }
      const tenantDir = path.resolve(TENANT_BASE_DIR, slug);
      if (tenantDir.startsWith(path.resolve(TENANT_BASE_DIR) + path.sep)) {
        try {
          fs.rmSync(tenantDir, { recursive: true, force: true });
        } catch {}
      }
      const tenantDataDir = path.resolve(TENANT_DATA_DIR, slug);
      if (tenantDataDir.startsWith(path.resolve(TENANT_DATA_DIR) + path.sep)) {
        try {
          fs.rmSync(tenantDataDir, { recursive: true, force: true });
        } catch {}
      }
      try {
        const routes = loadTenantRoutes();
        let changed = false;
        for (const [host, entry] of Object.entries(routes)) {
          if (entry?.slug === slug) {
            delete routes[host];
            changed = true;
          }
        }
        if (changed) {
          fs.writeFileSync(ROUTES_FILE, JSON.stringify(routes, null, 2) + '\n', { mode: 0o640 });
        }
      } catch {}
      return sendJson(res, 200, {
        success: true,
        message: `Removed container ${targetContainer}, image, files, and route.`,
      });
    }
  }

  return sendJson(res, 400, { success: false, error: `Unsupported action "${action}" for app "${appId}".` });
}

async function runAdminAppsUpdateCore(body, onLog = null, onStage = null) {
  const emitLog = msg => {
    if (typeof onLog === 'function' && msg) onLog(msg);
  };
  const setStage = s => {
    if (typeof onStage === 'function') onStage(s);
  };

  const appId = typeof body?.appId === 'string' ? body.appId.trim() : '';
  const zipBase64 = typeof body?.zipBase64 === 'string' ? body.zipBase64.trim() : '';
  const uploadId = typeof body?.uploadId === 'string' ? body.uploadId.trim() : '';
  const gitPull = Boolean(body?.gitPull);

  if (appId !== 'kopi' && appId !== 'mailbox-scanner') {
    return { status: 400, payload: { success: false, error: 'Updates are supported for kopi and mailbox-scanner.' } };
  }

  const targetDir = ADMIN_APP_PATHS[appId];
  let prepLog = '';

  if (uploadId || zipBase64) {
    setStage('extracting');
    emitLog(`==> Extracting update ZIP for ${appId}...\n`);
    const ext = await extractAdminZipUpdate(appId, uploadId ? { uploadId } : { zipBase64 }, emitLog);
    if (!ext.ok) {
      return { status: 400, payload: { success: false, error: ext.error || 'Could not extract update ZIP.' } };
    }
    prepLog = `Extracted ZIP into ${targetDir} (preserved .env*, data/, logs/, backups/).\n${ext.summary ? ext.summary + '\n' : ''}`;
  } else if (gitPull) {
    setStage('git_pull');
    emitLog(`==> Running git pull in ${targetDir}...\n`);
    const pull = await runCmdStreaming('git', ['-C', targetDir, 'pull', '--ff-only'], { timeoutMs: 45000 }, emitLog);
    if (!pull.ok) {
      return {
        status: 400,
        payload: {
          success: false,
          error: pull.stderr || 'git pull failed (ensure git remote origin is configured and working tree is clean).',
        },
      };
    }
    prepLog = `git pull:\n${pull.stdout}\n`;
  } else {
    return { status: 400, payload: { success: false, error: 'Provide uploadId, zipBase64, or gitPull: true.' } };
  }

  if (appId === 'kopi') {
    const nodeBinDir = path.dirname(process.execPath);
    const buildEnv = {
      PATH: `${nodeBinDir}:${CONSOLE_HOME_DIR}/.wasmer/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`,
    };
    setStage('installing');
    emitLog('==> Running npm install for Kopi...\n');
    const inst = await runCmdStreaming(
      'npm',
      ['install', '--no-audit', '--no-fund'],
      { cwd: targetDir, timeoutMs: 240000, env: buildEnv },
      emitLog
    );
    if (!inst.ok) {
      return {
        status: 500,
        payload: {
          success: false,
          error: 'Update files applied, but npm install failed for Kopi.',
          output: `${prepLog}${inst.stdout}\n${inst.stderr}`.slice(-20000),
        },
      };
    }
    setStage('building');
    emitLog('==> Running npm run build for Kopi...\n');
    const bld = await runCmdStreaming(
      'npm',
      ['run', 'build'],
      { cwd: targetDir, timeoutMs: 300000, env: buildEnv },
      emitLog
    );
    const combined = `${prepLog}${inst.stdout}\n${bld.stdout}\n${bld.stderr}`.slice(-20000);
    if (!bld.ok) {
      return {
        status: 500,
        payload: {
          success: false,
          error: 'Update files applied, but npm run build failed for Kopi.',
          output: combined,
        },
      };
    }
    setStage('restarting');
    emitLog('==> Restarting kopi.service...\n');
    const rst = await gracefulRestartKopi();
    emitLog(`${rst.message || rst.error || ''}\n`);
    return {
      status: rst.ok ? 200 : 500,
      payload: {
        success: rst.ok,
        message: rst.message || 'Kopi updated, built, and restarted.',
        output: combined,
        error: rst.error,
      },
    };
  }

  const mb = await rebuildAndRecreateMailboxScanner(emitLog, setStage);
  return {
    status: mb.ok ? 200 : 500,
    payload: {
      success: mb.ok,
      message: mb.message,
      error: mb.error,
      output: `${prepLog}${mb.output || ''}`.slice(-24000),
    },
  };
}

async function handleAdminAppsUpdate(res, body) {
  const appId = typeof body?.appId === 'string' ? body.appId.trim() : '';
  if (appId !== 'kopi' && appId !== 'mailbox-scanner') {
    return sendJson(res, 400, { success: false, error: 'Updates are supported for kopi and mailbox-scanner.' });
  }

  if (body?.async === true) {
    const job = createBuildJob({
      kind: body?.gitPull ? 'admin_git_update' : 'admin_zip_update',
      appId,
      title: `${body?.gitPull ? 'Git Pull & Rebuild' : 'ZIP Update'} ${appId}`,
      meta: body?.meta && typeof body.meta === 'object' ? body.meta : {},
    });
    void (async () => {
      try {
        const out = await runAdminAppsUpdateCore(
          body,
          chunk => appendJobLog(job, chunk),
          stage => { job.stage = stage; }
        );
        finishBuildJob(job, {
          ok: Boolean(out.payload?.success),
          message: out.payload?.message || `Updated ${appId}.`,
          error: out.payload?.error || `Failed to update ${appId}.`,
          result: out.payload,
        });
      } catch (err) {
        finishBuildJob(job, { ok: false, error: err?.message || `Unexpected error updating ${appId}.` });
      }
    })();
    return sendJson(res, 202, { success: true, async: true, jobId: job.id, status: job.status });
  }

  const out = await runAdminAppsUpdateCore(body);
  return sendJson(res, out.status, out.payload);
}

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url || '/', `http://${BIND_HOST}:${PORT}`);
    const pathWithQuery = parsedUrl.pathname + parsedUrl.search;
    const bodyLimit =
      parsedUrl.pathname === '/api/deploy/zip' || parsedUrl.pathname === '/api/admin-apps/update'
        ? MAX_DEPLOY_BODY_BYTES
        : parsedUrl.pathname === '/api/uploads/chunk'
          ? MAX_CHUNK_BODY_BYTES
          : parsedUrl.pathname === '/api/admin-apps/action'
            ? 128 * 1024
            : MAX_BODY_BYTES;
    const rawBody = req.method === 'POST' || req.method === 'PUT' ? await readRequestBody(req, bodyLimit) : '';

    const authErr = verifyRequestAuth(req, pathWithQuery, rawBody);
    if (authErr) {
      return sendJson(res, 401, { success: false, error: authErr });
    }

    let jsonBody = {};
    if (rawBody) {
      try {
        jsonBody = JSON.parse(rawBody);
      } catch {
        return sendJson(res, 400, { success: false, error: 'Invalid JSON request body.' });
      }
    }

    const pathname = parsedUrl.pathname;
    const method = (req.method || 'GET').toUpperCase();

    if (method === 'GET' && pathname === '/api/health') {
      return await handleHealth(res);
    }
    if (method === 'GET' && pathname === '/api/inventory') {
      return await handleInventory(res);
    }
    if (method === 'GET' && pathname === '/api/vpn/profiles') {
      return await handleListVpnProfiles(res);
    }
    if (method === 'GET' && pathname === '/api/vpn-gateways') {
      return await handleListVpnGateways(res);
    }
    const vpnGwActionMatch = pathname.match(/^\/api\/vpn-gateways\/([^/]+)\/(login|connect|disconnect|logout)$/);
    if (method === 'POST' && vpnGwActionMatch) {
      const [, rawSlot, action] = vpnGwActionMatch;
      const slot = decodeURIComponent(rawSlot);
      if (action === 'login') return await handleVpnGatewayLogin(res, slot, jsonBody);
      if (action === 'connect') return await handleVpnGatewayConnect(res, slot, jsonBody);
      if (action === 'disconnect') return await handleVpnGatewayDisconnect(res, slot, jsonBody);
      if (action === 'logout') return await handleVpnGatewayLogout(res, slot);
    }
    if (method === 'GET' && pathname === '/api/vpn/regions') {
      return await handleVpnRegions(res, parsedUrl.searchParams.get('refresh') === '1');
    }
    if (method === 'POST' && pathname === '/api/vpn/profiles') {
      return await handleVpnCreate(res, jsonBody);
    }
    if (method === 'POST' && pathname === '/api/domains/probe') {
      return await handleDomainProbe(res, jsonBody);
    }
    if (method === 'POST' && pathname === '/api/deploy/zip') {
      return await handleDeployZip(res, jsonBody);
    }
    if (method === 'POST' && pathname === '/api/tunnels/connect') {
      return await handleTunnelConnect(res, jsonBody);
    }
    if (method === 'POST' && pathname === '/api/console/exec') {
      return await handleConsoleExec(res, jsonBody);
    }
    if (method === 'POST' && pathname === '/api/uploads/chunk') {
      return handleUploadChunk(res, jsonBody);
    }
    const jobMatch = pathname.match(/^\/api\/jobs\/([^/]+)$/);
    if (method === 'GET' && jobMatch) {
      return handleGetJob(res, decodeURIComponent(jobMatch[1]), parsedUrl.searchParams.get('claim') === '1');
    }
    if (method === 'GET' && pathname === '/api/admin-apps') {
      return await handleAdminAppsInventory(res);
    }
    if (method === 'POST' && pathname === '/api/admin-apps/action') {
      return await handleAdminAppsAction(res, jsonBody);
    }
    if (method === 'POST' && pathname === '/api/admin-apps/update') {
      return await handleAdminAppsUpdate(res, jsonBody);
    }

    const vpnActionMatch = pathname.match(/^\/api\/vpn\/profiles\/([^/]+)\/(login|connect|logout)$/);
    if (method === 'POST' && vpnActionMatch) {
      const [, rawProfile, action] = vpnActionMatch;
      const profile = decodeURIComponent(rawProfile);
      if (action === 'login') return await handleVpnLogin(res, profile, jsonBody);
      if (action === 'connect') return await handleVpnConnect(res, profile, jsonBody);
      if (action === 'logout') return await handleVpnLogout(res, profile);
    }

    const vpnDeleteMatch = pathname.match(/^\/api\/vpn\/profiles\/([^/]+)$/);
    if (method === 'DELETE' && vpnDeleteMatch) {
      return await handleVpnDelete(res, decodeURIComponent(vpnDeleteMatch[1]));
    }

    const projectActionMatch = pathname.match(/^\/api\/projects\/([^/]+)\/(start|stop|restart)$/);
    if (method === 'POST' && projectActionMatch) {
      const [, rawTarget, action] = projectActionMatch;
      return await handleProjectAction(res, decodeURIComponent(rawTarget), action, jsonBody);
    }

    const projectLogsMatch = pathname.match(/^\/api\/projects\/([^/]+)\/logs$/);
    if (method === 'GET' && projectLogsMatch) {
      const target = decodeURIComponent(projectLogsMatch[1]);
      const runtimeType = parsedUrl.searchParams.get('runtimeType') || 'docker';
      const lines = parsedUrl.searchParams.get('lines') || '80';
      return await handleProjectLogs(res, target, runtimeType, lines);
    }

    const projectEgressMatch = pathname.match(/^\/api\/projects\/([^/]+)\/egress-check$/);
    if (method === 'GET' && projectEgressMatch) {
      return await handleProjectEgressCheck(res, decodeURIComponent(projectEgressMatch[1]));
    }

    return sendJson(res, 404, { success: false, error: 'Unknown agent endpoint.' });
  } catch (err) {
    console.error('[host-agent] Error:', err?.message || err);
    return sendJson(res, 500, { success: false, error: 'Internal host agent error.' });
  }
});

server.listen(PORT, BIND_HOST, () => {
  console.log(`[host-agent] Listening on http://${BIND_HOST}:${PORT} (loopback only)`);
});

// Zero-sudo loopback HTTP reverse proxy for hosted tenant sites (Cloudflare Tunnel -> 127.0.0.1:4191)
const tenantRouter = http.createServer((req, res) => {
  const rawHost = String(req.headers.host || '').split(':')[0].trim().toLowerCase();

  // Built-in domain-pool health verification endpoint (proves wildcard/apex reaches this host)
  if ((req.url || '').split('?')[0] === '/__ish_domain_health') {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Host-Router': 'ish-tenant-router',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify({ ok: true, router: 'ish-tenant-router', host: rawHost }));
    return;
  }

  const routes = loadTenantRoutes();
  const target = routes[rawHost];

  if (!target || !target.port) {
    res.writeHead(404, {
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Host-Router': 'ish-tenant-router',
    });
    res.end(`No hosted deployment bound to "${rawHost || 'unknown'}".`);
    return;
  }

  const proxyReq = http.request(
    {
      hostname: target.host || '127.0.0.1',
      port: Number(target.port),
      path: req.url || '/',
      method: req.method,
      headers: {
        ...req.headers,
        'x-forwarded-host': req.headers.host || rawHost,
        'x-forwarded-proto': req.headers['x-forwarded-proto'] || 'https',
      },
      timeout: 60000,
    },
    proxyRes => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res);
    }
  );

  proxyReq.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Hosted application container is starting or unavailable.');
    }
  });

  req.pipe(proxyReq);
});

// WebSocket upgrade tunneling for hosted tenant apps (Cloudflare Tunnel -> 127.0.0.1:4191 -> container)
tenantRouter.on('upgrade', (req, clientSocket, head) => {
  const upgradeHdr = String(req.headers.upgrade || '').trim().toLowerCase();
  const reqUrl = String(req.url || '/');
  if (upgradeHdr !== 'websocket' || /[\r\n\0]/.test(reqUrl)) {
    clientSocket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    clientSocket.destroy();
    return;
  }

  const rawHost = String(req.headers.host || '').split(':')[0].trim().toLowerCase();
  const routes = loadTenantRoutes();
  const target = routes[rawHost];

  if (!target || !target.port) {
    clientSocket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    clientSocket.destroy();
    return;
  }

  const upstream = net.connect(Number(target.port), target.host || '127.0.0.1', () => {
    const headerLines = [`${req.method || 'GET'} ${reqUrl} HTTP/${req.httpVersion || '1.1'}`];
    let hasForwardedHost = false;
    let hasForwardedProto = false;
    const rawHeaders = req.rawHeaders || [];
    for (let i = 0; i < rawHeaders.length; i += 2) {
      const k = String(rawHeaders[i] || '');
      const v = String(rawHeaders[i + 1] ?? '');
      if (/[\r\n\0]/.test(k) || /[\r\n\0]/.test(v)) continue;
      const kl = k.toLowerCase();
      if (kl === 'x-forwarded-host') hasForwardedHost = true;
      if (kl === 'x-forwarded-proto') hasForwardedProto = true;
      headerLines.push(`${k}: ${v}`);
    }
    if (!hasForwardedHost) headerLines.push(`X-Forwarded-Host: ${req.headers.host || rawHost}`);
    if (!hasForwardedProto) headerLines.push('X-Forwarded-Proto: https');

    upstream.write(`${headerLines.join('\r\n')}\r\n\r\n`);
    if (head && head.length > 0) upstream.write(head);

    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });

  const cleanup = () => {
    if (!upstream.destroyed) upstream.destroy();
    if (!clientSocket.destroyed) clientSocket.destroy();
  };

  upstream.setTimeout(3600_000, cleanup);
  clientSocket.setTimeout(3600_000, cleanup);
  upstream.on('error', () => {
    if (!clientSocket.destroyed) {
      try {
        clientSocket.write('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
      } catch {}
    }
    cleanup();
  });
  clientSocket.on('error', cleanup);
  upstream.on('close', cleanup);
  clientSocket.on('close', cleanup);
});

tenantRouter.listen(ROUTER_PORT, BIND_HOST, () => {
  console.log(`[host-router] Tenant HTTP router listening on http://${BIND_HOST}:${ROUTER_PORT} (loopback only)`);
});
