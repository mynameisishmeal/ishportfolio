'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useStore } from '@/context/StoreContext';
import { CONTAINER_MODE_OPTIONS, getContainerClass } from '@/lib/format';
import GoogleSignInButton from '@/components/GoogleSignInButton';
import PasswordInput from '@/components/ui/PasswordInput';
import ProjectsManager from '@/components/admin/ProjectsManager';
import ProductsManager from '@/components/admin/ProductsManager';
import OrdersMessagesManager from '@/components/admin/OrdersMessagesManager';
import LiveChatsManager from '@/components/admin/LiveChatsManager';
import HostRequestsManager from '@/components/admin/HostRequestsManager';
import AdminAppsManager from '@/components/admin/AdminAppsManager';
import ProfileSettingsManager from '@/components/admin/ProfileSettingsManager';
import {
  ArrowLeft,
  Boxes,
  FolderGit2,
  Inbox,
  Lock,
  LogOut,
  Maximize2,
  MessageCircle,
  Minimize2,
  Moon,
  Server,
  Settings,
  ShoppingBag,
  Sun,
} from 'lucide-react';

type AdminTab = 'projects' | 'products' | 'inbox' | 'chats' | 'hosting' | 'apps' | 'settings';

const VALID_ADMIN_TABS: ReadonlySet<AdminTab> = new Set([
  'projects',
  'products',
  'inbox',
  'chats',
  'hosting',
  'apps',
  'settings',
]);
const ADMIN_TAB_STORAGE_KEY = 'ish_admin_active_tab';

function normalizeAdminTab(raw?: string | null): AdminTab | null {
  if (!raw) return null;
  const clean = raw.trim().toLowerCase() as AdminTab;
  return VALID_ADMIN_TABS.has(clean) ? clean : null;
}

export default function AdminClient({
  initialAuthenticated,
  googleAdminEnabled = false,
  initialTab,
  initialSubTab,
}: {
  initialAuthenticated: boolean;
  googleAdminEnabled?: boolean;
  initialTab?: string;
  initialSubTab?: string;
}) {
  const { containerMode, setContainerMode, theme, toggleTheme } = useStore();
  const [authenticated, setAuthenticated] = useState(initialAuthenticated);
  const [pin, setPin] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);
  const [activeTab, setActiveTab] = useState<AdminTab>(
    () => normalizeAdminTab(initialTab) || 'projects'
  );

  const syncTabUrl = (nextTab: AdminTab) => {
    if (typeof window === 'undefined') return;
    try {
      window.sessionStorage.setItem(ADMIN_TAB_STORAGE_KEY, nextTab);
    } catch {}
    const url = new URL(window.location.href);
    url.searchParams.set('tab', nextTab);
    if (nextTab !== 'hosting') {
      url.searchParams.delete('subtab');
    }
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  };

  const handleSelectTab = (nextTab: AdminTab) => {
    setActiveTab(nextTab);
    syncTabUrl(nextTab);
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    const err = url.searchParams.get('auth_error');
    if (err) {
      setLoginError(err);
      url.searchParams.delete('auth_error');
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    }

    const urlTab = normalizeAdminTab(url.searchParams.get('tab'));
    if (urlTab) {
      setActiveTab(urlTab);
      try {
        window.sessionStorage.setItem(ADMIN_TAB_STORAGE_KEY, urlTab);
      } catch {}
      return;
    }

    try {
      const saved = normalizeAdminTab(window.sessionStorage.getItem(ADMIN_TAB_STORAGE_KEY));
      if (saved) {
        setActiveTab(saved);
        url.searchParams.set('tab', saved);
        window.history.replaceState(null, '', url.pathname + url.search + url.hash);
      }
    } catch {}
  }, []);

  const adminContainerClass = getContainerClass(containerMode, 'max-w-5xl');

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoggingIn(true);
    setLoginError('');
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setLoginError(data.error || 'Incorrect PIN.');
      } else {
        setAuthenticated(true);
        setPin('');
      }
    } catch {
      setLoginError('Network error signing in.');
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    await fetch('/api/admin/logout', { method: 'POST' });
    setAuthenticated(false);
  };

  if (!authenticated) {
    return (
      <div className="relative flex min-h-screen items-center justify-center bg-zinc-950 px-4">
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
          title={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
          className="fixed right-4 top-4 inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/10 bg-zinc-900/80 text-zinc-300 backdrop-blur-xl transition hover:border-white/20 hover:text-white cursor-pointer"
        >
          {theme === 'light' ? (
            <Moon className="h-4 w-4" />
          ) : (
            <Sun className="h-4 w-4 text-amber-300" />
          )}
        </button>
        <div className="w-full max-w-sm rounded-2xl border border-white/10 bg-zinc-900/70 p-7 shadow-2xl">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-amber-400/30 bg-amber-400/10 text-amber-300">
            <Lock className="h-5 w-5" />
          </div>

          <h1 className="font-display mt-4 text-center text-xl font-bold text-zinc-100">
            Portfolio &amp; Shop Admin
          </h1>
          <p className="mt-1.5 text-center text-xs text-zinc-400">
            Enter your admin PIN or sign in with an authorized Google account.
          </p>

          <form onSubmit={handleLogin} className="mt-6 space-y-3">
            <PasswordInput
              autoFocus
              required
              value={pin}
              onChange={e => setPin(e.target.value)}
              toggleLabel="admin PIN"
              placeholder="Enter PIN"
              className="w-full rounded-xl border border-white/10 bg-zinc-950 px-4 py-3 text-center text-sm tracking-widest text-zinc-100 outline-none focus:border-amber-400/60"
            />

            {loginError ? (
              <p className="text-center text-xs text-red-400">{loginError}</p>
            ) : null}

            <button
              type="submit"
              disabled={loggingIn}
              className="w-full rounded-xl bg-amber-400 py-3 text-sm font-semibold text-zinc-950 transition hover:bg-amber-300 disabled:opacity-60 cursor-pointer"
            >
              {loggingIn ? 'Signing in...' : 'Sign In with PIN'}
            </button>
          </form>

          <div className="my-4 flex items-center gap-2.5">
            <div className="h-px flex-1 bg-white/10" />
            <span className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
              or
            </span>
            <div className="h-px flex-1 bg-white/10" />
          </div>

          <GoogleSignInButton
            mode="admin"
            enabled={googleAdminEnabled}
            returnTo="/admin"
            label="Continue with Google"
            disabledLabel="Google Admin Login (Disabled)"
          />

          <div className="mt-5 text-center">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 text-xs text-zinc-400 hover:text-zinc-200"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back to Portfolio</span>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const tabs: { id: AdminTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'projects', label: 'Projects', icon: FolderGit2 },
    { id: 'products', label: 'Shop Products', icon: ShoppingBag },
    { id: 'inbox', label: 'Orders & Messages', icon: Inbox },
    { id: 'chats', label: 'Live Chats', icon: MessageCircle },
    { id: 'hosting', label: 'Hosting', icon: Server },
    { id: 'apps', label: 'My Server Apps', icon: Boxes },
    { id: 'settings', label: 'Profile & Settings', icon: Settings },
  ];

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-zinc-950/90 backdrop-blur-xl">
        <div
          className={`flex h-16 items-center justify-between px-4 sm:px-6 ${adminContainerClass}`}
        >
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:text-white"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Live Site</span>
            </Link>
            <h1 className="font-display text-base font-bold text-zinc-100">
              Admin Dashboard
            </h1>
          </div>

          <div className="flex items-center gap-2.5">
            {/* Light / Dark Mode Switch */}
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
              title={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/[0.02] text-zinc-300 transition hover:bg-white/[0.08] hover:text-white cursor-pointer"
            >
              {theme === 'light' ? (
                <Moon className="h-3.5 w-3.5" />
              ) : (
                <Sun className="h-3.5 w-3.5 text-amber-300" />
              )}
            </button>

            {/* Container / Fluid Switcher */}
            <div
              role="group"
              aria-label="Layout width"
              className="inline-flex items-center rounded-lg border border-white/10 bg-white/[0.02] p-0.5"
            >
              {CONTAINER_MODE_OPTIONS.map(opt => {
                const active = containerMode === opt.id;
                const isFluid = opt.id === 'fluid';
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setContainerMode(opt.id)}
                    title={opt.label}
                    aria-label={`Set layout to ${opt.label}`}
                    aria-pressed={active}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
                      active
                        ? 'bg-amber-400 text-zinc-950 font-semibold'
                        : 'text-zinc-400 hover:text-zinc-100'
                    }`}
                  >
                    {isFluid ? (
                      <Maximize2 className="h-3 w-3" />
                    ) : (
                      <Minimize2 className="h-3 w-3" />
                    )}
                    <span className="hidden sm:inline">{opt.shortLabel}</span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-1.5 text-xs font-medium text-zinc-400 transition hover:bg-white/5 hover:text-zinc-100 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      <div className={`px-4 py-8 sm:px-6 ${adminContainerClass}`}>
        {/* Tabs */}
        <div className="mb-8 flex flex-wrap gap-2 border-b border-white/[0.08] pb-4">
          {tabs.map(tab => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => handleSelectTab(tab.id)}
                className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition cursor-pointer ${
                  active
                    ? 'bg-amber-400 text-zinc-950'
                    : 'border border-white/10 bg-white/[0.02] text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Active Panel */}
        {activeTab === 'projects' && <ProjectsManager />}
        {activeTab === 'products' && <ProductsManager />}
        {activeTab === 'inbox' && <OrdersMessagesManager />}
        {activeTab === 'chats' && <LiveChatsManager />}
        {activeTab === 'hosting' && <HostRequestsManager initialSubTab={initialSubTab} />}
        {activeTab === 'apps' && <AdminAppsManager />}
        {activeTab === 'settings' && <ProfileSettingsManager />}
      </div>
    </div>
  );
}
