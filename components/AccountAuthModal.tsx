'use client';

import React from 'react';
import { useStore } from '@/context/StoreContext';
import { toSafeHttpUrl } from '@/lib/format';
import AccessKeyAuthForm from './AccessKeyAuthForm';
import GoogleSignInButton from './GoogleSignInButton';
import { KeyRound, LogOut, ReceiptText, Server, User, X } from 'lucide-react';

export default function AccountAuthModal() {
  const {
    accountUser,
    googleAuthEnabled,
    isAuthModalOpen,
    setIsAuthModalOpen,
    signOutAccount,
    goToPage,
    shopOrders,
  } = useStore();

  if (!isAuthModalOpen) return null;

  const safeAvatar = toSafeHttpUrl(accountUser?.avatarUrl);
  const hasGoogle =
    accountUser?.authProvider === 'google' || accountUser?.authProvider === 'both';
  const hasKey = Boolean(accountUser?.keyHint);

  return (
    <div
      data-modal-open="true"
      onClick={() => setIsAuthModalOpen(false)}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
    >
      <div
        onClick={e => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-white/10 bg-zinc-950 p-5 shadow-2xl space-y-4"
      >
        <div className="flex items-center justify-between">
          <span className="font-mono-code text-xs font-semibold uppercase tracking-wider text-amber-300">
            {accountUser ? 'Your Unified Account' : 'Sign In / Create Account'}
          </span>
          <button
            type="button"
            onClick={() => setIsAuthModalOpen(false)}
            aria-label="Close account modal"
            className="rounded-lg border border-white/10 p-1.5 text-zinc-400 hover:bg-white/5 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {accountUser ? (
          <div className="space-y-4">
            <div className="flex items-center gap-3.5 rounded-xl border border-white/[0.08] bg-zinc-900/70 p-4">
              {safeAvatar ? (
                <img
                  src={safeAvatar}
                  alt={accountUser.name}
                  referrerPolicy="no-referrer"
                  className="h-12 w-12 shrink-0 rounded-full border border-white/15 object-cover"
                />
              ) : (
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-amber-400/30 bg-amber-400/10 text-amber-300">
                  {hasKey ? <KeyRound className="h-5 w-5" /> : <User className="h-5 w-5" />}
                </div>
              )}

              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-bold text-zinc-100">{accountUser.name}</div>
                <div className="truncate text-xs text-zinc-400">{accountUser.email}</div>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {hasGoogle ? (
                    <span className="rounded-md border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                      Google Connected
                    </span>
                  ) : null}
                  {hasKey ? (
                    <span className="font-mono-code rounded-md border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                      Key ••••-{accountUser.keyHint}
                    </span>
                  ) : null}
                </div>
              </div>
            </div>

            {!hasGoogle && googleAuthEnabled ? (
              <div className="rounded-xl border border-white/[0.08] bg-zinc-900/40 p-3.5 space-y-2">
                <p className="text-xs text-zinc-300">
                  Link your Google account so you can sign in with one click on any device and keep
                  all your existing orders and hosting slots.
                </p>
                <GoogleSignInButton
                  mode="customer"
                  enabled={true}
                  size="sm"
                  label="Link Google Account"
                />
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setIsAuthModalOpen(false);
                  goToPage(2);
                }}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-zinc-900/60 px-3 py-2.5 text-xs font-medium text-zinc-200 transition hover:border-white/20 hover:bg-zinc-900 cursor-pointer"
              >
                <ReceiptText className="h-3.5 w-3.5 text-amber-300" />
                <span>Orders ({shopOrders.length})</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsAuthModalOpen(false);
                  goToPage(3);
                }}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-zinc-900/60 px-3 py-2.5 text-xs font-medium text-zinc-200 transition hover:border-white/20 hover:bg-zinc-900 cursor-pointer"
              >
                <Server className="h-3.5 w-3.5 text-amber-300" />
                <span>Hosting</span>
              </button>
            </div>

            <button
              type="button"
              onClick={async () => {
                await signOutAccount();
                setIsAuthModalOpen(false);
              }}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-red-500/25 bg-red-500/10 px-4 py-2.5 text-xs font-semibold text-red-300 transition hover:bg-red-500/20 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        ) : (
          <AccessKeyAuthForm onAuthenticated={() => setIsAuthModalOpen(false)} />
        )}
      </div>
    </div>
  );
}
