import React, { Suspense } from 'react';
import type { Metadata, Viewport } from 'next';
import './globals.css';
import { StoreProvider } from '@/context/StoreContext';
import CartDrawer from '@/components/CartDrawer';
import OrderReceiptModal from '@/components/OrderReceiptModal';
import PaystackReturnHandler from '@/components/PaystackReturnHandler';
import AccountAuthModal from '@/components/AccountAuthModal';
import GlobalLoadingOverlay from '@/components/GlobalLoadingOverlay';
import {
  getBankTransferConfig,
  getGoogleAuthConfig,
  getPaystackConfig,
  getProducts,
  getProfile,
  getProjects,
} from '@/lib/store';
import {
  DEFAULT_BANK_TRANSFER_CONFIG,
  DEFAULT_GOOGLE_AUTH_CONFIG,
  INITIAL_PRODUCTS,
  INITIAL_PROFILE,
  INITIAL_PROJECTS,
} from '@/lib/data';
import type { ShopPaymentConfig } from '@/context/StoreContext';
import { getFontScalePx } from '@/lib/format';

export const dynamic = 'force-dynamic';

export const viewport: Viewport = {
  themeColor: '#e9eaee',
};

const SITE_ICONS: Metadata['icons'] = {
  icon: [
    { url: '/icon.svg', type: 'image/svg+xml' },
    { url: '/favicon-96x96.png', sizes: '96x96', type: 'image/png' },
    { url: '/favicon.ico', sizes: 'any' },
  ],
  apple: [{ url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
};

export async function generateMetadata(): Promise<Metadata> {
  try {
    const profile = await getProfile();
    return {
      title: `${profile.brandTitle || profile.name} — Portfolio & Shop`,
      description: profile.bio,
      manifest: '/site.webmanifest',
      icons: SITE_ICONS,
    };
  } catch {
    return {
      title: `${INITIAL_PROFILE.brandTitle} — Portfolio & Shop`,
      description: INITIAL_PROFILE.bio,
      manifest: '/site.webmanifest',
      icons: SITE_ICONS,
    };
  }
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  let profile = INITIAL_PROFILE;
  let projects = INITIAL_PROJECTS;
  let products = INITIAL_PRODUCTS;
  let initialPaymentConfig: ShopPaymentConfig = {
    paystackEnabled: false,
    bankTransferEnabled: false,
    bankTransfer: null,
  };
  let initialGoogleAuthEnabled = false;

  try {
    const [loadedProfile, loadedProjects, loadedProducts, paystackCfg, bankCfg, googleCfg] =
      await Promise.all([
        getProfile(),
        getProjects(),
        getProducts(),
        getPaystackConfig().catch(() => ({ enabled: false, secretKey: '', publicKey: '' })),
        getBankTransferConfig().catch(() => DEFAULT_BANK_TRANSFER_CONFIG),
        getGoogleAuthConfig().catch(() => DEFAULT_GOOGLE_AUTH_CONFIG),
      ]);
    profile = loadedProfile;
    projects = loadedProjects;
    products = loadedProducts;
    initialGoogleAuthEnabled = Boolean(
      googleCfg.enabled && googleCfg.clientId && googleCfg.clientSecret
    );
    const bankTransferEnabled = Boolean(
      bankCfg.enabled && bankCfg.bankName && bankCfg.accountName && bankCfg.accountNumber
    );
    initialPaymentConfig = {
      paystackEnabled: Boolean(paystackCfg.enabled && paystackCfg.secretKey),
      bankTransferEnabled,
      bankTransfer: bankTransferEnabled
        ? {
            bankName: bankCfg.bankName,
            accountName: bankCfg.accountName,
            accountNumber: bankCfg.accountNumber,
            instructions: bankCfg.instructions || '',
          }
        : null,
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.warn('MongoDB unavailable during SSR, using fallback defaults:', reason);
  }

  const rootFontPx = getFontScalePx('medium');
  const preHydrationScript = `(function(){try{var t=localStorage.getItem('ish_theme_mode_v2');if(t==='light'||t==='dark'){document.documentElement.dataset.theme=t;}else{document.documentElement.dataset.theme='light';}var f=localStorage.getItem('ish_font_scale_v1');if(f==='small'){document.documentElement.style.fontSize='12px';}else if(f==='large'){document.documentElement.style.fontSize='16px';}else{document.documentElement.style.fontSize='14px';}}catch(e){}})();`;

  return (
    <html
      lang="en"
      data-theme="light"
      suppressHydrationWarning
      style={{ fontSize: `${rootFontPx}px` }}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: preHydrationScript }} />
      </head>
      <body>
        <StoreProvider
          initialProfile={profile}
          initialProjects={projects}
          initialProducts={products}
          initialPaymentConfig={initialPaymentConfig}
          initialGoogleAuthEnabled={initialGoogleAuthEnabled}
        >
          {children}
          <CartDrawer />
          <OrderReceiptModal />
          <AccountAuthModal />
          <PaystackReturnHandler />
          <Suspense fallback={null}>
            <GlobalLoadingOverlay />
          </Suspense>
        </StoreProvider>
      </body>
    </html>
  );
}
