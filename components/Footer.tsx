'use client';

import React from 'react';
import Link from 'next/link';
import { useStore } from '@/context/StoreContext';

export default function Footer() {
  const { profile, goToPage, containerClass } = useStore();

  return (
    <footer className="overflow-x-clip border-t border-white/[0.06] px-4 py-8 sm:px-6">
      <div
        className={`flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center ${containerClass}`}
      >
        <p className="text-xs text-zinc-500">
          &copy; {new Date().getFullYear()} {profile.name}
        </p>

        <div className="flex flex-wrap items-center gap-6 text-xs text-zinc-400">
          <button type="button" onClick={() => goToPage(1)} className="transition hover:text-zinc-100 cursor-pointer">
            Projects
          </button>
          <button type="button" onClick={() => goToPage(2)} className="transition hover:text-zinc-100 cursor-pointer">
            Shop
          </button>
          <button type="button" onClick={() => goToPage(3)} className="transition hover:text-zinc-100 cursor-pointer">
            Host
          </button>
          <button type="button" onClick={() => goToPage(4)} className="transition hover:text-zinc-100 cursor-pointer">
            About
          </button>
          <button type="button" onClick={() => goToPage(5)} className="transition hover:text-zinc-100 cursor-pointer">
            Contact
          </button>
          <Link href="/donate" className="transition hover:text-zinc-100">
            Donate
          </Link>
          <Link href="/admin" className="text-amber-300 transition hover:opacity-80">
            Admin
          </Link>
        </div>
      </div>
    </footer>
  );
}
