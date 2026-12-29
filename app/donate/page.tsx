import React, { Suspense } from 'react';
import type { Metadata } from 'next';
import { getProfile, listRecentPublicDonations } from '@/lib/store';
import { INITIAL_PROFILE } from '@/lib/data';
import DonateClient from '@/components/DonateClient';
import type { PublicDonation } from '@/lib/types';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  try {
    const profile = await getProfile();
    const brand = profile.brandTitle || profile.name;
    return {
      title: `Donate — Support ${brand}`,
      description: `Support ${brand}'s open-source projects, self-hosted tools, and ongoing builds with a one-time donation.`,
    };
  } catch {
    return {
      title: `Donate — Support ${INITIAL_PROFILE.brandTitle}`,
      description: `Support ${INITIAL_PROFILE.brandTitle}'s projects and tools with a one-time donation.`,
    };
  }
}

export default async function DonatePage() {
  let initialDonations: PublicDonation[] = [];
  let initialTotalSupporters = 0;
  let initialMonthlyRaised = 0;

  try {
    const recent = await listRecentPublicDonations(10);
    initialDonations = recent.donations;
    initialTotalSupporters = recent.totalSupporters;
    initialMonthlyRaised = recent.monthlyRaised;
  } catch {
    // Graceful fallback if MongoDB is temporarily unavailable
  }

  return (
    <Suspense fallback={<div className="min-h-screen bg-zinc-950" />}>
      <DonateClient
        initialDonations={initialDonations}
        initialTotalSupporters={initialTotalSupporters}
        initialMonthlyRaised={initialMonthlyRaised}
      />
    </Suspense>
  );
}
