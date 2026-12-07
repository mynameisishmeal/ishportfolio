import { inspectZipBuffer, ZipInspectionResult } from '@/lib/zip-inspector';

const MAX_UNCOMPRESSED_BYTES = 150 * 1024 * 1024; // 150 MB Zip-Bomb guard
const MAX_ENTRY_COUNT = 5000;
const MAX_COMPRESSION_RATIO = 100; // Block extreme compression ratio bombs (>10 MB uncompressed)

export interface ZipSecurityCheckResult {
  ok: boolean;
  error?: string;
  inspection: ZipInspectionResult;
}

/**
 * Server-side ZIP security validation against Zip Slip, symlinks, Zip Bombs, and malformed archives.
 */
export function validateZipSecurity(buffer: Buffer): ZipSecurityCheckResult {
  const inspection = inspectZipBuffer(new Uint8Array(buffer));
  if (!inspection.valid) {
    return { ok: false, error: inspection.error || 'Invalid ZIP archive.', inspection };
  }
  if (inspection.entryCount <= 0) {
    return { ok: false, error: 'ZIP archive is empty.', inspection };
  }
  if (inspection.entryCount > MAX_ENTRY_COUNT) {
    return {
      ok: false,
      error: `ZIP contains too many entries (${inspection.entryCount} > ${MAX_ENTRY_COUNT}).`,
      inspection,
    };
  }
  if (inspection.unsafePaths.length > 0) {
    return {
      ok: false,
      error: `ZIP rejected: unsafe file path detected (${inspection.unsafePaths[0]}).`,
      inspection,
    };
  }
  if (inspection.symlinkEntries.length > 0) {
    return {
      ok: false,
      error: `ZIP rejected: symbolic links are not permitted (${inspection.symlinkEntries[0]}).`,
      inspection,
    };
  }
  if (inspection.totalUncompressedBytes > MAX_UNCOMPRESSED_BYTES) {
    return {
      ok: false,
      error: 'Uncompressed ZIP size exceeds the 150 MB safety limit.',
      inspection,
    };
  }
  if (
    inspection.totalUncompressedBytes > 10 * 1024 * 1024 &&
    inspection.totalCompressedBytes > 0 &&
    inspection.totalUncompressedBytes / inspection.totalCompressedBytes > MAX_COMPRESSION_RATIO
  ) {
    return {
      ok: false,
      error: 'ZIP rejected: suspicious compression ratio detected (possible Zip Bomb).',
      inspection,
    };
  }
  return { ok: true, inspection };
}
