'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { AnimatePresence, motion } from 'framer-motion';
import { useStore } from '@/context/StoreContext';
import { BOOK_PAGES } from './BookStage';
import { CONTAINER_MODE_OPTIONS, FONT_SCALE_OPTIONS, toSafeHttpUrl } from '@/lib/format';
import {
  Heart,
  LogIn,
  Maximize2,
  Minimize2,
} from 'lucide-react';
import {
  SFBag as ShoppingBag,
  SFClose as X,
  SFKey as KeyRound,
  SFMenu as Menu,
  SFMoon as Moon,
  SFPerson as User,
  SFSliders as SlidersHorizontal,
  SFSun as Sun,
} from './AppleIcons';

export default function Navbar() {
  const {
    profile,
    cart,
    setIsCartOpen,
    accountUser,
    setIsAuthModalOpen,
    currentPage,
    goToPage,
    fontScale,
    setFontScale,
    containerMode,
    setContainerMode,
    theme,
    setTheme,
    toggleTheme,
  } = useStore();

  const [mobileOpen, setMobileOpen] = useState(false);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [announcementDismissed, setAnnouncementDismissed] = useState(false);
  const [visible, setVisible] = useState(false);

  const navShellRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 100);
    return () => window.clearTimeout(timer);
  }, []);

  // Close popovers on outside click or Escape
  useEffect(() => {
    if (!prefsOpen && !mobileOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (navShellRef.current && !navShellRef.current.contains(e.target as Node)) {
        setPrefsOpen(false);
        setMobileOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPrefsOpen(false);
        setMobileOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [prefsOpen, mobileOpen]);

  const totalCartItems = cart.reduce((sum, item) => sum + item.quantity, 0);
  const currentMeta = BOOK_PAGES[currentPage] || BOOK_PAGES[0];
  const safeAvatar = toSafeHttpUrl(accountUser?.avatarUrl);

  const handleNavClick = (index: number) => {
    goToPage(index);
    setMobileOpen(false);
    setPrefsOpen(false);
  };

  return (
    <motion.header
      initial={{ opacity: 0, y: -16 }}
      animate={visible ? { opacity: 1, y: 0 } : { opacity: 0, y: -16 }}
      transition={{ duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
      className="pointer-events-none fixed inset-x-0 top-3 z-40 flex flex-col items-center px-3 sm:top-4 sm:px-6"
    >
      <div ref={navShellRef} className="pointer-events-auto relative flex flex-col items-center">
        {/* Slim Optional Announcement Pill */}
        {profile.announcement && !announcementDismissed ? (
          <div className="mb-2 flex max-w-[92vw] items-center gap-2 rounded-full border border-amber-400/30 bg-amber-400/15 px-3.5 py-1 text-[11px] font-medium text-amber-200 shadow-sm backdrop-blur-xl">
            <span className="truncate">{profile.announcement}</span>
            <button
              type="button"
              onClick={() => setAnnouncementDismissed(true)}
              aria-label="Dismiss announcement"
              className="shrink-0 rounded-full p-0.5 text-amber-200/80 hover:text-white cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        ) : null}

        {/* Desktop Floating Glass Pill */}
        <div className="floating-nav-pill hidden items-center gap-1 rounded-full border border-white/10 bg-zinc-900/80 px-2 py-1.5 backdrop-blur-2xl md:inline-flex">
          <nav aria-label="Primary navigation" className="flex items-center gap-0.5">
            {BOOK_PAGES.map((pg, idx) => {
              const active = currentPage === idx;
              return (
                <button
                  key={pg.id}
                  type="button"
                  onClick={() => handleNavClick(idx)}
                  className={`relative rounded-full px-3.5 py-1.5 text-xs font-medium tracking-[-0.01em] transition cursor-pointer ${
                    active ? 'font-semibold text-zinc-950' : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="activeNavPagePill"
                      transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                      className="btn-editorial-primary absolute inset-0 rounded-full"
                    />
                  )}
                  <span className="relative z-10">{pg.label}</span>
                </button>
              );
            })}
            <Link
              href="/donate"
              className="inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium tracking-[-0.01em] text-zinc-400 transition hover:text-zinc-100"
            >
              <Heart className="h-3 w-3 text-amber-300" />
              <span>Donate</span>
            </Link>
          </nav>

          <span aria-hidden="true" className="mx-1.5 h-4 w-px bg-white/10" />

          {/* Clean Compact Action Cluster */}
          <div className="flex items-center gap-1">
            {/* Light / Dark Mode Switch */}
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
              title={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
              className="inline-flex h-8 w-8 items-center justify-center rounded-full text-zinc-300 transition hover:bg-white/10 hover:text-white cursor-pointer"
            >
              {theme === 'light' ? (
                <Moon className="h-3.5 w-3.5" />
              ) : (
                <Sun className="h-3.5 w-3.5 text-amber-300" />
              )}
            </button>

            {/* Display Preferences & Manage Popover Trigger */}
            <button
              type="button"
              onClick={() => setPrefsOpen(prev => !prev)}
              aria-label="Display settings and site management"
              aria-expanded={prefsOpen}
              title="Display settings (Text Size, Width, Theme & Admin)"
              className={`inline-flex h-8 w-8 items-center justify-center rounded-full transition cursor-pointer ${
                prefsOpen
                  ? 'bg-amber-400/20 text-amber-300'
                  : 'text-zinc-300 hover:bg-white/10 hover:text-white'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>

            {/* Unified Account / Google Sign-In Trigger */}
            <button
              type="button"
              onClick={() => {
                setPrefsOpen(false);
                setIsAuthModalOpen(true);
              }}
              aria-label={
                accountUser
                  ? `Account: ${accountUser.name}`
                  : 'Sign in with Google or Access Key'
              }
              title={
                accountUser
                  ? `Signed in as ${accountUser.name} (${accountUser.email})`
                  : 'Sign in with Google or Access Key'
              }
              className={`relative inline-flex h-8 items-center justify-center gap-1.5 rounded-full transition cursor-pointer ${
                accountUser
                  ? 'border border-amber-400/30 bg-amber-400/10 px-2.5 text-xs font-medium text-amber-200 hover:bg-amber-400/20'
                  : 'w-8 text-zinc-300 hover:bg-white/10 hover:text-white'
              }`}
            >
              {accountUser ? (
                <>
                  {safeAvatar ? (
                    <img
                      src={safeAvatar}
                      alt={accountUser.name}
                      referrerPolicy="no-referrer"
                      className="h-4 w-4 rounded-full object-cover"
                    />
                  ) : accountUser.keyHint ? (
                    <KeyRound className="h-3.5 w-3.5 text-amber-300" />
                  ) : (
                    <User className="h-3.5 w-3.5 text-amber-300" />
                  )}
                  <span className="max-w-[72px] truncate text-[11px] font-semibold">
                    {accountUser.name.split(' ')[0] || 'Account'}
                  </span>
                </>
              ) : (
                <User className="h-3.5 w-3.5" />
              )}
            </button>

            {/* Compact Cart Pill */}
            <button
              type="button"
              onClick={() => {
                setPrefsOpen(false);
                setIsCartOpen(true);
              }}
              aria-label="Open shopping cart"
              className="btn-editorial-primary inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold transition cursor-pointer"
            >
              <ShoppingBag className="h-3.5 w-3.5" />
              {totalCartItems > 0 ? (
                <span className="rounded-full bg-zinc-950/15 px-1.5 py-0.5 text-[10px] font-bold leading-none">
                  {totalCartItems}
                </span>
              ) : (
                <span>Cart</span>
              )}
            </button>
          </div>
        </div>

        {/* Mobile Floating Glass Pill */}
        <div className="floating-nav-pill inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-zinc-900/85 px-2 py-1.5 backdrop-blur-2xl md:hidden">
          <button
            type="button"
            onClick={() => setMobileOpen(prev => !prev)}
            aria-label="Toggle navigation menu"
            aria-expanded={mobileOpen}
            className="inline-flex items-center gap-2 rounded-full px-2.5 py-1 text-xs font-semibold text-zinc-100 hover:bg-white/10 cursor-pointer"
          >
            {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            <span>{currentMeta.label}</span>
          </button>

          <span aria-hidden="true" className="h-4 w-px bg-white/10" />

          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full text-zinc-300 hover:bg-white/10 hover:text-white cursor-pointer"
          >
            {theme === 'light' ? (
              <Moon className="h-3.5 w-3.5" />
            ) : (
              <Sun className="h-3.5 w-3.5 text-amber-300" />
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              setMobileOpen(false);
              setIsAuthModalOpen(true);
            }}
            aria-label={accountUser ? `Account: ${accountUser.name}` : 'Sign in'}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full text-zinc-300 hover:bg-white/10 hover:text-white cursor-pointer"
          >
            {safeAvatar ? (
              <img
                src={safeAvatar}
                alt={accountUser?.name || 'Account'}
                referrerPolicy="no-referrer"
                className="h-5 w-5 rounded-full object-cover"
              />
            ) : (
              <User className={`h-3.5 w-3.5 ${accountUser ? 'text-amber-300' : ''}`} />
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              setMobileOpen(false);
              setIsCartOpen(true);
            }}
            aria-label="Open shopping cart"
            className="btn-editorial-primary inline-flex h-8 items-center gap-1 rounded-full px-3 text-xs font-semibold transition cursor-pointer"
          >
            <ShoppingBag className="h-3.5 w-3.5" />
            {totalCartItems > 0 ? (
              <span className="rounded-full bg-zinc-950/15 px-1.5 py-0.5 text-[10px] font-bold leading-none">
                {totalCartItems}
              </span>
            ) : null}
          </button>
        </div>

        {/* Desktop Display & Settings Floating Popover */}
        <AnimatePresence>
          {prefsOpen && (
            <motion.div
              initial={{ opacity: 0, y: -6, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -6, scale: 0.97 }}
              transition={{ duration: 0.16 }}
              className="floating-nav-pill absolute right-0 top-full mt-2.5 hidden w-72 rounded-2xl border border-white/10 bg-zinc-950/95 p-4 backdrop-blur-2xl md:block"
            >
              <div className="space-y-3.5">
                {/* Appearance */}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-zinc-400">Appearance</span>
                  <div className="inline-flex rounded-lg border border-white/10 bg-white/[0.03] p-0.5">
                    <button
                      type="button"
                      onClick={() => setTheme('dark')}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                        theme === 'dark'
                          ? 'bg-amber-400 font-semibold text-zinc-950'
                          : 'text-zinc-400 hover:text-zinc-100'
                      }`}
                    >
                      <Moon className="h-3 w-3" />
                      <span>Dark</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setTheme('light')}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                        theme === 'light'
                          ? 'bg-amber-400 font-semibold text-zinc-950'
                          : 'text-zinc-400 hover:text-zinc-100'
                      }`}
                    >
                      <Sun className="h-3 w-3" />
                      <span>Light</span>
                    </button>
                  </div>
                </div>

                {/* Text Size (Medium Default) */}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-zinc-400">Text Size</span>
                  <div
                    role="group"
                    aria-label="Text size"
                    className="inline-flex rounded-lg border border-white/10 bg-white/[0.03] p-0.5"
                  >
                    {FONT_SCALE_OPTIONS.map(opt => {
                      const active = fontScale === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setFontScale(opt.id)}
                          title={opt.label}
                          aria-label={`Set text size ${opt.label}`}
                          aria-pressed={active}
                          className={`font-mono-code rounded-md px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                            active
                              ? 'bg-amber-400 font-semibold text-zinc-950'
                              : 'text-zinc-400 hover:text-zinc-100'
                          }`}
                        >
                          {opt.shortLabel}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Container vs Container Fluid */}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-zinc-400">Layout Width</span>
                  <div
                    role="group"
                    aria-label="Layout width"
                    className="inline-flex rounded-lg border border-white/10 bg-white/[0.03] p-0.5"
                  >
                    {CONTAINER_MODE_OPTIONS.map(opt => {
                      const active = containerMode === opt.id;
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
                              ? 'bg-amber-400 font-semibold text-zinc-950'
                              : 'text-zinc-400 hover:text-zinc-100'
                          }`}
                        >
                          {opt.id === 'fluid' ? (
                            <Maximize2 className="h-3 w-3" />
                          ) : (
                            <Minimize2 className="h-3 w-3" />
                          )}
                          <span>{opt.shortLabel}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="border-t border-white/[0.08] pt-3">
                  <Link
                    href="/admin"
                    onClick={() => setPrefsOpen(false)}
                    className="flex w-full items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-xs font-medium text-zinc-200 transition hover:border-white/20 hover:bg-white/[0.07]"
                  >
                    <span className="inline-flex items-center gap-2">
                      <SlidersHorizontal className="h-3.5 w-3.5 text-amber-300" />
                      <span>Manage Portfolio &amp; Shop</span>
                    </span>
                    <span className="font-mono-code text-[10px] text-zinc-400">/admin</span>
                  </Link>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Mobile Floating Dropdown Sheet */}
        <AnimatePresence>
          {mobileOpen && (
            <motion.div
              initial={{ opacity: 0, y: -8, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -8, scale: 0.98 }}
              transition={{ duration: 0.16 }}
              className="floating-nav-pill mt-2.5 w-[min(92vw,340px)] rounded-2xl border border-white/10 bg-zinc-950/95 p-3.5 backdrop-blur-2xl md:hidden"
            >
              <nav className="flex flex-col gap-1">
                {BOOK_PAGES.map((pg, idx) => {
                  const active = currentPage === idx;
                  return (
                    <button
                      key={pg.id}
                      type="button"
                      onClick={() => handleNavClick(idx)}
                      className={`flex items-center justify-between rounded-xl px-3 py-2 text-left text-sm font-medium cursor-pointer ${
                        active
                          ? 'bg-amber-400/15 text-amber-200'
                          : 'text-zinc-300 hover:bg-white/5 hover:text-white'
                      }`}
                    >
                      <span>{pg.label}</span>
                      <span className="font-mono-code text-xs opacity-60">{pg.num}</span>
                    </button>
                  );
                })}
                <Link
                  href="/donate"
                  onClick={() => setMobileOpen(false)}
                  className="flex items-center justify-between rounded-xl px-3 py-2 text-left text-sm font-medium text-zinc-300 hover:bg-white/5 hover:text-white"
                >
                  <span className="inline-flex items-center gap-2">
                    <Heart className="h-3.5 w-3.5 text-amber-300" />
                    <span>Donate</span>
                  </span>
                  <span className="font-mono-code text-xs opacity-60">/donate</span>
                </Link>
              </nav>

              <div className="mt-3 space-y-2 border-t border-white/[0.08] pt-3">
                <div className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2">
                  <span className="text-xs font-medium text-zinc-400">Text Size</span>
                  <div className="inline-flex items-center gap-1">
                    {FONT_SCALE_OPTIONS.map(opt => {
                      const active = fontScale === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setFontScale(opt.id)}
                          className={`font-mono-code min-w-[2rem] rounded-md px-2 py-1 text-xs font-medium transition cursor-pointer ${
                            active
                              ? 'bg-amber-400 font-semibold text-zinc-950'
                              : 'bg-zinc-900 text-zinc-300 hover:text-white'
                          }`}
                        >
                          {opt.shortLabel}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2">
                  <span className="text-xs font-medium text-zinc-400">Layout Width</span>
                  <div className="inline-flex items-center gap-1">
                    {CONTAINER_MODE_OPTIONS.map(opt => {
                      const active = containerMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setContainerMode(opt.id)}
                          className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition cursor-pointer ${
                            active
                              ? 'bg-amber-400 font-semibold text-zinc-950'
                              : 'bg-zinc-900 text-zinc-300 hover:text-white'
                          }`}
                        >
                          {opt.id === 'fluid' ? (
                            <Maximize2 className="h-3 w-3" />
                          ) : (
                            <Minimize2 className="h-3 w-3" />
                          )}
                          <span>{opt.shortLabel}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    setIsAuthModalOpen(true);
                  }}
                  className="flex w-full items-center gap-2 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-400/20 cursor-pointer"
                >
                  <LogIn className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                  <span className="truncate">
                    {accountUser ? `${accountUser.name} (Account)` : 'Sign In with Google / Key'}
                  </span>
                </button>

                <Link
                  href="/admin"
                  onClick={() => setMobileOpen(false)}
                  className="flex w-full items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-white/[0.07]"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5 text-amber-300" />
                  <span>Manage Portfolio &amp; Shop</span>
                </Link>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </motion.header>
  );
}
