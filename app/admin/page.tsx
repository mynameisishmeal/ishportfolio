import React from 'react';
import AdminClient from '@/components/admin/AdminClient';
import { isAdminAuthenticated } from '@/lib/auth';
import { getGoogleAuthConfig } from '@/lib/store';
import { DEFAULT_GOOGLE_AUTH_CONFIG } from '@/lib/data';

export const dynamic = 'force-dynamic';

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const sp = await searchParams;
  const rawTab = Array.isArray(sp?.tab) ? sp.tab[0] : sp?.tab;
  const rawSubTab = Array.isArray(sp?.subtab) ? sp.subtab[0] : sp?.subtab;

  let authenticated = false;
  let googleAdminEnabled = false;
  try {
    const [authOk, googleCfg] = await Promise.all([
      isAdminAuthenticated().catch(() => false),
      getGoogleAuthConfig().catch(() => DEFAULT_GOOGLE_AUTH_CONFIG),
    ]);
    authenticated = authOk;
    googleAdminEnabled = Boolean(
      googleCfg.enabled &&
        googleCfg.clientId &&
        googleCfg.clientSecret &&
        googleCfg.adminEmails.length > 0
    );
  } catch {
    authenticated = false;
    googleAdminEnabled = false;
  }

  return (
    <AdminClient
      initialAuthenticated={authenticated}
      googleAdminEnabled={googleAdminEnabled}
      initialTab={rawTab}
      initialSubTab={rawSubTab}
    />
  );
}
