'use client';

import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';

interface GoogleSignInButtonProps {
  mode?: 'customer' | 'admin';
  enabled: boolean;
  returnTo?: string;
  label?: string;
  disabledLabel?: string;
  size?: 'sm' | 'md';
  className?: string;
}

function GoogleIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className}>
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.55-.2-2.27H12v4.3h6.44a5.5 5.5 0 0 1-2.39 3.61v3h3.87c2.26-2.08 3.57-5.15 3.57-8.64Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.29v3.09A12 12 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.29 14.29A7.22 7.22 0 0 1 4.91 12c0-.79.14-1.56.38-2.29V6.62H1.29A12 12 0 0 0 0 12c0 1.94.46 3.77 1.29 5.38l4-3.09Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.76c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.62l4 3.09c.94-2.84 3.59-4.95 6.71-4.95Z"
      />
    </svg>
  );
}

export default function GoogleSignInButton({
  mode = 'customer',
  enabled,
  returnTo,
  label = 'Continue with Google',
  disabledLabel = 'Google Sign-In (Disabled)',
  size = 'md',
  className = '',
}: GoogleSignInButtonProps) {
  const [redirecting, setRedirecting] = useState(false);

  const handleClick = () => {
    if (!enabled || redirecting) return;
    setRedirecting(true);

    let target = returnTo;
    if (!target && typeof window !== 'undefined') {
      const currentPath = window.location.pathname || '/';
      const currentHash = window.location.hash || '';
      target = mode === 'admin' ? '/admin' : `${currentPath}${currentHash}`;
    }
    if (!target || !target.startsWith('/') || target.startsWith('//')) {
      target = mode === 'admin' ? '/admin' : '/';
    }

    const url = `/api/auth/google/start?mode=${encodeURIComponent(mode)}&returnTo=${encodeURIComponent(
      target
    )}`;
    window.location.assign(url);
  };

  const sizeClass =
    size === 'sm' ? 'px-3 py-2 text-xs rounded-lg gap-2' : 'px-4 py-2.5 text-sm rounded-xl gap-2.5';

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={!enabled || redirecting}
      title={
        enabled
          ? label
          : 'Google Sign-In is disabled. Configure Google OAuth in Admin Settings to activate.'
      }
      className={`inline-flex w-full items-center justify-center font-medium transition ${sizeClass} ${
        enabled
          ? 'bg-white text-zinc-900 hover:bg-zinc-100 border border-white/20 cursor-pointer shadow-sm disabled:opacity-60'
          : 'bg-white/5 text-zinc-500 border border-white/10 cursor-not-allowed'
      } ${className}`}
    >
      {redirecting ? (
        <Loader2 className="h-4 w-4 animate-spin text-zinc-700" />
      ) : (
        <GoogleIcon className={size === 'sm' ? 'h-3.5 w-3.5 shrink-0' : 'h-4 w-4 shrink-0'} />
      )}
      <span>
        {redirecting ? 'Redirecting to Google...' : enabled ? label : disabledLabel}
      </span>
    </button>
  );
}
