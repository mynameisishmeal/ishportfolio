'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { motion } from 'framer-motion';
import { useStore } from '@/context/StoreContext';
import { formatPrice } from '@/lib/format';
import type { PublicDonation } from '@/lib/types';
import {
  ArrowLeft,
  Award,
  Check,
  CheckCircle2,
  Coffee,
  Copy,
  CreditCard,
  Heart,
  Landmark,
  Loader2,
  Server,
  Share2,
  ShieldCheck,
  Sparkles,
  Target,
  Wrench,
} from 'lucide-react';
import { SFMoon as Moon, SFSun as Sun } from './AppleIcons';

interface VerifiedDonationReceipt {
  id: string;
  displayName: string;
  anonymous: boolean;
  message: string;
  amount: number;
  currencyCode: string;
  currencySymbol: string;
  paymentMethod: 'Paystack' | 'Bank Transfer';
  paymentStatus: string;
  reference: string;
  paidAt?: string;
  createdAt: string;
}

function generateNarrationCode(): string {
  const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `DBT-${rand}`;
}

interface PresetTier {
  amount: number;
  label: string;
  impact: string;
  popular?: boolean;
}

function getPresetTiersForCurrency(code: string): { tiers: PresetTier[]; monthlyGoal: number } {
  const upper = (code || 'USD').trim().toUpperCase();
  if (upper === 'NGN') {
    return {
      monthlyGoal: 100_000,
      tiers: [
        { amount: 2000, label: 'Coffee', impact: 'Buys a coffee for late-night shipping.' },
        { amount: 5000, label: 'Supporter', impact: 'Helps cover domains & DNS renewals.', popular: true },
        { amount: 10000, label: 'Server Boost', impact: 'Keeps live servers, tunnels & demos running.' },
        { amount: 25000, label: 'Tool Sponsor', impact: 'Backs a new free utility or open release.' },
        { amount: 50000, label: 'Patron', impact: 'Major boost toward monthly hosting & R&D.' },
      ],
    };
  }
  if (upper === 'GHS') {
    return {
      monthlyGoal: 2000,
      tiers: [
        { amount: 25, label: 'Coffee', impact: 'Buys a coffee for late-night shipping.' },
        { amount: 50, label: 'Supporter', impact: 'Helps cover domains & DNS renewals.', popular: true },
        { amount: 100, label: 'Server Boost', impact: 'Keeps live servers, tunnels & demos running.' },
        { amount: 250, label: 'Tool Sponsor', impact: 'Backs a new free utility or open release.' },
        { amount: 500, label: 'Patron', impact: 'Major boost toward monthly hosting & R&D.' },
      ],
    };
  }
  if (upper === 'KES') {
    return {
      monthlyGoal: 25_000,
      tiers: [
        { amount: 300, label: 'Coffee', impact: 'Buys a coffee for late-night shipping.' },
        { amount: 750, label: 'Supporter', impact: 'Helps cover domains & DNS renewals.', popular: true },
        { amount: 1500, label: 'Server Boost', impact: 'Keeps live servers, tunnels & demos running.' },
        { amount: 3500, label: 'Tool Sponsor', impact: 'Backs a new free utility or open release.' },
        { amount: 7500, label: 'Patron', impact: 'Major boost toward monthly hosting & R&D.' },
      ],
    };
  }
  if (upper === 'ZAR') {
    return {
      monthlyGoal: 4000,
      tiers: [
        { amount: 50, label: 'Coffee', impact: 'Buys a coffee for late-night shipping.' },
        { amount: 150, label: 'Supporter', impact: 'Helps cover domains & DNS renewals.', popular: true },
        { amount: 300, label: 'Server Boost', impact: 'Keeps live servers, tunnels & demos running.' },
        { amount: 600, label: 'Tool Sponsor', impact: 'Backs a new free utility or open release.' },
        { amount: 1200, label: 'Patron', impact: 'Major boost toward monthly hosting & R&D.' },
      ],
    };
  }
  return {
    monthlyGoal: 250,
    tiers: [
      { amount: 5, label: 'Coffee', impact: 'Buys a coffee for late-night shipping.' },
      { amount: 15, label: 'Supporter', impact: 'Helps cover domains & DNS renewals.', popular: true },
      { amount: 25, label: 'Server Boost', impact: 'Keeps live servers, tunnels & demos running.' },
      { amount: 50, label: 'Tool Sponsor', impact: 'Backs a new free utility or open release.' },
      { amount: 100, label: 'Patron', impact: 'Major boost toward monthly hosting & R&D.' },
    ],
  };
}

function formatRelativeDate(iso?: string): string {
  if (!iso) return '';
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export default function DonateClient({
  initialDonations,
  initialTotalSupporters,
  initialMonthlyRaised,
}: {
  initialDonations: PublicDonation[];
  initialTotalSupporters: number;
  initialMonthlyRaised: number;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { profile, paymentConfig, accountUser, theme, toggleTheme, containerClass } = useStore();

  const currencyCode = (profile.currencyCode || 'USD').trim().toUpperCase();
  const currencySymbol = (profile.currencySymbol || '$').trim();
  const { tiers: presetTiers, monthlyGoal } = useMemo(
    () => getPresetTiersForCurrency(currencyCode),
    [currencyCode]
  );

  const paystackEnabled = Boolean(paymentConfig.paystackEnabled);
  const bankTransferEnabled = Boolean(paymentConfig.bankTransferEnabled && paymentConfig.bankTransfer);

  const [selectedPreset, setSelectedPreset] = useState<number | null>(
    presetTiers[1]?.amount ?? presetTiers[0]?.amount ?? null
  );
  const [customAmount, setCustomAmount] = useState<string>('');
  const [donorName, setDonorName] = useState<string>('');
  const [donorEmail, setDonorEmail] = useState<string>('');
  const [anonymous, setAnonymous] = useState<boolean>(false);
  const [message, setMessage] = useState<string>('');
  const [method, setMethod] = useState<'Paystack' | 'Bank Transfer'>(
    paystackEnabled ? 'Paystack' : 'Bank Transfer'
  );
  const [narrationCode, setNarrationCode] = useState<string>(() => generateNarrationCode());
  const [websiteTrap, setWebsiteTrap] = useState<string>('');

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [verifying, setVerifying] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [receipt, setReceipt] = useState<VerifiedDonationReceipt | null>(null);

  const [recentDonations, setRecentDonations] = useState<PublicDonation[]>(initialDonations);
  const [totalSupporters, setTotalSupporters] = useState<number>(initialTotalSupporters);
  const [monthlyRaised, setMonthlyRaised] = useState<number>(initialMonthlyRaised);

  const [copiedField, setCopiedField] = useState<string>('');
  const [sharedCopied, setSharedCopied] = useState<boolean>(false);

  // Sync account info if signed in
  useEffect(() => {
    if (accountUser) {
      setDonorName(prev => prev || accountUser.name || '');
      setDonorEmail(prev => prev || accountUser.email || '');
    }
  }, [accountUser]);

  // Keep default payment method aligned if config loads
  useEffect(() => {
    if (!paystackEnabled && bankTransferEnabled) {
      setMethod('Bank Transfer');
    } else if (paystackEnabled && !bankTransferEnabled) {
      setMethod('Paystack');
    }
  }, [paystackEnabled, bankTransferEnabled]);

  // Handle Paystack callback return (?ref=DON-... or ?reference=DON-...)
  useEffect(() => {
    const ref = (searchParams.get('ref') || searchParams.get('reference') || searchParams.get('trxref') || '').trim();
    if (!ref || !ref.startsWith('DON-')) return;

    let cancelled = false;
    setVerifying(true);
    setError('');

    (async () => {
      try {
        const res = await fetch(`/api/donate/verify?reference=${encodeURIComponent(ref)}`, {
          cache: 'no-store',
        });
        const data = await res.json();
        if (cancelled) return;

        if (!res.ok || !data?.success || !data?.donation) {
          setError(data?.error || 'Could not verify your donation yet. Please contact support if you were charged.');
        } else {
          setReceipt(data.donation as VerifiedDonationReceipt);
          // Refresh recent supporters list
          const recRes = await fetch('/api/donate/recent', { cache: 'no-store' }).catch(() => null);
          const recJson = recRes ? await recRes.json().catch(() => null) : null;
          if (!cancelled && recJson?.success && Array.isArray(recJson.donations)) {
            setRecentDonations(recJson.donations);
            setTotalSupporters(Number(recJson.totalSupporters || recJson.donations.length));
            if (typeof recJson.monthlyRaised === 'number') {
              setMonthlyRaised(recJson.monthlyRaised);
            }
          }
        }
      } catch {
        if (!cancelled) {
          setError('Network error verifying your donation. Please refresh this page.');
        }
      } finally {
        if (!cancelled) {
          setVerifying(false);
          router.replace('/donate', { scroll: false });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [searchParams, router]);

  const effectiveAmount = useMemo(() => {
    const customTrim = customAmount.trim();
    if (customTrim !== '') {
      const parsed = Number(customTrim);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    }
    return selectedPreset ?? 0;
  }, [customAmount, selectedPreset]);

  const activeTier = useMemo(() => {
    if (effectiveAmount <= 0) return null;
    const exact = presetTiers.find(t => t.amount === effectiveAmount);
    if (exact) return exact;
    const matched = [...presetTiers].reverse().find(t => effectiveAmount >= t.amount);
    return matched || presetTiers[0] || null;
  }, [effectiveAmount, presetTiers]);

  const goalPercent = useMemo(() => {
    if (!monthlyGoal || monthlyGoal <= 0) return 0;
    return Math.min(100, Math.round((monthlyRaised / monthlyGoal) * 100));
  }, [monthlyRaised, monthlyGoal]);

  const currentMonthName = useMemo(
    () => new Date().toLocaleString('en-US', { month: 'long' }),
    []
  );

  const openFoundingSpots = Math.max(0, 3 - recentDonations.length);

  const minAmount = currencyCode === 'NGN' ? 100 : 1;

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(key);
      window.setTimeout(() => setCopiedField(prev => (prev === key ? '' : prev)), 1800);
    } catch {}
  };

  const handleSharePage = async () => {
    const url = typeof window !== 'undefined' ? `${window.location.origin}/donate` : '/donate';
    try {
      if (navigator.share) {
        await navigator.share({
          title: `Support ${profile.brandTitle || profile.name}`,
          text: `Support ${profile.brandTitle || profile.name}'s builds and tools.`,
          url,
        });
        return;
      }
      await navigator.clipboard.writeText(url);
      setSharedCopied(true);
      window.setTimeout(() => setSharedCopied(false), 2000);
    } catch {}
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!effectiveAmount || effectiveAmount < minAmount) {
      setError(`Please select or enter an amount of at least ${formatPrice(minAmount, currencySymbol, currencyCode)}.`);
      return;
    }

    if (method === 'Paystack') {
      const cleanEmail = donorEmail.trim();
      if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        setError('Please enter a valid email address so Paystack can send your receipt.');
        return;
      }
      setSubmitting(true);
      try {
        const res = await fetch('/api/donate/initialize', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: effectiveAmount,
            donorName: anonymous ? '' : donorName.trim(),
            donorEmail: cleanEmail,
            anonymous,
            message: message.trim(),
            website: websiteTrap,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data?.success || !data?.authorizationUrl) {
          setError(data?.error || 'Could not start Paystack checkout.');
          setSubmitting(false);
          return;
        }
        window.location.href = data.authorizationUrl;
      } catch {
        setError('Network error starting Paystack checkout. Please try again.');
        setSubmitting(false);
      }
      return;
    }

    // Direct Bank Transfer submission
    setSubmitting(true);
    try {
      const res = await fetch('/api/donate/bank', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: effectiveAmount,
          donorName: anonymous ? '' : donorName.trim(),
          donorEmail: donorEmail.trim(),
          anonymous,
          message: message.trim(),
          narrationCode,
          website: websiteTrap,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success || !data?.donation) {
        setError(data?.error || 'Could not record your bank transfer.');
        return;
      }
      setReceipt(data.donation as VerifiedDonationReceipt);
      setNarrationCode(generateNarrationCode());
    } catch {
      setError('Network error submitting your transfer note. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const resetForAnother = () => {
    setReceipt(null);
    setError('');
    setMessage('');
    setNarrationCode(generateNarrationCode());
  };

  const brandName = profile.brandTitle || profile.name || 'iabraham';

  return (
    <div className="studio-grid-bg min-h-screen bg-zinc-950 text-zinc-100">
      {/* Compact Floating Top Navigation */}
      <header className="sticky top-0 z-30 flex justify-center px-3 pt-3 sm:px-6 sm:pt-4">
        <div className="floating-nav-pill flex w-full max-w-5xl items-center justify-between gap-2 rounded-full border border-white/10 bg-zinc-900/80 px-3 py-1.5 backdrop-blur-2xl">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-white/10 hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to {brandName}</span>
          </Link>

          <div className="hidden items-center gap-1.5 text-xs font-semibold text-zinc-200 sm:inline-flex">
            <Heart className="h-3.5 w-3.5 text-amber-300" />
            <span>Support &amp; Donate</span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleSharePage}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-white/10 cursor-pointer"
            >
              {sharedCopied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Link Copied</span>
                </>
              ) : (
                <>
                  <Share2 className="h-3.5 w-3.5" />
                  <span>Share</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
              className="inline-flex h-8 w-8 items-center justify-center rounded-full text-zinc-300 transition hover:bg-white/10 hover:text-white cursor-pointer"
            >
              {theme === 'light' ? (
                <Moon className="h-3.5 w-3.5" />
              ) : (
                <Sun className="h-3.5 w-3.5 text-amber-300" />
              )}
            </button>
          </div>
        </div>
      </header>

      <main className={`mx-auto px-4 pb-20 pt-10 sm:px-6 sm:pt-14 ${containerClass}`}>
        <div className="mx-auto max-w-5xl">
          {/* Editorial Hero Header */}
          <motion.div
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
            className="mx-auto max-w-2xl text-center"
          >
            <div className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/30 bg-amber-400/10 px-3 py-1 text-[11px] font-semibold text-amber-300">
              <Heart className="h-3 w-3" />
              <span>Support Independent Engineering</span>
            </div>

            <h1 className="font-display mt-4 text-3xl font-bold tracking-tight text-zinc-100 sm:text-5xl">
              Fuel the next build.
            </h1>

            <p className="mt-3 text-sm leading-relaxed text-zinc-400 sm:text-base">
              Every contribution directly supports server uptime, free developer utilities, and
              open projects built by <span className="font-semibold text-zinc-200">{brandName}</span>.
              No account needed — takes under 30 seconds.
            </p>
          </motion.div>

          {/* Verifying Paystack Callback Banner */}
          {verifying ? (
            <div className="mx-auto mt-8 flex max-w-xl items-center justify-center gap-3 rounded-2xl border border-amber-400/30 bg-amber-400/10 px-5 py-4 text-sm text-amber-200">
              <Loader2 className="h-4 w-4 animate-spin shrink-0" />
              <span>Verifying your Paystack donation securely...</span>
            </div>
          ) : null}

          {/* Main 2-Column Grid */}
          <div className="mt-10 grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
            {/* Left Column: Interactive Donation Form OR Thank-You Receipt */}
            <motion.section
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, delay: 0.06, ease: [0.16, 1, 0.3, 1] }}
              className="rounded-3xl border border-white/[0.08] bg-zinc-900/70 p-6 sm:p-8 lg:col-span-7"
            >
              {receipt ? (
                <div className="space-y-6 py-2">
                  <div className="flex flex-col items-center text-center">
                    <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-emerald-500/30 bg-emerald-500/15 text-emerald-400">
                      <CheckCircle2 className="h-7 w-7" />
                    </div>
                    <h2 className="font-display mt-4 text-2xl font-bold text-zinc-100">
                      {receipt.paymentMethod === 'Paystack'
                        ? 'Thank you for your donation!'
                        : 'Transfer details received!'}
                    </h2>
                    <p className="mt-2 max-w-md text-xs leading-relaxed text-zinc-400 sm:text-sm">
                      {receipt.paymentMethod === 'Paystack'
                        ? `Your contribution of ${formatPrice(receipt.amount, receipt.currencySymbol, receipt.currencyCode)} has been verified. Truly appreciate your support!`
                        : `We've logged your transfer of ${formatPrice(receipt.amount, receipt.currencySymbol, receipt.currencyCode)} under reference ${receipt.reference}. Thank you so much!`}
                    </p>
                  </div>

                  <div className="space-y-2.5 rounded-2xl border border-white/[0.08] bg-zinc-950/70 p-4 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-zinc-400">Amount</span>
                      <span className="font-mono-code text-sm font-bold text-emerald-400">
                        {formatPrice(receipt.amount, receipt.currencySymbol, receipt.currencyCode)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-zinc-400">Supporter</span>
                      <span className="font-medium text-zinc-100">{receipt.displayName}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-zinc-400">Method</span>
                      <span className="text-zinc-200">{receipt.paymentMethod}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-zinc-400">Status</span>
                      <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300 capitalize">
                        {receipt.paymentStatus === 'paid' ? 'Verified' : 'Pending Confirmation'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-zinc-400">Reference</span>
                      <span className="font-mono-code text-[11px] text-zinc-300">{receipt.reference}</span>
                    </div>
                    {receipt.message ? (
                      <div className="border-t border-white/[0.06] pt-2.5 text-zinc-300">
                        <span className="block text-[11px] text-zinc-500">Your note</span>
                        <p className="mt-1 italic">&ldquo;{receipt.message}&rdquo;</p>
                      </div>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={resetForAnother}
                      className="btn-editorial-primary inline-flex items-center gap-2 rounded-xl bg-amber-400 px-5 py-2.5 text-xs font-semibold text-zinc-950 transition hover:bg-amber-300 cursor-pointer"
                    >
                      <Heart className="h-3.5 w-3.5" />
                      <span>Donate Again</span>
                    </button>
                    <Link
                      href="/"
                      className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.04] px-5 py-2.5 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.08]"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                      <span>Return to Portfolio</span>
                    </Link>
                  </div>
                </div>
              ) : !paystackEnabled && !bankTransferEnabled ? (
                <div className="space-y-4 py-8 text-center">
                  <Heart className="mx-auto h-8 w-8 text-amber-300" />
                  <h2 className="font-display text-lg font-bold text-zinc-100">
                    Donations are being configured
                  </h2>
                  <p className="mx-auto max-w-md text-xs text-zinc-400">
                    Enable Paystack or Bank Transfer in{' '}
                    <Link href="/admin" className="text-amber-300 underline">
                      /admin → Profile &amp; Settings
                    </Link>{' '}
                    to start accepting live donations here immediately.
                  </p>
                </div>
              ) : (
                <form onSubmit={handleSubmit} className="space-y-6">
                  {/* Honeypot field for bots */}
                  <input
                    type="text"
                    name="website"
                    tabIndex={-1}
                    autoComplete="off"
                    value={websiteTrap}
                    onChange={e => setWebsiteTrap(e.target.value)}
                    className="hidden"
                    aria-hidden="true"
                  />

                  {/* Step 1: Choose Amount */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                        1. Choose an amount ({currencyCode})
                      </label>
                      {effectiveAmount > 0 ? (
                        <span className="font-mono-code text-xs font-bold text-amber-300">
                          {formatPrice(effectiveAmount, currencySymbol, currencyCode)}
                        </span>
                      ) : null}
                    </div>

                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                      {presetTiers.map(tier => {
                        const active = customAmount.trim() === '' && selectedPreset === tier.amount;
                        return (
                          <button
                            key={tier.amount}
                            type="button"
                            onClick={() => {
                              setSelectedPreset(tier.amount);
                              setCustomAmount('');
                              setError('');
                            }}
                            className={`relative flex flex-col items-center justify-center rounded-xl border px-2 py-2.5 text-center transition cursor-pointer ${
                              active
                                ? 'border-amber-400/70 bg-amber-400 text-zinc-950 shadow-sm'
                                : 'border-white/10 bg-zinc-950/70 text-zinc-200 hover:border-white/25 hover:bg-white/[0.06]'
                            }`}
                          >
                            {tier.popular ? (
                              <span
                                className={`mb-0.5 rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide ${
                                  active
                                    ? 'bg-zinc-950/15 text-zinc-950'
                                    : 'bg-amber-400/15 text-amber-300'
                                }`}
                              >
                                Popular
                              </span>
                            ) : null}
                            <span className="font-mono-code text-xs font-bold">
                              {formatPrice(tier.amount, currencySymbol, currencyCode)}
                            </span>
                            <span
                              className={`mt-0.5 text-[10px] font-medium ${
                                active ? 'text-zinc-950/80' : 'text-zinc-400'
                              }`}
                            >
                              {tier.label}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {activeTier ? (
                      <div className="flex items-center gap-2 rounded-xl border border-amber-400/20 bg-amber-400/[0.07] px-3 py-2 text-[11px] text-zinc-300">
                        <Sparkles className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                        <span>
                          <strong className="text-zinc-100">{activeTier.label}:</strong> {activeTier.impact}
                        </span>
                      </div>
                    ) : null}

                    <div className="relative">
                      <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 font-mono-code text-xs font-semibold text-zinc-400">
                        {currencySymbol}
                      </span>
                      <input
                        type="number"
                        inputMode="decimal"
                        min={minAmount}
                        step="any"
                        value={customAmount}
                        onChange={e => {
                          setCustomAmount(e.target.value);
                          if (e.target.value.trim() !== '') setSelectedPreset(null);
                          setError('');
                        }}
                        placeholder={`Or enter custom amount (min ${minAmount.toLocaleString()})`}
                        className="w-full rounded-xl border border-white/10 bg-zinc-950 py-2.5 pl-9 pr-4 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition focus:border-amber-400/60"
                      />
                    </div>
                  </div>

                  {/* Step 2: Payment Method */}
                  {paystackEnabled && bankTransferEnabled ? (
                    <div className="space-y-2.5">
                      <span className="block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                        2. Payment Method
                      </span>
                      <div className="grid grid-cols-2 gap-2.5">
                        <button
                          type="button"
                          onClick={() => {
                            setMethod('Paystack');
                            setError('');
                          }}
                          className={`flex items-center justify-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-semibold transition cursor-pointer ${
                            method === 'Paystack'
                              ? 'border-amber-400/70 bg-amber-400/15 text-amber-300'
                              : 'border-white/10 bg-zinc-950/70 text-zinc-400 hover:text-zinc-100'
                          }`}
                        >
                          <CreditCard className="h-3.5 w-3.5" />
                          <span>Card / Apple Pay</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setMethod('Bank Transfer');
                            setError('');
                          }}
                          className={`flex items-center justify-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-semibold transition cursor-pointer ${
                            method === 'Bank Transfer'
                              ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                              : 'border-white/10 bg-zinc-950/70 text-zinc-400 hover:text-zinc-100'
                          }`}
                        >
                          <Landmark className="h-3.5 w-3.5" />
                          <span>Bank Transfer</span>
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {/* Step 3: Supporter Details */}
                  <div className="space-y-3">
                    <span className="block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      {paystackEnabled && bankTransferEnabled ? '3.' : '2.'} Your Details
                    </span>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label htmlFor="donate-name" className="mb-1 block text-[11px] font-medium text-zinc-400">
                          Name {anonymous ? '(hidden publicly)' : '(optional)'}
                        </label>
                        <input
                          id="donate-name"
                          type="text"
                          maxLength={80}
                          disabled={anonymous}
                          value={anonymous ? '' : donorName}
                          onChange={e => setDonorName(e.target.value)}
                          placeholder={anonymous ? 'Anonymous Supporter' : 'Your name or @handle'}
                          className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3.5 py-2.5 text-xs text-zinc-100 placeholder-zinc-500 outline-none transition focus:border-amber-400/60 disabled:opacity-50"
                        />
                      </div>

                      <div>
                        <label htmlFor="donate-email" className="mb-1 block text-[11px] font-medium text-zinc-400">
                          Email {method === 'Paystack' ? '(required for receipt)' : '(optional)'}
                        </label>
                        <input
                          id="donate-email"
                          type="email"
                          required={method === 'Paystack'}
                          maxLength={120}
                          value={donorEmail}
                          onChange={e => setDonorEmail(e.target.value)}
                          placeholder="you@example.com"
                          className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3.5 py-2.5 text-xs text-zinc-100 placeholder-zinc-500 outline-none transition focus:border-amber-400/60"
                        />
                      </div>
                    </div>

                    <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={anonymous}
                        onChange={e => setAnonymous(e.target.checked)}
                        className="h-3.5 w-3.5 rounded border-white/20 accent-amber-400"
                      />
                      <span>Keep my name anonymous on the supporters list</span>
                    </label>

                    <div>
                      <div className="mb-1 flex items-center justify-between text-[11px] text-zinc-400">
                        <label htmlFor="donate-message" className="font-medium">
                          Say something nice (optional)
                        </label>
                        <span className="font-mono-code text-[10px] text-zinc-500">
                          {message.length}/280
                        </span>
                      </div>
                      <textarea
                        id="donate-message"
                        rows={2}
                        maxLength={280}
                        value={message}
                        onChange={e => setMessage(e.target.value)}
                        placeholder="Leave a short note or shoutout..."
                        className="w-full resize-none rounded-xl border border-white/10 bg-zinc-950 px-3.5 py-2.5 text-xs text-zinc-100 placeholder-zinc-500 outline-none transition focus:border-amber-400/60"
                      />
                    </div>
                  </div>

                  {/* Direct Bank Transfer Box */}
                  {method === 'Bank Transfer' && paymentConfig.bankTransfer ? (
                    <div className="space-y-3 rounded-2xl border border-emerald-500/25 bg-emerald-500/[0.06] p-4 text-xs">
                      <div className="flex items-center gap-2 font-semibold text-emerald-300">
                        <Landmark className="h-4 w-4" />
                        <span>Direct Bank Transfer Details</span>
                      </div>

                      <div className="space-y-2 rounded-xl border border-white/[0.08] bg-zinc-950/70 p-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-zinc-400">Bank</span>
                          <span className="font-medium text-zinc-100">
                            {paymentConfig.bankTransfer.bankName}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-zinc-400">Account Name</span>
                          <span className="font-medium text-zinc-100">
                            {paymentConfig.bankTransfer.accountName}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-zinc-400">Account Number</span>
                          <button
                            type="button"
                            onClick={() => copyText('acct', paymentConfig.bankTransfer!.accountNumber)}
                            className="inline-flex items-center gap-1.5 font-mono-code font-bold text-zinc-100 hover:text-amber-300 cursor-pointer"
                          >
                            <span>{paymentConfig.bankTransfer.accountNumber}</span>
                            {copiedField === 'acct' ? (
                              <Check className="h-3.5 w-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="h-3.5 w-3.5 text-zinc-400" />
                            )}
                          </button>
                        </div>
                        <div className="flex items-center justify-between gap-2 border-t border-white/[0.06] pt-2">
                          <span className="text-zinc-400">Transfer Reference</span>
                          <button
                            type="button"
                            onClick={() => copyText('ref', narrationCode)}
                            className="inline-flex items-center gap-1.5 font-mono-code font-bold text-emerald-300 hover:opacity-80 cursor-pointer"
                          >
                            <span>{narrationCode}</span>
                            {copiedField === 'ref' ? (
                              <Check className="h-3.5 w-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      </div>

                      {paymentConfig.bankTransfer.instructions ? (
                        <p className="text-[11px] leading-relaxed text-zinc-400">
                          {paymentConfig.bankTransfer.instructions}
                        </p>
                      ) : null}
                    </div>
                  ) : null}

                  {error ? (
                    <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300">
                      {error}
                    </div>
                  ) : null}

                  {/* Primary CTA */}
                  <button
                    type="submit"
                    disabled={submitting || effectiveAmount < minAmount}
                    className={`flex w-full items-center justify-center gap-2 rounded-2xl px-5 py-3.5 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer ${
                      method === 'Bank Transfer'
                        ? 'bg-emerald-400 text-zinc-950 hover:bg-emerald-300'
                        : 'btn-editorial-primary bg-amber-400 text-zinc-950 hover:bg-amber-300'
                    }`}
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>
                          {method === 'Paystack' ? 'Redirecting to Paystack...' : 'Recording Transfer...'}
                        </span>
                      </>
                    ) : method === 'Paystack' ? (
                      <>
                        <Heart className="h-4 w-4" />
                        <span>
                          Donate{' '}
                          {effectiveAmount > 0
                            ? formatPrice(effectiveAmount, currencySymbol, currencyCode)
                            : ''}{' '}
                          with Paystack
                        </span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="h-4 w-4" />
                        <span>
                          I&apos;ve Sent{' '}
                          {effectiveAmount > 0
                            ? formatPrice(effectiveAmount, currencySymbol, currencyCode)
                            : 'This Transfer'}
                        </span>
                      </>
                    )}
                  </button>

                  <div className="flex items-center justify-center gap-2 text-[11px] text-zinc-500">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                    <span>
                      {method === 'Paystack'
                        ? 'Secured by Paystack · Supports Card, Apple Pay, Bank & USSD'
                        : 'Reference is verified directly against your bank transfer'}
                    </span>
                  </div>
                </form>
              )}
            </motion.section>

            {/* Right Column: Live Monthly Goal + Impact + Founding Supporters */}
            <motion.aside
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, delay: 0.12, ease: [0.16, 1, 0.3, 1] }}
              className="space-y-6 lg:col-span-5"
            >
              {/* Live Monthly Infrastructure Goal (100% real verified data) */}
              <div className="rounded-3xl border border-white/[0.08] bg-zinc-900/70 p-6 space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Target className="h-4 w-4 text-amber-300" />
                    <h2 className="font-display text-sm font-bold text-zinc-100">
                      {currentMonthName} Server &amp; Build Goal
                    </h2>
                  </div>
                  <span className="font-mono-code rounded-full border border-amber-400/30 bg-amber-400/10 px-2.5 py-0.5 text-[10px] font-semibold text-amber-300">
                    {goalPercent}%
                  </span>
                </div>

                <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-950/80 ring-1 ring-white/[0.06]">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-amber-400 to-emerald-400 transition-all duration-500"
                    style={{ width: `${Math.max(goalPercent, monthlyRaised > 0 ? 4 : 0)}%` }}
                  />
                </div>

                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="font-mono-code font-bold text-zinc-100">
                    {monthlyRaised > 0
                      ? formatPrice(monthlyRaised, currencySymbol, currencyCode)
                      : `${currencySymbol}0`}{' '}
                    <span className="font-sans font-normal text-zinc-400">raised this month</span>
                  </span>
                  <span className="font-mono-code text-[11px] text-zinc-400">
                    of {formatPrice(monthlyGoal, currencySymbol, currencyCode)}
                  </span>
                </div>

                <p className="text-[11px] leading-relaxed text-zinc-400">
                  Tracks verified contributions toward hosting uptime, domains, and open tools.
                </p>
              </div>

              {/* What Your Support Fuels */}
              <div className="rounded-3xl border border-white/[0.08] bg-zinc-900/70 p-6 space-y-4">
                <h2 className="font-display text-sm font-bold text-zinc-100">
                  Where your support goes
                </h2>
                <div className="space-y-3.5 text-xs">
                  <div className="flex items-start gap-3">
                    <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-amber-300">
                      <Server className="h-4 w-4" />
                    </div>
                    <div>
                      <p className="font-semibold text-zinc-100">Hosting &amp; Server Uptime</p>
                      <p className="mt-0.5 text-zinc-400">
                        Keeps live demos, tunnels, databases, and self-hosted tools running smoothly.
                      </p>
                    </div>
                  </div>

                  <div className="flex items-start gap-3">
                    <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-amber-300">
                      <Wrench className="h-4 w-4" />
                    </div>
                    <div>
                      <p className="font-semibold text-zinc-100">Free Utilities &amp; Open Builds</p>
                      <p className="mt-0.5 text-zinc-400">
                        Helps fund time spent building developer tools, starters, and community apps.
                      </p>
                    </div>
                  </div>

                  <div className="flex items-start gap-3">
                    <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-amber-300">
                      <Coffee className="h-4 w-4" />
                    </div>
                    <div>
                      <p className="font-semibold text-zinc-100">Coffee &amp; Late-Night Shipping</p>
                      <p className="mt-0.5 text-zinc-400">
                        A quick tip is the best signal to keep shipping practical software.
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* Founding & Recent Verified Supporters */}
              <div className="rounded-3xl border border-white/[0.08] bg-zinc-900/70 p-6 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Award className="h-4 w-4 text-amber-300" />
                    <h2 className="font-display text-sm font-bold text-zinc-100">
                      Supporters Wall
                    </h2>
                  </div>
                  <span className="font-mono-code rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 text-[10px] font-semibold text-zinc-300">
                    {totalSupporters > 0
                      ? `${totalSupporters} verified`
                      : 'Founding spots open'}
                  </span>
                </div>

                <div className="space-y-2.5">
                  {recentDonations.map((item, idx) => (
                    <div
                      key={item.id}
                      className="rounded-2xl border border-white/[0.07] bg-zinc-950/60 p-3.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="font-semibold text-zinc-100 truncate">
                            {item.displayName}
                          </span>
                          {totalSupporters - idx <= 10 ? (
                            <span className="shrink-0 rounded-full border border-amber-400/30 bg-amber-400/10 px-1.5 py-0.5 text-[9px] font-semibold text-amber-300">
                              Founding
                            </span>
                          ) : null}
                        </div>
                        <span className="font-mono-code shrink-0 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                          {formatPrice(item.amount, item.currencySymbol, item.currencyCode)}
                        </span>
                      </div>
                      {item.message ? (
                        <p className="mt-1.5 leading-relaxed text-zinc-300">
                          &ldquo;{item.message}&rdquo;
                        </p>
                      ) : null}
                      <p className="mt-1.5 text-[10px] text-zinc-500">
                        {formatRelativeDate(item.paidAt || item.createdAt)}
                      </p>
                    </div>
                  ))}

                  {openFoundingSpots > 0 ? (
                    <div className="space-y-2">
                      {Array.from({ length: openFoundingSpots }).map((_, i) => {
                        const spotNum = recentDonations.length + i + 1;
                        return (
                          <div
                            key={`open-spot-${spotNum}`}
                            className="flex items-center justify-between gap-2 rounded-2xl border border-dashed border-white/10 bg-zinc-950/35 px-3.5 py-2.5 text-xs"
                          >
                            <div className="flex items-center gap-2 text-zinc-400">
                              <span className="font-mono-code inline-flex h-5 w-5 items-center justify-center rounded-full border border-amber-400/30 bg-amber-400/10 text-[10px] font-bold text-amber-300">
                                #{spotNum}
                              </span>
                              <span>Founding Supporter spot available</span>
                            </div>
                            <span className="text-[10px] font-medium text-amber-300">Claim yours</span>
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              </div>
            </motion.aside>
          </div>
        </div>
      </main>
    </div>
  );
}
