'use client';

import React from 'react';
import { useStore } from '@/context/StoreContext';
import MotionReveal from './MotionReveal';
import { SFPin as MapPin } from './AppleIcons';

export default function AboutSection() {
  const { profile, containerClass } = useStore();

  return (
    <section id="about" className="overflow-x-clip px-4 py-8 sm:px-6 sm:py-14">
      <div className={`grid grid-cols-1 gap-12 lg:grid-cols-12 ${containerClass}`}>
        {/* Editorial Bio */}
        <div className="lg:col-span-7">
          <MotionReveal mode="mount">
            <p className="mb-2 text-xs font-semibold uppercase tracking-[0.14em] text-amber-300">
              About
            </p>
            <h2 className="font-display text-3xl font-bold tracking-[-0.03em] text-zinc-100 sm:text-5xl">
              {profile.name}
            </h2>
          </MotionReveal>

          <MotionReveal mode="mount" delay={0.08}>
            <p className="mt-6 text-base leading-relaxed text-zinc-300 sm:text-lg sm:leading-relaxed">
              {profile.aboutText}
            </p>
          </MotionReveal>

          <MotionReveal mode="mount" delay={0.14}>
            <div className="mt-8 flex flex-wrap gap-3 text-xs text-zinc-400">
              {profile.location ? (
                <div className="inline-flex items-center gap-2 rounded-full bg-zinc-900/60 px-4 py-2 font-medium">
                  <MapPin className="h-3.5 w-3.5 text-amber-300" />
                  <span>{profile.location}</span>
                </div>
              ) : null}
              {profile.availability ? (
                <div className="inline-flex items-center gap-2 rounded-full bg-emerald-500/10 px-4 py-2 font-medium text-emerald-400">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  <span>{profile.availability}</span>
                </div>
              ) : null}
            </div>
          </MotionReveal>
        </div>

        {/* Sleek Borderless Skills Card */}
        <div className="lg:col-span-5">
          <MotionReveal mode="mount" delay={0.1}>
            <div className="rounded-3xl bg-zinc-900/60 p-7 sm:p-8">
              <h3 className="font-display text-lg font-bold tracking-tight text-zinc-100">
                Tools &amp; Technologies
              </h3>
              {profile.skills.length === 0 ? (
                <p className="mt-3 text-xs text-zinc-500">No skills added yet.</p>
              ) : (
                <div className="mt-5 flex flex-wrap gap-2">
                  {profile.skills.map(skill => (
                    <span
                      key={skill}
                      className="rounded-full bg-zinc-950/70 px-3.5 py-1.5 text-xs font-medium text-zinc-200"
                    >
                      {skill}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </MotionReveal>
        </div>
      </div>
    </section>
  );
}
