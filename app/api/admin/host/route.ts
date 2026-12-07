import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '@/lib/auth';
import {
  getAllHostingRequests,
  getHostingConfig,
  updateHostingConfig,
} from '@/lib/store';
import { safeErrorMessage, verifySameOrigin } from '@/lib/security';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    if (!(await isAdminAuthenticated())) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }
    const [requests, config] = await Promise.all([
      getAllHostingRequests(),
      getHostingConfig(),
    ]);
    return NextResponse.json({ success: true, requests, config });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to load hosting requests') },
      { status: 500 }
    );
  }
}

export async function PUT(request: Request) {
  try {
    const csrfError = verifySameOrigin(request);
    if (csrfError) {
      return NextResponse.json({ success: false, error: csrfError }, { status: 403 });
    }

    if (!(await isAdminAuthenticated())) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const price = Number(body?.price);
    const onshorePriceRaw = body?.onshorePrice;
    const onshorePrice = onshorePriceRaw === undefined ? undefined : Number(onshorePriceRaw);
    const offshorePriceRaw = body?.offshorePrice;
    const offshorePrice = offshorePriceRaw === undefined ? undefined : Number(offshorePriceRaw);
    const redirectFeeRaw = body?.redirectFee;
    const redirectFee =
      redirectFeeRaw === undefined ? undefined : Number(redirectFeeRaw);
    const vpnAddonFeeRaw = body?.vpnAddonFee;
    const vpnAddonFee =
      vpnAddonFeeRaw === undefined ? undefined : Number(vpnAddonFeeRaw);
    const exclusiveDomainFeeRaw = body?.exclusiveDomainFee;
    const exclusiveDomainFee =
      exclusiveDomainFeeRaw === undefined ? undefined : Number(exclusiveDomainFeeRaw);
    const customDomainFeeRaw = body?.customDomainFee;
    const customDomainFee =
      customDomainFeeRaw === undefined ? undefined : Number(customDomainFeeRaw);
    const platformSubdomainBase =
      typeof body?.platformSubdomainBase === 'string' && body.platformSubdomainBase.trim()
        ? body.platformSubdomainBase.trim().toLowerCase().slice(0, 120)
        : undefined;
    const availableVpnCountries = Array.isArray(body?.availableVpnCountries)
      ? body.availableVpnCountries
          .map(c => String(c).trim().slice(0, 40))
          .filter(Boolean)
          .slice(0, 20)
      : typeof body?.availableVpnCountriesText === 'string'
        ? body.availableVpnCountriesText
            .split(/[\n,;]+/)
            .map(c => c.trim().slice(0, 40))
            .filter(Boolean)
            .slice(0, 20)
        : undefined;
    const currencyCode =
      typeof body?.currencyCode === 'string' && body.currencyCode.trim()
        ? body.currencyCode.trim().toUpperCase()
        : undefined;
    const currencySymbol =
      typeof body?.currencySymbol === 'string' && body.currencySymbol.trim()
        ? body.currencySymbol.trim()
        : undefined;
    const badge =
      typeof body?.badge === 'string' ? body.badge.trim().slice(0, 80) : undefined;
    const title =
      typeof body?.title === 'string' ? body.title.trim().slice(0, 140) : undefined;
    const subtitle =
      typeof body?.subtitle === 'string' ? body.subtitle.trim().slice(0, 500) : undefined;
    const supportedStacksNotice =
      typeof body?.supportedStacksNotice === 'string'
        ? body.supportedStacksNotice.trim().slice(0, 300)
        : undefined;

    if (!Number.isFinite(price) || price < 100) {
      return NextResponse.json(
        { success: false, error: 'Hosting price must be at least 100.' },
        { status: 400 }
      );
    }

    if (onshorePrice !== undefined && (!Number.isFinite(onshorePrice) || onshorePrice < 100)) {
      return NextResponse.json(
        { success: false, error: 'Onshore price must be at least 100.' },
        { status: 400 }
      );
    }

    if (offshorePrice !== undefined && (!Number.isFinite(offshorePrice) || offshorePrice < 100)) {
      return NextResponse.json(
        { success: false, error: 'Offshore price must be at least 100.' },
        { status: 400 }
      );
    }

    if (redirectFee !== undefined && (!Number.isFinite(redirectFee) || redirectFee < 0)) {
      return NextResponse.json(
        { success: false, error: 'Redirect add-on fee must be 0 or higher.' },
        { status: 400 }
      );
    }

    if (vpnAddonFee !== undefined && (!Number.isFinite(vpnAddonFee) || vpnAddonFee < 0)) {
      return NextResponse.json(
        { success: false, error: 'Location add-on fee must be 0 or higher.' },
        { status: 400 }
      );
    }

    if (exclusiveDomainFee !== undefined && (!Number.isFinite(exclusiveDomainFee) || exclusiveDomainFee < 0)) {
      return NextResponse.json(
        { success: false, error: 'Exclusive domain fee must be 0 or higher.' },
        { status: 400 }
      );
    }

    if (customDomainFee !== undefined && (!Number.isFinite(customDomainFee) || customDomainFee < 0)) {
      return NextResponse.json(
        { success: false, error: 'Custom domain fee must be 0 or higher.' },
        { status: 400 }
      );
    }

    const updated = await updateHostingConfig({
      price: Math.round(offshorePrice ?? price),
      ...(onshorePrice !== undefined && { onshorePrice: Math.round(onshorePrice) }),
      ...(offshorePrice !== undefined && { offshorePrice: Math.round(offshorePrice) }),
      ...(redirectFee !== undefined && { redirectFee: Math.round(redirectFee) }),
      ...(vpnAddonFee !== undefined && { vpnAddonFee: Math.round(vpnAddonFee) }),
      ...(exclusiveDomainFee !== undefined && { exclusiveDomainFee: Math.round(exclusiveDomainFee) }),
      ...(customDomainFee !== undefined && { customDomainFee: Math.round(customDomainFee) }),
      ...(platformSubdomainBase !== undefined && { platformSubdomainBase }),
      ...(availableVpnCountries !== undefined && { availableVpnCountries }),
      ...(currencyCode && { currencyCode }),
      ...(currencySymbol && { currencySymbol }),
      ...(badge !== undefined && { badge }),
      ...(title !== undefined && { title }),
      ...(subtitle !== undefined && { subtitle }),
      ...(supportedStacksNotice !== undefined && { supportedStacksNotice }),
    });

    return NextResponse.json({ success: true, config: updated });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to update hosting fee') },
      { status: 500 }
    );
  }
}
