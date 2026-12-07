import { NextResponse } from 'next/server';
import { getAuthenticatedHostUser } from '@/lib/host-auth';
import {
  listHostPoolDomains,
  listHostUserNotifications,
  markHostUserNotificationsRead,
} from '@/lib/store';
import { checkAllPoolDomains } from '@/lib/domain-health';
import { safeErrorMessage, verifySameOrigin } from '@/lib/security';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    // Periodically refresh pool domain health (10-min TTL) so dead/expired domains are hidden automatically
    await checkAllPoolDomains({ force: false, actor: 'auto-check' }).catch(() => {});

    const [domains, user] = await Promise.all([
      listHostPoolDomains(true).catch(() => []),
      getAuthenticatedHostUser(request).catch(() => null),
    ]);
    const notifications = user
      ? await listHostUserNotifications(user.id).catch(() => [])
      : [];

    return NextResponse.json({
      success: true,
      domains,
      notifications,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to load domain pool') },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const csrfError = verifySameOrigin(request);
    if (csrfError) {
      return NextResponse.json({ success: false, error: csrfError }, { status: 403 });
    }
    const user = await getAuthenticatedHostUser(request);
    if (!user) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }
    await markHostUserNotificationsRead(user.id);
    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to mark notifications read') },
      { status: 500 }
    );
  }
}
