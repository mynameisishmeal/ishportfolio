'use client';

import React, { useEffect, useRef, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import LoadingScreen from '@/components/LoadingScreen';

interface LoaderMessage {
  label: string;
  detail: string;
}

const SILENT_GET_PATHS = new Set([
  '/api/chat',
  '/api/admin/chats',
  '/api/host/requests',
  '/api/shop/session',
  '/api/admin/host',
  '/api/admin/session',
  '/api/host/auth/me',
  '/api/orders',
  '/api/messages',
  '/api/profile',
  '/api/projects',
  '/api/products',
]);

function describeRequest(pathname: string, method: string): LoaderMessage {
  const m = method.toUpperCase();
  if (pathname.startsWith('/api/admin/apps')) {
    return { label: 'Connecting to Ubuntu Server...', detail: 'Syncing live server apps' };
  }
  if (pathname.startsWith('/api/admin/host/cloudflare')) {
    return { label: 'Syncing Cloudflare...', detail: 'Updating tunnels & DNS records' };
  }
  if (pathname.startsWith('/api/admin/host/console')) {
    return { label: 'Running Ubuntu Command...', detail: 'Executing over Cloudflare Tunnel' };
  }
  if (pathname.startsWith('/api/admin/host/vpn') || pathname.startsWith('/api/host/vpn-regions')) {
    return { label: 'Updating VPN Gateway...', detail: 'Querying ExpressVPN container' };
  }
  if (pathname.startsWith('/api/host/custom-domain') || pathname.startsWith('/api/admin/host/domain')) {
    return { label: 'Checking Domains & DNS...', detail: 'Verifying live DNS routing' };
  }
  if (pathname.startsWith('/api/host/deploy')) {
    return { label: 'Deploying Application...', detail: 'Preparing container & route' };
  }
  if (pathname.startsWith('/api/paystack') || pathname.startsWith('/api/host/pay')) {
    return { label: 'Processing Payment...', detail: 'Verifying transaction securely' };
  }
  if (
    pathname.startsWith('/api/admin/login') ||
    pathname.startsWith('/api/host/auth') ||
    pathname.startsWith('/api/auth/')
  ) {
    return { label: 'Authenticating...', detail: 'Verifying session credentials' };
  }
  if (pathname.startsWith('/api/admin/host')) {
    return { label: 'Syncing Host Control Plane...', detail: 'Communicating with Ubuntu agent' };
  }
  if (m === 'POST' || m === 'PUT' || m === 'PATCH') {
    return { label: 'Saving Changes...', detail: 'Updating server state' };
  }
  if (m === 'DELETE') {
    return { label: 'Removing Item...', detail: 'Applying changes' };
  }
  return { label: 'Loading...', detail: 'Please wait a moment' };
}

function shouldTrackFetch(input: RequestInfo | URL, init?: RequestInit): { track: boolean; msg: LoaderMessage } {
  const fallback = { track: false, msg: { label: 'Loading...', detail: '' } };
  try {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : typeof Request !== 'undefined' && input instanceof Request
            ? input.url
            : '';
    if (!rawUrl) return fallback;

    const resolved = new URL(rawUrl, window.location.origin);
    if (resolved.origin !== window.location.origin) return fallback;
    if (!resolved.pathname.startsWith('/api/')) return fallback;

    // Respect explicit opt-out header
    if (init?.headers) {
      const h = new Headers(init.headers);
      if (h.get('x-skip-global-loader') === '1') return fallback;
    }

    const method = (
      init?.method ||
      (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET')
    ).toUpperCase();

    // Never hijack live build-log polling or dedicated chunked file uploaders (they have their own % progress bars)
    if (resolved.searchParams.has('jobId')) return fallback;
    if (
      (resolved.pathname === '/api/admin/apps' || resolved.pathname === '/api/host/upload') &&
      typeof FormData !== 'undefined' &&
      init?.body instanceof FormData
    ) {
      return fallback;
    }

    // Skip periodic background GET polling endpoints so reading/typing is never interrupted
    if (method === 'GET') {
      if (SILENT_GET_PATHS.has(resolved.pathname)) return fallback;
      if (resolved.pathname.startsWith('/api/admin/chats/')) return fallback;
    }

    return { track: true, msg: describeRequest(resolved.pathname, method) };
  } catch {
    return fallback;
  }
}

export default function GlobalLoadingOverlay() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const routeKey = `${pathname}?${searchParams?.toString() || ''}`;

  const [navLoading, setNavLoading] = useState<LoaderMessage | null>(null);
  const [fetchPending, setFetchPending] = useState(false);
  const [showFetchToast, setShowFetchToast] = useState(false);
  const [manualLoading, setManualLoading] = useState<LoaderMessage | null>(null);
  const [fetchMessage, setFetchMessage] = useState<LoaderMessage>({
    label: 'Loading...',
    detail: 'Please wait a moment',
  });

  const activeCountRef = useRef(0);
  const showTimerRef = useRef<number | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const shownAtRef = useRef<number>(0);
  const navFailsafeRef = useRef<number | null>(null);

  // Clear route navigation loader once Next.js commits the new route
  useEffect(() => {
    setNavLoading(null);
    if (navFailsafeRef.current) {
      window.clearTimeout(navFailsafeRef.current);
      navFailsafeRef.current = null;
    }
  }, [routeKey]);

  // Listen for internal link clicks to trigger immediate navigation loading screen
  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
        return;
      }
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest('a[href]') as HTMLAnchorElement | null;
      if (!anchor) return;
      if (anchor.target && anchor.target !== '_self') return;
      if (anchor.hasAttribute('download')) return;

      const rawHref = anchor.getAttribute('href') || '';
      if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('mailto:') || rawHref.startsWith('tel:')) {
        return;
      }

      try {
        const dest = new URL(anchor.href, window.location.origin);
        if (dest.origin !== window.location.origin) return;
        // Same pathname (hash scroll or query tweak) does not need a full-page nav splash
        if (dest.pathname === window.location.pathname) return;

        setNavLoading(
          dest.pathname.startsWith('/admin')
            ? { label: 'Opening Admin Dashboard...', detail: 'Loading control plane' }
            : { label: 'Loading Page...', detail: 'Navigating smoothly' }
        );
        if (navFailsafeRef.current) window.clearTimeout(navFailsafeRef.current);
        navFailsafeRef.current = window.setTimeout(() => {
          setNavLoading(null);
        }, 12000);
      } catch {
        // Ignore malformed href
      }
    };

    const onManualEvent = (evt: Event) => {
      const detail = (evt as CustomEvent<{ active?: boolean; label?: string; detail?: string }>).detail;
      if (detail?.active) {
        setManualLoading({
          label: detail.label || 'Loading...',
          detail: detail.detail || 'Please wait a moment',
        });
      } else {
        setManualLoading(null);
      }
    };

    document.addEventListener('click', onDocClick, true);
    window.addEventListener('ish:loading', onManualEvent);
    return () => {
      document.removeEventListener('click', onDocClick, true);
      window.removeEventListener('ish:loading', onManualEvent);
      if (navFailsafeRef.current) window.clearTimeout(navFailsafeRef.current);
    };
  }, []);

  // Intercept same-origin interactive API fetches to surface top bar & non-blocking toast when > 280ms
  useEffect(() => {
    const originalFetch = window.fetch.bind(window);

    const startTracked = (msg: LoaderMessage) => {
      activeCountRef.current += 1;
      setFetchMessage(msg);
      setFetchPending(true);

      if (hideTimerRef.current) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }

      if (activeCountRef.current === 1 && !showTimerRef.current) {
        showTimerRef.current = window.setTimeout(() => {
          showTimerRef.current = null;
          // Don't distract from an active streaming Live Build Console modal
          const hasLiveConsole = Boolean(document.querySelector('[data-live-console="true"]'));
          if (activeCountRef.current > 0 && !hasLiveConsole) {
            shownAtRef.current = Date.now();
            setShowFetchToast(true);
          }
        }, 280);
      }
    };

    const stopTracked = () => {
      activeCountRef.current = Math.max(0, activeCountRef.current - 1);
      if (activeCountRef.current > 0) return;

      setFetchPending(false);
      if (showTimerRef.current) {
        window.clearTimeout(showTimerRef.current);
        showTimerRef.current = null;
      }

      const elapsed = Date.now() - shownAtRef.current;
      const remaining = Math.max(0, 220 - elapsed);
      hideTimerRef.current = window.setTimeout(() => {
        hideTimerRef.current = null;
        if (activeCountRef.current === 0) {
          setShowFetchToast(false);
        }
      }, remaining);
    };

    const patchedFetch: typeof window.fetch = async (input, init) => {
      const check = shouldTrackFetch(input, init);
      if (!check.track) {
        return originalFetch(input, init);
      }
      startTracked(check.msg);
      try {
        return await originalFetch(input, init);
      } finally {
        stopTracked();
      }
    };

    window.fetch = patchedFetch;
    return () => {
      window.fetch = originalFetch;
      if (showTimerRef.current) window.clearTimeout(showTimerRef.current);
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    };
  }, []);

  const activeFull = manualLoading || navLoading;
  const activeToast = !activeFull && showFetchToast ? fetchMessage : null;

  return (
    <>
      {/* Slim top-edge progress bar for instant feedback on every tracked request */}
      {fetchPending && !activeFull ? (
        <div
          aria-hidden="true"
          className="fixed top-0 left-0 right-0 z-[9998] h-[3px] overflow-hidden bg-transparent pointer-events-none"
        >
          <div className="ish-loader-bar h-full w-1/2" />
        </div>
      ) : null}

      {/* Full-screen frosted glass loading screen during route transitions & explicit blocking loads */}
      {activeFull ? (
        <LoadingScreen label={activeFull.label} detail={activeFull.detail} variant="fullscreen" />
      ) : null}

      {/* Non-blocking corner toast for in-flight API requests */}
      {activeToast ? (
        <LoadingScreen label={activeToast.label} detail={activeToast.detail} variant="toast" />
      ) : null}
    </>
  );
}
