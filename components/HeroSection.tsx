'use client';

import React from 'react';
import { useStore } from '@/context/StoreContext';
import { toSafeHttpUrl } from '@/lib/format';
import MotionReveal from './MotionReveal';
import { Github } from 'lucide-react';
import {
  SFArrowRight as ArrowRight,
  SFBag as ShoppingBag,
  SFMail as Mail,
  SFPin as MapPin,
  SFServer as Server,
} from './AppleIcons';

export default function HeroSection() {
  const { profile, projects, products, goToPage, containerClass, containerMode } = useStore();

  const inProgressCount = projects.filter(p => p.status === 'in_progress').length;
  const totalProjects = projects.length;
  const totalProducts = products.length;

  return (
    <section className="relative overflow-x-clip px-4 pt-10 pb-12 sm:px-6 sm:pt-20 sm:pb-16">
      <div className={containerClass}>
        <div className={containerMode === 'fluid' ? 'max-w-5xl' : 'max-w-4xl'}>
          {/* Subtle Status & Location Eyebrow */}
          <MotionReveal mode="mount" delay={0.08}>
            <div className="mb-8 flex flex-wrap items-center gap-4 text-xs">
              {profile.availability ? (
                <span className="inline-flex items-center gap-2 rounded-full bg-emerald-500/10 px-3.5 py-1.5 font-medium text-emerald-400">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  {profile.availability}
                </span>
              ) : null}

              {profile.location ? (
                <span className="inline-flex items-center gap-1.5 text-zinc-400">
                  <MapPin className="h-3.5 w-3.5 text-zinc-500" />
                  {profile.location}
                </span>
              ) : null}
            </div>
          </MotionReveal>

          <MotionReveal mode="mount" delay={0.14}>
            <p className="mb-4 text-xs font-semibold uppercase tracking-[0.14em] text-amber-300">
              {profile.name} &middot; {profile.role}
            </p>
          </MotionReveal>

          <MotionReveal mode="mount" delay={0.2}>
            <h1 className="font-display text-4xl font-bold tracking-[-0.035em] text-zinc-50 sm:text-6xl lg:text-[4.25rem] lg:leading-[1.04]">
              {profile.headline}
            </h1>
          </MotionReveal>

          <MotionReveal mode="mount" delay={0.28}>
            <p className="mt-6 max-w-2xl text-base leading-relaxed text-zinc-400 sm:text-xl sm:leading-relaxed">
              {profile.bio}
            </p>
          </MotionReveal>

          {/* Editorial Pill Actions */}
          <MotionReveal mode="mount" delay={0.34}>
            <div className="mt-10 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => goToPage(1)}
                className="btn-editorial-primary inline-flex items-center gap-2 rounded-full px-6 py-3 text-sm font-semibold transition cursor-pointer"
              >
                <span>View Projects</span>
                <ArrowRight className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={() => goToPage(2)}
                className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-zinc-900/60 px-6 py-3 text-sm font-semibold text-zinc-100 transition hover:bg-white/[0.08] cursor-pointer"
              >
                <ShoppingBag className="h-4 w-4" />
                <span>Shop</span>
              </button>

              <button
                type="button"
                onClick={() => goToPage(3)}
                className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-zinc-900/60 px-6 py-3 text-sm font-semibold text-zinc-100 transition hover:bg-white/[0.08] cursor-pointer"
              >
                <Server className="h-4 w-4" />
                <span>Deploy ZIP</span>
              </button>

              <div className="flex items-center gap-2 pl-1">
                {toSafeHttpUrl(profile.githubUrl) ? (
                  <a
                    href={toSafeHttpUrl(profile.githubUrl)!}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-full px-3.5 py-2.5 text-sm font-medium text-zinc-400 transition hover:text-zinc-100"
                  >
                    <Github className="h-4 w-4" />
                    <span>GitHub</span>
                  </a>
                ) : null}

                {profile.email ? (
                  <a
                    href={`mailto:${profile.email}`}
                    className="inline-flex items-center gap-1.5 rounded-full px-3.5 py-2.5 text-sm font-medium text-zinc-400 transition hover:text-zinc-100"
                  >
                    <Mail className="h-4 w-4" />
                    <span>Email</span>
                  </a>
                ) : null}
              </div>
            </div>
          </MotionReveal>
        </div>

        {/* Clean Borderless Editorial Metrics Strip */}
        <MotionReveal mode="mount" delay={0.42}>
          <div className="mt-16 grid grid-cols-1 gap-8 border-t border-white/[0.08] pt-10 sm:mt-20 sm:grid-cols-3">
            <button
              type="button"
              onClick={() => goToPage(1)}
              className="group text-left transition cursor-pointer"
            >
              <div className="text-xs font-medium uppercase tracking-wider text-zinc-500">
                Active Builds
              </div>
              <div className="mt-2 flex items-baseline gap-2.5">
                <span className="font-display text-4xl font-bold tracking-tight text-zinc-100 transition group-hover:text-amber-300">
                  {inProgressCount}
                </span>
                <span className="text-xs text-zinc-400">in progress</span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => goToPage(1)}
              className="group text-left transition cursor-pointer"
            >
              <div className="text-xs font-medium uppercase tracking-wider text-zinc-500">
                Portfolio Archive
              </div>
              <div className="mt-2 flex items-baseline gap-2.5">
                <span className="font-display text-4xl font-bold tracking-tight text-zinc-100 transition group-hover:text-amber-300">
                  {totalProjects}
                </span>
                <span className="text-xs text-zinc-400">projects shipped</span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => goToPage(2)}
              className="group text-left transition cursor-pointer"
            >
              <div className="text-xs font-medium uppercase tracking-wider text-zinc-500">
                Store &amp; Services
              </div>
              <div className="mt-2 flex items-baseline gap-2.5">
                <span className="font-display text-4xl font-bold tracking-tight text-zinc-100 transition group-hover:text-amber-300">
                  {totalProducts}
                </span>
                <span className="text-xs text-zinc-400">items available</span>
              </div>
            </button>
          </div>
        </MotionReveal>
      </div>
    </section>
  );
}
