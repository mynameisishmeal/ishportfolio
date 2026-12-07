'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { ControlPlanePayload } from './ControlPlaneTabs';
import {
  AlertTriangle,
  CornerDownLeft,
  ShieldCheck,
  Terminal,
  Trash2,
  Wifi,
} from 'lucide-react';

interface ConsoleEntry {
  id: string;
  command: string;
  cwd: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs?: number;
  truncated?: boolean;
  error?: string;
  blocked?: boolean;
  ranAt: string;
}

const QUICK_COMMANDS = [
  { label: 'docker ps', cmd: 'docker ps --format "table {{.Names}}\\t{{.Status}}\\t{{.Ports}}"' },
  { label: 'docker stats', cmd: 'docker stats --no-stream --format "table {{.Name}}\\t{{.CPUPerc}}\\t{{.MemUsage}}"' },
  { label: 'disk (df -h)', cmd: 'df -h /' },
  { label: 'ram (free -h)', cmd: 'free -h' },
  { label: 'uptime', cmd: 'uptime' },
  { label: 'ports (ss)', cmd: 'ss -tlnp' },
  { label: 'agent status', cmd: 'systemctl status ish-host-agent --no-pager -n 10' },
  { label: 'cloudflared', cmd: 'systemctl status cloudflared --no-pager -n 10' },
  { label: 'ls -la', cmd: 'ls -la' },
];

export default function RemoteConsoleTab({ data }: { data: ControlPlanePayload }) {
  const { agent } = data;
  const hostname = agent.health?.hostname || 'ubuntu';

  const [cwd, setCwd] = useState('/home/ab');
  const [command, setCommand] = useState('');
  const [running, setRunning] = useState(false);
  const [entries, setEntries] = useState<ConsoleEntry[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState<number>(-1);

  const outputEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    outputEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [entries, running]);

  const runCommand = async (rawCmd: string) => {
    const clean = rawCmd.trim();
    if (!clean || running) return;

    if (clean === 'clear' || clean === 'cls') {
      setEntries([]);
      setCommand('');
      return;
    }

    setRunning(true);
    setCommand('');
    setHistory(prev => {
      const next = prev[prev.length - 1] === clean ? prev : [...prev.slice(-49), clean];
      return next;
    });
    setHistoryIdx(-1);

    const ranAt = new Date().toLocaleTimeString();
    const usedCwd = cwd;

    try {
      const res = await fetch('/api/admin/host/console', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: clean, cwd: usedCwd }),
      });
      const json = await res.json().catch(() => null);

      if (!res.ok || !json?.success) {
        setEntries(prev => [
          ...prev,
          {
            id: `${Date.now()}-${Math.random()}`,
            command: clean,
            cwd: usedCwd,
            stdout: '',
            stderr: '',
            exitCode: null,
            blocked: Boolean(json?.blocked || res.status === 403),
            error: json?.error || `Request failed (HTTP ${res.status}).`,
            ranAt,
          },
        ]);
      } else {
        if (typeof json.nextCwd === 'string' && json.nextCwd.trim()) {
          setCwd(json.nextCwd.trim());
        }
        setEntries(prev => [
          ...prev,
          {
            id: `${Date.now()}-${Math.random()}`,
            command: clean,
            cwd: json.cwd || usedCwd,
            stdout: json.stdout || '',
            stderr: json.stderr || '',
            exitCode: typeof json.exitCode === 'number' ? json.exitCode : 0,
            durationMs: json.durationMs,
            truncated: Boolean(json.truncated),
            ranAt,
          },
        ]);
      }
    } catch {
      setEntries(prev => [
        ...prev,
        {
          id: `${Date.now()}-${Math.random()}`,
          command: clean,
          cwd: usedCwd,
          stdout: '',
          stderr: '',
          exitCode: null,
          error: 'Network error reaching Ubuntu Host Agent.',
          ranAt,
        },
      ]);
    } finally {
      setRunning(false);
      window.setTimeout(() => inputRef.current?.focus(), 30);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (history.length === 0) return;
      const nextIdx = historyIdx === -1 ? history.length - 1 : Math.max(0, historyIdx - 1);
      setHistoryIdx(nextIdx);
      setCommand(history[nextIdx] || '');
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIdx === -1) return;
      if (historyIdx >= history.length - 1) {
        setHistoryIdx(-1);
        setCommand('');
      } else {
        const nextIdx = historyIdx + 1;
        setHistoryIdx(nextIdx);
        setCommand(history[nextIdx] || '');
      }
    }
  };

  const shortCwd = cwd.replace(/^\/home\/ab(?=\/|$)/, '~');

  return (
    <div className="space-y-4">
      {/* Tunnel Status & Guardrail Header */}
      <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <Terminal className="h-4 w-4 text-amber-300" />
              <h3 className="font-display text-sm font-bold text-zinc-100">
                Remote Ubuntu Terminal (CGNAT-Bypass)
              </h3>
              {agent.connected ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                  <Wifi className="h-3 w-3" />
                  Tunnel Online ({agent.activeBaseUrl})
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-400/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                  <AlertTriangle className="h-3 w-3" />
                  Host Offline
                </span>
              )}
            </div>
            <p className="text-[11px] text-zinc-400">
              Commands travel encrypted over your outbound Cloudflare Tunnel (Bearer + HMAC-SHA256)
              — works from any network, mobile hotspot, or CGNAT ISP with zero open ports.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-zinc-950/70 px-2.5 py-1 text-[10px] text-zinc-300">
              <ShieldCheck className="h-3 w-3 text-emerald-400" />
              <span>User: ab · NoNewPrivileges · Audited</span>
            </span>
            {entries.length > 0 ? (
              <button
                type="button"
                onClick={() => setEntries([])}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-zinc-950 px-2.5 py-1 text-[11px] font-medium text-zinc-300 hover:text-white cursor-pointer"
              >
                <Trash2 className="h-3 w-3" />
                <span>Clear</span>
              </button>
            ) : null}
          </div>
        </div>

        {/* 1-Click Quick Commands */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 mr-1">
            Quick:
          </span>
          {QUICK_COMMANDS.map(q => (
            <button
              key={q.label}
              type="button"
              disabled={running || !agent.connected}
              onClick={() => void runCommand(q.cmd)}
              className="font-mono-code rounded-lg border border-white/10 bg-zinc-950/80 px-2.5 py-1 text-[11px] text-zinc-200 transition hover:border-amber-400/50 hover:text-amber-200 disabled:opacity-40 cursor-pointer"
            >
              {q.label}
            </button>
          ))}
        </div>
      </div>

      {/* Interactive Console Window (intentionally dark terminal surface in both themes) */}
      <div className="overflow-hidden rounded-2xl border border-white/15 bg-[#0c0d10] shadow-2xl">
        {/* Window Chrome */}
        <div className="flex items-center justify-between border-b border-white/[0.08] bg-[#14161b] px-4 py-2 text-[11px] text-[#9ca3af]">
          <div className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-full bg-rose-500/80" />
            <span className="h-2.5 w-2.5 rounded-full bg-amber-400/80" />
            <span className="h-2.5 w-2.5 rounded-full bg-emerald-400/80" />
            <span className="font-mono-code ml-2 text-[#e5e7eb]">
              ab@{hostname}:{shortCwd}
            </span>
          </div>
          <span className="font-mono-code text-[10px] text-[#9ca3af]">
            ↑/↓ history · clear · 25s timeout
          </span>
        </div>

        {/* Transcript */}
        <div
          onClick={() => inputRef.current?.focus()}
          className="font-mono-code max-h-[420px] min-h-[260px] overflow-y-auto p-4 text-xs leading-relaxed text-[#e5e7eb] space-y-3"
        >
          {entries.length === 0 ? (
            <div className="text-[#9ca3af] space-y-1">
              <p>Connected to Ubuntu via Cloudflare Tunnel ({agent.activeBaseUrl || 'not configured'}).</p>
              <p>
                Click any quick command above or type a command below (e.g.{' '}
                <span className="text-[#f5f5f7]">docker ps</span>,{' '}
                <span className="text-[#f5f5f7]">cd hosted-tenants</span>,{' '}
                <span className="text-[#f5f5f7]">ls -la</span>).
              </p>
              <p className="text-[11px] text-[#6b7280]">
                Note: Runs as unprivileged user <code>ab</code> (no sudo). Protected workloads &amp;
                <code> /etc/cloudflared/token</code> are automatically blocked.
              </p>
            </div>
          ) : (
            entries.map(item => (
              <div key={item.id} className="space-y-1 border-b border-white/[0.06] pb-2.5 last:border-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="break-all">
                    <span className="text-[#34d399]">ab@{hostname}</span>
                    <span className="text-[#9ca3af]">:</span>
                    <span className="text-[#38bdf8]">
                      {item.cwd.replace(/^\/home\/ab(?=\/|$)/, '~')}
                    </span>
                    <span className="text-[#9ca3af]">$ </span>
                    <span className="font-semibold text-[#ffffff]">{item.command}</span>
                  </div>
                  <div className="flex items-center gap-2 text-[10px]">
                    {item.durationMs !== undefined ? (
                      <span className="text-[#9ca3af]">{item.durationMs}ms</span>
                    ) : null}
                    {item.exitCode !== null ? (
                      <span
                        className={`rounded px-1.5 py-0.5 font-semibold ${
                          item.exitCode === 0
                            ? 'bg-emerald-500/20 text-[#34d399]'
                            : 'bg-rose-500/20 text-[#fda4af]'
                        }`}
                      >
                        exit {item.exitCode}
                      </span>
                    ) : null}
                    <span className="text-[#6b7280]">{item.ranAt}</span>
                  </div>
                </div>

                {item.error ? (
                  <pre className="whitespace-pre-wrap break-words rounded-lg bg-rose-500/15 px-2.5 py-1.5 text-[11px] text-[#fda4af]">
                    {item.blocked ? '[BLOCKED] ' : '[ERROR] '}
                    {item.error}
                  </pre>
                ) : null}

                {item.stdout ? (
                  <pre className="whitespace-pre-wrap break-words text-[11px] text-[#e5e7eb]">
                    {item.stdout}
                  </pre>
                ) : null}

                {item.stderr ? (
                  <pre className="whitespace-pre-wrap break-words text-[11px] text-[#fcd34d]">
                    {item.stderr}
                  </pre>
                ) : null}

                {item.truncated ? (
                  <p className="text-[10px] text-[#9ca3af]">[Output truncated at 64 KB]</p>
                ) : null}
              </div>
            ))
          )}

          {running ? (
            <div className="text-[11px] text-[#fcd34d] animate-pulse">
              Running command over Cloudflare Tunnel...
            </div>
          ) : null}
          <div ref={outputEndRef} />
        </div>

        {/* Prompt Input */}
        <form
          onSubmit={e => {
            e.preventDefault();
            void runCommand(command);
          }}
          className="flex items-center gap-2 border-t border-white/[0.08] bg-[#111318] px-4 py-2.5"
        >
          <span className="font-mono-code shrink-0 text-xs text-[#34d399]">
            {shortCwd}$
          </span>
          <input
            ref={inputRef}
            type="text"
            autoComplete="off"
            spellCheck={false}
            disabled={running || !agent.connected}
            value={command}
            onChange={e => setCommand(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              agent.connected
                ? 'Type an Ubuntu command and press Enter...'
                : 'Ubuntu Host Agent is offline'
            }
            className="font-mono-code w-full bg-transparent text-xs text-[#ffffff] placeholder-[#6b7280] outline-none disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={running || !agent.connected || !command.trim()}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#fbbf24] px-3 py-1.5 text-[11px] font-semibold text-[#09090b] hover:bg-[#fcd34d] disabled:opacity-40 cursor-pointer"
          >
            <CornerDownLeft className="h-3 w-3" />
            <span>Run</span>
          </button>
        </form>
      </div>
    </div>
  );
}
