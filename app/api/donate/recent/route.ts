import { NextResponse } from 'next/server';
import { listRecentPublicDonations } from '@/lib/store';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const data = await listRecentPublicDonations(10);
    return NextResponse.json({
      success: true,
      donations: data.donations,
      totalSupporters: data.totalSupporters,
      monthlyRaised: data.monthlyRaised,
    });
  } catch {
    return NextResponse.json({
      success: true,
      donations: [],
      totalSupporters: 0,
      monthlyRaised: 0,
    });
  }
}
