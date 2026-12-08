import type { HostBuildPlan, HostHtaccessReport, HostStackType } from '@/lib/types';

export interface ZipInspectionResult {
  valid: boolean;
  error?: string;
  entryCount: number;
  totalCompressedBytes: number;
  totalUncompressedBytes: number;
  detectedStack: HostStackType;
  buildPlan: HostBuildPlan;
  htaccessReport: HostHtaccessReport;
  warnings: string[];
  hasEnvFile: boolean;
  unsafePaths: string[];
  symlinkEntries: string[];
  singleRootFolder?: string;
}

interface ZipEntryMeta {
  normalizedPath: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;
const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;

const SUPPORTED_NODE_MAJORS = [18, 20, 22, 24];
const SUPPORTED_PYTHON_MINORS = ['3.9', '3.10', '3.11', '3.12', '3.13'];
const SUPPORTED_PHP_MINORS = ['8.1', '8.2', '8.3', '8.4'];

export function isUnsafeZipPath(rawName: string): boolean {
  if (!rawName || rawName.includes('\0')) return true;
  if (/^[a-zA-Z]:/.test(rawName)) return true;
  const normalized = rawName.replace(/\\/g, '/');
  if (normalized.startsWith('/')) return true;
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (seg === '..') return true;
  }
  return false;
}

export function resolveNodeMajorVersion(raw?: string | null): string {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '22';
  if (s.includes('hydrogen')) return '18';
  if (s.includes('iron')) return '20';
  if (s.includes('jod')) return '22';
  const m = s.match(/(\d{2})/);
  if (!m) return '22';
  const num = Number(m[1]);
  if (SUPPORTED_NODE_MAJORS.includes(num)) return String(num);
  if (num <= 18) return '18';
  if (num <= 20) return '20';
  if (num <= 22) return '22';
  return '24';
}

export function resolvePythonMinorVersion(raw?: string | null): string {
  const s = String(raw || '').trim().toLowerCase();
  const m = s.match(/3\.(\d{1,2})/);
  if (!m) return '3.12';
  const minor = Number(m[1]);
  const tag = `3.${minor}`;
  if (SUPPORTED_PYTHON_MINORS.includes(tag)) return tag;
  if (minor <= 9) return '3.9';
  if (minor >= 13) return '3.13';
  return '3.12';
}

export function resolvePhpMinorVersion(raw?: string | null): string {
  const s = String(raw || '').trim().toLowerCase();
  const m = s.match(/8\.(\d)/);
  if (!m) return '8.3';
  const tag = `8.${m[1]}`;
  if (SUPPORTED_PHP_MINORS.includes(tag)) return tag;
  return Number(m[1]) <= 1 ? '8.1' : '8.4';
}

function defaultStaticPlan(): HostBuildPlan {
  return {
    framework: 'Static HTML / CSS / JS',
    runtime: 'static',
    runtimeVersion: '2.4',
    versionSource: 'default',
    packageManager: 'none',
    installCommand: 'None',
    buildCommand: '',
    startCommand: 'Apache HTTPD (.htaccess enabled)',
    baseImage: 'httpd:2.4-alpine',
  };
}

function buildPlanFromFilesAndMetadata(
  lowerNames: string[],
  metaTexts: Record<string, string>
): { detectedStack: HostStackType; buildPlan: HostBuildPlan } {
  const hasFile = (name: string) => lowerNames.includes(name.toLowerCase());

  // 1. Custom Dockerfile takes top priority
  if (hasFile('dockerfile')) {
    return {
      detectedStack: 'docker',
      buildPlan: {
        framework: 'Custom Docker App',
        runtime: 'docker',
        runtimeVersion: 'custom',
        versionSource: 'Dockerfile',
        packageManager: 'Dockerfile',
        installCommand: 'Defined in Dockerfile',
        buildCommand: 'docker build',
        startCommand: 'Defined in Dockerfile',
        baseImage: 'Custom Dockerfile',
      },
    };
  }

  const hasPackageJson = hasFile('package.json');
  const hasPhp = lowerNames.some(n => n.endsWith('.php')) || hasFile('composer.json');
  const hasPython =
    hasFile('requirements.txt') ||
    hasFile('pyproject.toml') ||
    hasFile('pipfile') ||
    hasFile('manage.py') ||
    hasFile('app.py') ||
    hasFile('main.py');

  // 2. Node.js / Bun / Next.js / Vite / SPA
  if (hasPackageJson) {
    let pkg: {
      main?: string;
      packageManager?: string;
      engines?: { node?: string };
      scripts?: Record<string, string>;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    } | null = null;
    try {
      if (metaTexts['package.json']) pkg = JSON.parse(metaTexts['package.json']);
    } catch {
      pkg = null;
    }

    const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
    const scripts = pkg?.scripts || {};

    const isBun =
      hasFile('bun.lockb') ||
      hasFile('bun.lock') ||
      (typeof pkg?.packageManager === 'string' && pkg.packageManager.startsWith('bun@'));
    const isPnpm =
      !isBun &&
      (hasFile('pnpm-lock.yaml') ||
        (typeof pkg?.packageManager === 'string' && pkg.packageManager.startsWith('pnpm@')));
    const isYarn =
      !isBun &&
      !isPnpm &&
      (hasFile('yarn.lock') ||
        (typeof pkg?.packageManager === 'string' && pkg.packageManager.startsWith('yarn@')));

    const packageManager = isBun ? 'bun' : isPnpm ? 'pnpm' : isYarn ? 'yarn' : 'npm';

    let runtimeVersion = '22';
    let versionSource = 'default (Node 22 LTS)';
    if (isBun) {
      runtimeVersion = '1';
      versionSource = hasFile('bun.lockb') || hasFile('bun.lock') ? 'bun.lock' : 'packageManager';
    } else if (metaTexts['.nvmrc']) {
      runtimeVersion = resolveNodeMajorVersion(metaTexts['.nvmrc']);
      versionSource = '.nvmrc';
    } else if (metaTexts['.node-version']) {
      runtimeVersion = resolveNodeMajorVersion(metaTexts['.node-version']);
      versionSource = '.node-version';
    } else if (pkg?.engines?.node) {
      runtimeVersion = resolveNodeMajorVersion(pkg.engines.node);
      versionSource = `package.json engines.node (${pkg.engines.node})`;
    } else if (hasFile('.nvmrc')) {
      versionSource = '.nvmrc (auto-read on build)';
    } else if (hasFile('.node-version')) {
      versionSource = '.node-version (auto-read on build)';
    }

    const baseImage = isBun ? 'oven/bun:1-alpine' : `node:${runtimeVersion}-alpine`;
    const installCommand = isBun
      ? 'bun install'
      : isPnpm
        ? 'pnpm install'
        : isYarn
          ? 'yarn install'
          : hasFile('package-lock.json')
            ? 'npm ci'
            : 'npm install';

    const hasNext =
      Boolean(deps.next) ||
      hasFile('next.config.js') ||
      hasFile('next.config.mjs') ||
      hasFile('next.config.ts');
    const hasVite =
      Boolean(deps.vite) ||
      hasFile('vite.config.js') ||
      hasFile('vite.config.ts') ||
      hasFile('vite.config.mjs');
    const hasAstro =
      Boolean(deps.astro) || hasFile('astro.config.mjs') || hasFile('astro.config.ts');
    const hasCra = Boolean(deps['react-scripts']);
    const hasServerDep = Boolean(
      deps.express || deps.fastify || deps.koa || deps.hono || deps['@nestjs/core']
    );

    if (hasNext) {
      return {
        detectedStack: 'nextjs',
        buildPlan: {
          framework: 'Next.js',
          runtime: isBun ? 'bun' : 'node',
          runtimeVersion,
          versionSource,
          packageManager,
          installCommand,
          buildCommand: `${packageManager} run build`,
          startCommand: scripts.start ? `${packageManager} start` : 'npx next start -H 0.0.0.0 -p 3000',
          baseImage,
        },
      };
    }

    if ((hasVite || hasAstro || hasCra) && !hasServerDep && (scripts.build || !pkg)) {
      const fw = hasAstro ? 'Astro (Static)' : hasCra ? 'Create React App (Static)' : 'Vite (Static SPA)';
      const outDir = hasCra ? 'build' : 'dist';
      return {
        detectedStack: 'nodejs',
        buildPlan: {
          framework: fw,
          runtime: isBun ? 'bun' : 'node',
          runtimeVersion,
          versionSource,
          packageManager,
          installCommand,
          buildCommand: `${packageManager} run build`,
          startCommand: `Static Apache (${outDir}/)`,
          staticOutputDir: outDir,
          baseImage,
        },
      };
    }

    const fw = deps['@nestjs/core']
      ? 'NestJS'
      : deps.express
        ? 'Express / Node.js'
        : deps.fastify
          ? 'Fastify / Node.js'
          : deps.hono
            ? 'Hono / Node.js'
            : 'Node.js';

    return {
      detectedStack: 'nodejs',
      buildPlan: {
        framework: fw,
        runtime: isBun ? 'bun' : 'node',
        runtimeVersion,
        versionSource,
        packageManager,
        installCommand,
        buildCommand: scripts.build ? `${packageManager} run build` : '',
        startCommand: scripts.start
          ? `${packageManager} start`
          : pkg?.main
            ? `node ${pkg.main}`
            : 'node server.js / index.js',
        baseImage,
      },
    };
  }

  // 3. Python (Django / FastAPI / Flask / Streamlit / Plain Python)
  if (hasPython) {
    let runtimeVersion = '3.12';
    let versionSource = 'default (Python 3.12)';
    if (metaTexts['.python-version']) {
      runtimeVersion = resolvePythonMinorVersion(metaTexts['.python-version']);
      versionSource = '.python-version';
    } else if (metaTexts['runtime.txt']) {
      runtimeVersion = resolvePythonMinorVersion(metaTexts['runtime.txt']);
      versionSource = 'runtime.txt';
    } else if (metaTexts['pyproject.toml']) {
      const m = metaTexts['pyproject.toml'].match(/requires-python\s*=\s*["']([^"']+)["']/i);
      if (m) {
        runtimeVersion = resolvePythonMinorVersion(m[1]);
        versionSource = 'pyproject.toml';
      }
    } else if (hasFile('.python-version')) {
      versionSource = '.python-version (auto-read on build)';
    } else if (hasFile('runtime.txt')) {
      versionSource = 'runtime.txt (auto-read on build)';
    }

    const reqText = (metaTexts['requirements.txt'] || metaTexts['pyproject.toml'] || '').toLowerCase();
    const isPoetry = hasFile('poetry.lock');
    const isPipenv = !isPoetry && hasFile('pipfile');
    const packageManager = isPoetry ? 'poetry' : isPipenv ? 'pipenv' : 'pip';
    const installCommand = isPoetry
      ? 'poetry install --only main'
      : isPipenv
        ? 'pipenv install --system'
        : hasFile('requirements.txt')
          ? 'pip install -r requirements.txt'
          : hasFile('pyproject.toml')
            ? 'pip install .'
            : 'None';

    let framework = 'Python';
    let startCommand = hasFile('app.py') ? 'python app.py' : hasFile('main.py') ? 'python main.py' : 'python -m http.server 8080';
    if (hasFile('manage.py')) {
      framework = 'Django';
      startCommand = 'gunicorn <project>.wsgi:application --bind 0.0.0.0:8080';
    } else if (reqText.includes('fastapi')) {
      framework = 'FastAPI';
      startCommand = 'uvicorn main:app --host 0.0.0.0 --port 8080';
    } else if (reqText.includes('flask')) {
      framework = 'Flask';
      startCommand = 'gunicorn app:app --bind 0.0.0.0:8080';
    } else if (reqText.includes('streamlit')) {
      framework = 'Streamlit';
      startCommand = 'streamlit run app.py --server.port=8080';
    }

    return {
      detectedStack: 'python',
      buildPlan: {
        framework,
        runtime: 'python',
        runtimeVersion,
        versionSource,
        packageManager,
        installCommand,
        buildCommand: framework === 'Django' ? 'python manage.py collectstatic' : '',
        startCommand,
        baseImage: `python:${runtimeVersion}-slim`,
      },
    };
  }

  // 4. PHP (Laravel / Composer / Vanilla PHP)
  if (hasPhp) {
    let runtimeVersion = '8.3';
    let versionSource = 'default (PHP 8.3)';
    let isLaravel = hasFile('artisan') && hasFile('public/index.php');
    if (metaTexts['composer.json']) {
      try {
        const comp = JSON.parse(metaTexts['composer.json']) as { require?: Record<string, string> };
        if (comp?.require?.php) {
          runtimeVersion = resolvePhpMinorVersion(comp.require.php);
          versionSource = `composer.json (${comp.require.php})`;
        }
        if (comp?.require?.['laravel/framework']) isLaravel = true;
      } catch {
        // ignore invalid json
      }
    }
    return {
      detectedStack: 'php',
      buildPlan: {
        framework: isLaravel ? 'Laravel (PHP)' : hasFile('composer.json') ? 'PHP + Composer' : 'PHP (Apache)',
        runtime: 'php',
        runtimeVersion,
        versionSource,
        packageManager: hasFile('composer.json') ? 'composer' : 'none',
        installCommand: hasFile('composer.json') ? 'composer install --no-dev' : 'None',
        buildCommand: '',
        startCommand: isLaravel ? 'Apache (/var/www/html/public)' : 'Apache (.htaccess enabled)',
        baseImage: `php:${runtimeVersion}-apache`,
      },
    };
  }

  return { detectedStack: 'static', buildPlan: defaultStaticPlan() };
}

function readStoredEntryBytes(bytes: Uint8Array, meta: ZipEntryMeta): Uint8Array | null {
  if (meta.localHeaderOffset + 30 > bytes.length) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(meta.localHeaderOffset, true) !== LOC_SIG) return null;
  const nameLen = view.getUint16(meta.localHeaderOffset + 26, true);
  const extraLen = view.getUint16(meta.localHeaderOffset + 28, true);
  const dataStart = meta.localHeaderOffset + 30 + nameLen + extraLen;
  const dataEnd = dataStart + meta.compressedSize;
  if (dataEnd > bytes.length) return null;
  return bytes.subarray(dataStart, dataEnd);
}

async function readZipEntryTextAsync(bytes: Uint8Array, meta: ZipEntryMeta): Promise<string | null> {
  if (meta.uncompressedSize > 256 * 1024) return null; // only read small metadata files
  const raw = readStoredEntryBytes(bytes, meta);
  if (!raw) return null;
  const decoder = new TextDecoder('utf-8', { fatal: false });
  if (meta.compressionMethod === 0) {
    return decoder.decode(raw);
  }
  if (meta.compressionMethod === 8 && typeof DecompressionStream !== 'undefined') {
    try {
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      const copy = new Uint8Array(raw.byteLength);
      copy.set(raw);
      void writer.write(copy).then(() => writer.close());
      const out = await new Response(ds.readable).arrayBuffer();
      return decoder.decode(out);
    } catch {
      return null;
    }
  }
  return null;
}

const META_FILENAMES = new Set([
  'package.json',
  '.nvmrc',
  '.node-version',
  '.python-version',
  'runtime.txt',
  'requirements.txt',
  'pyproject.toml',
  'composer.json',
]);

function parseZipEntries(bytes: Uint8Array): {
  error?: string;
  fileNames: string[];
  entries: ZipEntryMeta[];
  unsafePaths: string[];
  symlinkEntries: string[];
  totalCompressedBytes: number;
  totalUncompressedBytes: number;
  singleRootFolder?: string;
  normalizedPaths: string[];
} {
  if (bytes.length < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    return { error: 'File is not a valid ZIP archive.', fileNames: [], entries: [], unsafePaths: [], symlinkEntries: [], totalCompressedBytes: 0, totalUncompressedBytes: 0, normalizedPaths: [] };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i -= 1) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset === -1) {
    return { error: 'Corrupt ZIP archive (missing End of Central Directory).', fileNames: [], entries: [], unsafePaths: [], symlinkEntries: [], totalCompressedBytes: 0, totalUncompressedBytes: 0, normalizedPaths: [] };
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (cdOffset === 0xffffffff || cdSize === 0xffffffff || totalEntries === 0xffff) {
    return { error: 'ZIP64 archives are not supported. Keep archives under 50 MB.', fileNames: [], entries: [], unsafePaths: [], symlinkEntries: [], totalCompressedBytes: 0, totalUncompressedBytes: 0, normalizedPaths: [] };
  }
  if (cdOffset >= bytes.length || cdOffset + cdSize > eocdOffset + 1) {
    return { error: 'Corrupt ZIP archive (invalid central directory bounds).', fileNames: [], entries: [], unsafePaths: [], symlinkEntries: [], totalCompressedBytes: 0, totalUncompressedBytes: 0, normalizedPaths: [] };
  }

  const decoder = new TextDecoder('utf-8', { fatal: false });
  const fileNames: string[] = [];
  const rawMetas: Array<{ rawPath: string; compressionMethod: number; compressedSize: number; uncompressedSize: number; localHeaderOffset: number }> = [];
  const unsafePaths: string[] = [];
  const symlinkEntries: string[] = [];
  let totalCompressedBytes = 0;
  let totalUncompressedBytes = 0;
  let cursor = cdOffset;

  for (let i = 0; i < totalEntries && cursor + 46 <= eocdOffset; i += 1) {
    if (view.getUint32(cursor, true) !== CEN_SIG) {
      return { error: 'Corrupt ZIP central directory entry.', fileNames: [], entries: [], unsafePaths: [], symlinkEntries: [], totalCompressedBytes: 0, totalUncompressedBytes: 0, normalizedPaths: [] };
    }
    const versionMadeBy = view.getUint16(cursor + 4, true);
    const compressionMethod = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const externalAttr = view.getUint32(cursor + 38, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    if (cursor + 46 + nameLen + extraLen + commentLen > eocdOffset) {
      return { error: 'Truncated ZIP central directory entry.', fileNames: [], entries: [], unsafePaths: [], symlinkEntries: [], totalCompressedBytes: 0, totalUncompressedBytes: 0, normalizedPaths: [] };
    }

    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLen);
    const name = decoder.decode(nameBytes);

    if (isUnsafeZipPath(name)) unsafePaths.push(name);

    const norm = name.replace(/\\/g, '/');
    const pathParts = norm.split('/').filter(Boolean);
    const isIgnoredArtifact = pathParts.some(
      p =>
        p === '__MACOSX' ||
        p === 'node_modules' ||
        p === '.next' ||
        p === '.git' ||
        p === '.venv' ||
        p === 'venv' ||
        p === '__pycache__' ||
        p === '.cache'
    );

    if (!isIgnoredArtifact) {
      fileNames.push(name);

      const creatorOs = versionMadeBy >> 8;
      const unixMode = (externalAttr >>> 16) & S_IFMT;
      if ((creatorOs === 3 || creatorOs === 19 || unixMode !== 0) && unixMode === S_IFLNK) {
        symlinkEntries.push(name);
      }

      if (!norm.endsWith('/') && !norm.endsWith('/.DS_Store') && norm !== '.DS_Store') {
        rawMetas.push({ rawPath: norm, compressionMethod, compressedSize, uncompressedSize, localHeaderOffset });
      }

      totalCompressedBytes += compressedSize;
      totalUncompressedBytes += uncompressedSize;
    }
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  const realFiles = rawMetas.map(m => m.rawPath);
  let singleRootFolder: string | undefined;
  if (realFiles.length > 0 && realFiles.every(n => n.includes('/'))) {
    const firstRoot = realFiles[0].split('/')[0];
    if (firstRoot && realFiles.every(n => n.startsWith(`${firstRoot}/`))) {
      singleRootFolder = firstRoot;
    }
  }

  const entries: ZipEntryMeta[] = rawMetas.map(m => ({
    normalizedPath: singleRootFolder ? m.rawPath.slice(singleRootFolder.length + 1) : m.rawPath,
    compressionMethod: m.compressionMethod,
    compressedSize: m.compressedSize,
    uncompressedSize: m.uncompressedSize,
    localHeaderOffset: m.localHeaderOffset,
  }));

  return {
    fileNames,
    entries,
    unsafePaths,
    symlinkEntries,
    totalCompressedBytes,
    totalUncompressedBytes,
    singleRootFolder,
    normalizedPaths: entries.map(e => e.normalizedPath),
  };
}

function finalizeInspection(
  parsed: ReturnType<typeof parseZipEntries>,
  metaTexts: Record<string, string>
): ZipInspectionResult {
  const emptyReport: HostHtaccessReport = { found: false, files: [], directives: [] };
  if (parsed.error) {
    return {
      valid: false,
      error: parsed.error,
      entryCount: 0,
      totalCompressedBytes: 0,
      totalUncompressedBytes: 0,
      detectedStack: 'static',
      buildPlan: defaultStaticPlan(),
      htaccessReport: emptyReport,
      warnings: [],
      hasEnvFile: false,
      unsafePaths: [],
      symlinkEntries: [],
    };
  }

  const lowerNames = parsed.normalizedPaths.map(n => n.toLowerCase());
  const htaccessFiles = parsed.normalizedPaths.filter(
    n => n.toLowerCase() === '.htaccess' || n.toLowerCase().endsWith('/.htaccess')
  );
  const hasEnvFile = lowerNames.some(n => n === '.env' || n.endsWith('/.env'));
  const { detectedStack, buildPlan } = buildPlanFromFilesAndMetadata(lowerNames, metaTexts);

  const warnings: string[] = [];
  if (parsed.unsafePaths.length > 0) {
    warnings.push(`Blocked ${parsed.unsafePaths.length} unsafe archive path(s) (path traversal).`);
  }
  if (parsed.symlinkEntries.length > 0) {
    warnings.push(`Blocked ${parsed.symlinkEntries.length} symlink entry/entries in archive.`);
  }
  if (htaccessFiles.length > 0) {
    warnings.push(
      `Found ${htaccessFiles.length} .htaccess file(s). Wasmer (Onshore) ignores .htaccess; use Offshore (Ubuntu) for full Apache .htaccess support.`
    );
  }
  if (hasEnvFile) {
    warnings.push('Archive contains a .env file. Remove production secrets before uploading if not needed.');
  }
  if (parsed.totalUncompressedBytes > 150 * 1024 * 1024) {
    warnings.push('Uncompressed archive size exceeds 150 MB safety limit.');
  }

  return {
    valid: true,
    entryCount: parsed.fileNames.length,
    totalCompressedBytes: parsed.totalCompressedBytes,
    totalUncompressedBytes: parsed.totalUncompressedBytes,
    detectedStack,
    buildPlan,
    htaccessReport: {
      found: htaccessFiles.length > 0,
      files: htaccessFiles.slice(0, 10),
      directives: htaccessFiles.length > 0 ? ['Apache .htaccess rules detected'] : [],
    },
    warnings,
    hasEnvFile,
    unsafePaths: parsed.unsafePaths.slice(0, 10),
    symlinkEntries: parsed.symlinkEntries.slice(0, 10),
    ...(parsed.singleRootFolder ? { singleRootFolder: parsed.singleRootFolder } : {}),
  };
}

/**
 * Synchronous zero-dependency ZIP inspector (works in browser & Node.js).
 * Reads STORED metadata files synchronously and detects stack, framework, & build plan.
 */
export function inspectZipBuffer(bytes: Uint8Array): ZipInspectionResult {
  const parsed = parseZipEntries(bytes);
  const metaTexts: Record<string, string> = {};
  if (!parsed.error) {
    const decoder = new TextDecoder('utf-8', { fatal: false });
    for (const entry of parsed.entries) {
      const lower = entry.normalizedPath.toLowerCase();
      if (META_FILENAMES.has(lower) && entry.compressionMethod === 0 && entry.uncompressedSize <= 256 * 1024) {
        const raw = readStoredEntryBytes(bytes, entry);
        if (raw) metaTexts[lower] = decoder.decode(raw);
      }
    }
  }
  return finalizeInspection(parsed, metaTexts);
}

/**
 * Async ZIP inspector that also inflates DEFLATE-compressed package.json, .nvmrc,
 * .python-version, runtime.txt, requirements.txt, pyproject.toml, and composer.json
 * to preview exact Vercel-style runtime version & build commands right in the browser!
 */
export async function inspectZipWithBuildPlan(bytes: Uint8Array): Promise<ZipInspectionResult> {
  const parsed = parseZipEntries(bytes);
  const metaTexts: Record<string, string> = {};
  if (!parsed.error) {
    await Promise.all(
      parsed.entries
        .filter(e => META_FILENAMES.has(e.normalizedPath.toLowerCase()))
        .map(async entry => {
          const text = await readZipEntryTextAsync(bytes, entry);
          if (text !== null) metaTexts[entry.normalizedPath.toLowerCase()] = text;
        })
    );
  }
  return finalizeInspection(parsed, metaTexts);
}
