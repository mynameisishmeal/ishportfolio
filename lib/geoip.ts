export interface GeoIpInfo {
  ip: string;
  city: string;
  region: string;
  country: string;
  countryCode: string;
  isp: string;
  locationLabel: string;
}

const IP_RE = /^(?:\d{1,3}\.){3}\d{1,3}$|^[0-9a-f:]{3,45}$/i;
const geoCache = new Map<string, { info: GeoIpInfo; expiresAt: number }>();
const GEO_TTL_MS = 30 * 60 * 1000;

function buildLocationLabel(city: string, region: string, country: string, code: string): string {
  const parts = [city, country].filter(Boolean);
  if (parts.length === 0 && region) parts.push(region);
  const base = parts.join(', ');
  if (!base) return '';
  return code ? `${base} (${code})` : base;
}

/**
 * Resolves Country + City (+ ISP) for a public IP address with 30-min in-memory cache.
 * Strictly validates IP syntax to prevent SSRF or URL injection.
 */
export async function lookupGeoIp(rawIp?: string | null): Promise<GeoIpInfo | null> {
  const ip = String(rawIp || '').trim();
  if (!ip || !IP_RE.test(ip)) return null;

  const cached = geoCache.get(ip);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.info;
  }

  // Provider 1: ipwho.is (fast, free, no API key)
  try {
    const res = await fetch(`https://ipwho.is/${encodeURIComponent(ip)}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(3500),
    });
    const d = (await res.json().catch(() => null)) as {
      success?: boolean;
      city?: string;
      region?: string;
      country?: string;
      country_code?: string;
      connection?: { isp?: string; org?: string };
    } | null;

    if (res.ok && d?.success) {
      const city = String(d.city || '').trim();
      const region = String(d.region || '').trim();
      const country = String(d.country || '').trim();
      const countryCode = String(d.country_code || '').trim().toUpperCase();
      const isp = String(d.connection?.isp || d.connection?.org || '').trim();
      const info: GeoIpInfo = {
        ip,
        city,
        region,
        country,
        countryCode,
        isp,
        locationLabel: buildLocationLabel(city, region, country, countryCode),
      };
      geoCache.set(ip, { info, expiresAt: Date.now() + GEO_TTL_MS });
      return info;
    }
  } catch {
    // Fall through to backup provider
  }

  // Provider 2: ipapi.co fallback
  try {
    const res = await fetch(`https://ipapi.co/${encodeURIComponent(ip)}/json/`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(3500),
    });
    const d = (await res.json().catch(() => null)) as {
      error?: boolean;
      city?: string;
      region?: string;
      country_name?: string;
      country_code?: string;
      org?: string;
    } | null;

    if (res.ok && d && !d.error && (d.city || d.country_name)) {
      const city = String(d.city || '').trim();
      const region = String(d.region || '').trim();
      const country = String(d.country_name || '').trim();
      const countryCode = String(d.country_code || '').trim().toUpperCase();
      const isp = String(d.org || '').trim();
      const info: GeoIpInfo = {
        ip,
        city,
        region,
        country,
        countryCode,
        isp,
        locationLabel: buildLocationLabel(city, region, country, countryCode),
      };
      geoCache.set(ip, { info, expiresAt: Date.now() + GEO_TTL_MS });
      return info;
    }
  } catch {
    // Return null if both providers fail
  }

  return null;
}
