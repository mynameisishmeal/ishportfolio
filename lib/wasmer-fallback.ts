import type { HostStackType } from '@/lib/types';

export interface WasmerFallbackDeployResult {
  ok: boolean;
  url?: string;
  appName?: string;
  queued?: boolean;
  error?: string;
}

/**
 * Fallback Onshore (Wasmer) deployment runner used when the Ubuntu Host Agent is offline.
 *
 * Uses an external stateless Wasmer CLI worker (WASMER_FALLBACK_WORKER_URL + WASMER_FALLBACK_WORKER_TOKEN)
 * that can extract the user's ZIP and run `wasmer deploy --non-interactive --build-remote`.
 * If no external worker is configured, returns `queued: true` rather than deploying an empty template.
 */
export async function deployToWasmerFallbackWorker(input: {
  slug: string;
  stackType: HostStackType;
  zipBase64: string;
  hostname?: string;
}): Promise<WasmerFallbackDeployResult> {
  const workerUrl = (process.env.WASMER_FALLBACK_WORKER_URL || '').trim().replace(/\/+$/, '');
  const workerToken = (process.env.WASMER_FALLBACK_WORKER_TOKEN || '').trim();

  if (!workerUrl || !workerToken) {
    return {
      ok: false,
      queued: true,
      error:
        'Primary deploy host is temporarily offline and no external Wasmer fallback worker is configured. Your ZIP is safely saved and queued for deployment.',
    };
  }

  try {
    const res = await fetch(`${workerUrl}/deploy`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${workerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        slug: input.slug,
        stackType: input.stackType,
        zipBase64: input.zipBase64,
        hostname: input.hostname || '',
      }),
      signal: AbortSignal.timeout(120_000),
    });

    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      success?: boolean;
      url?: string;
      appName?: string;
      error?: string;
    } | null;

    if (!res.ok || !data || (data.ok === false && data.success === false) || !data.url) {
      return {
        ok: false,
        error: data?.error || `Wasmer fallback worker returned HTTP ${res.status}.`,
      };
    }

    return {
      ok: true,
      url: data.url,
      appName: data.appName || input.slug,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Wasmer fallback worker request failed.',
    };
  }
}
