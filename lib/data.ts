import crypto from 'crypto';
import {
  AdminSettings,
  AppDataStore,
  BankTransferConfig,
  GoogleAuthConfig,
  HostAgentConfig,
  HostingConfig,
  PaystackConfig,
  Product,
  ProjectItem,
  SiteProfile,
  TelegramConfig,
} from './types';

export const INITIAL_PROFILE: SiteProfile = {
  name: 'iabraham',
  brandTitle: 'iabraham',
  role: 'Full-Stack Developer & Systems Builder',
  headline: 'Building apps, business tools, and security utilities.',
  bio: 'I design and build full-stack web applications, point-of-sale and fintech systems, and developer tools. Explore what I am currently working on or browse products and services in my shop.',
  aboutText:
    'I focus on shipping practical software that solves real problems—from full-stack Next.js and database-backed platforms to Python automation, browser diagnostics, and business POS systems. Everything listed here is built, maintained, or offered directly by me.',
  location: 'Remote / Global',
  availability: 'Available for new projects',
  email: 'hello@iabraham.space',
  githubUrl: 'https://github.com/iabraham',
  xUrl: '',
  linkedinUrl: '',
  telegramHandle: '@iabraham',
  skills: [
    'Next.js',
    'TypeScript',
    'React',
    'Node.js',
    'Python',
    'MongoDB',
    'PostgreSQL',
    'Tailwind CSS',
    'Playwright',
    'Electron',
  ],
  announcement: '',
  currencyCode: 'USD',
  currencySymbol: '$',
  fontScale: 'medium',
  containerMode: 'container',
};

const nowIso = '2026-11-19T00:00:00.000Z';

export const INITIAL_PROJECTS: ProjectItem[] = [
  {
    id: 'proj-gpower-crm',
    title: 'Gpower CRM & POS',
    tagline: 'Inventory, dual-unit sales, and thermal receipt printing for retail operations.',
    description:
      'A full-stack CRM and point-of-sale platform built for Gpower Frozen Foods, migrated from Express/EJS to Next.js 15 with TypeScript and MongoDB, plus an Electron desktop wrapper for local thermal receipt printing.',
    status: 'live',
    category: 'Business / POS',
    techStack: ['Next.js 15', 'TypeScript', 'MongoDB', 'Electron', 'Tailwind CSS'],
    highlights: [
      'Dual sales system supporting both cartons and kilos',
      'Multi-payment checkout (Cash, Transfer, Card, Credit)',
      'Real-time inventory tracking and print-ready thermal receipts',
      'Role-based access control and sales analytics dashboard',
    ],
    imageUrl: '',
    liveUrl: '',
    repoUrl: 'https://github.com/iabraham',
    featured: true,
    createdAt: nowIso,
    updatedAt: nowIso,
  },
  {
    id: 'proj-nigerian-dictionary',
    title: 'Nigerian Languages Dictionary',
    tagline: 'Fast searchable dictionary and reference across Nigerian languages.',
    description:
      'An ongoing multi-language dictionary web application indexing hundreds of Nigerian languages with instant full-text search, user accounts, and structured entries.',
    status: 'in_progress',
    category: 'Web App',
    techStack: ['Next.js', 'TypeScript', 'Prisma', 'Neon PostgreSQL', 'Algolia'],
    highlights: [
      'Structured index covering Nigerian languages and entries',
      'Instant full-text search powered by Algolia',
      'Neon PostgreSQL + Prisma ORM schema with authentication',
    ],
    imageUrl: '',
    liveUrl: '',
    repoUrl: 'https://github.com/iabraham',
    featured: true,
    createdAt: nowIso,
    updatedAt: nowIso,
  },
  {
    id: 'proj-habank',
    title: 'Habank (SwiftFinancial)',
    tagline: 'Full-stack online banking platform with 2FA and multi-role controls.',
    description:
      'A full-stack banking application featuring multi-role user accounts, transaction processing, PIN & TOTP two-factor authentication, email notifications, and an administrative management console.',
    status: 'completed',
    category: 'Fintech',
    techStack: ['Next.js 15', 'TypeScript', 'MongoDB', 'Firebase Auth', 'Speakeasy 2FA'],
    highlights: [
      'Transaction processing with PIN and TOTP 2FA verification',
      'Role-based user and administrator dashboard',
      'Automated email notifications via Nodemailer',
    ],
    imageUrl: '',
    liveUrl: '',
    repoUrl: 'https://github.com/iabraham',
    featured: true,
    createdAt: nowIso,
    updatedAt: nowIso,
  },
  {
    id: 'proj-lagoslife-inspector',
    title: 'Playwright API & Traffic Inspector',
    tagline: 'Interactive browser session observer that logs live XHR/fetch traffic and exports HAR files.',
    description:
      'A Python + Playwright developer and security assessment tool that attaches to a live browser session, displays outgoing API requests and response payloads in real time, and exports HAR archives and session summaries.',
    status: 'completed',
    category: 'Security & QA',
    techStack: ['Python', 'Playwright', 'HTTP Archive (HAR)'],
    highlights: [
      'Real-time terminal logging of XHR/fetch requests and auth headers',
      'Automatic session export to JSONL, HAR, and storage state files',
      'Built for API debugging and authorized vulnerability assessments',
    ],
    imageUrl: '',
    liveUrl: '',
    repoUrl: 'https://github.com/iabraham',
    featured: false,
    createdAt: nowIso,
    updatedAt: nowIso,
  },
  {
    id: 'proj-spoofengine',
    title: 'SpoofEngine SMTP Audit Tool',
    tagline: 'Authorized security testing utility for SPF, DKIM, and DMARC email alignment.',
    description:
      'An educational cybersecurity utility built in Python to test SMTP envelope-from vs. header-from behavior, Postfix routing, and email authentication controls during authorized security audits.',
    status: 'completed',
    category: 'Security & QA',
    techStack: ['Python', 'SMTP', 'Postfix', 'SPF / DKIM / DMARC'],
    highlights: [
      'Tests envelope-from and header-from validation alignment',
      'Includes VPS Postfix setup scripts and automated test checks',
      'Built for defensive hardening and authorized red-team education',
    ],
    imageUrl: '',
    liveUrl: '',
    repoUrl: 'https://github.com/iabraham',
    featured: false,
    createdAt: nowIso,
    updatedAt: nowIso,
  },
  {
    id: 'proj-aiutocc',
    title: 'aiuto.cc Storefront Concept',
    tagline: 'Editorial dark-theme web storefront and bespoke inquiry interface.',
    description:
      'A sleek static web interface designed around editorial typography, dark surfaces, and client inquiry flows for bespoke product sourcing.',
    status: 'in_progress',
    category: 'Frontend Design',
    techStack: ['HTML5', 'CSS3', 'JavaScript'],
    highlights: [
      'Responsive dark editorial layout with clean card hierarchy',
      'Custom typography and streamlined inquiry UX',
    ],
    imageUrl: '',
    liveUrl: '',
    repoUrl: '',
    featured: false,
    createdAt: nowIso,
    updatedAt: nowIso,
  },
];

export const INITIAL_PRODUCTS: Product[] = [
  {
    id: 'prod-pos-template',
    title: 'POS & Inventory Starter Kit',
    category: 'Templates',
    type: 'digital',
    price: 79,
    badge: 'Popular',
    description:
      'Full-stack Next.js + TypeScript point-of-sale and inventory template supporting multi-unit sales, receipt printing, and role-based dashboards.',
    features: [
      'Next.js App Router + TypeScript source code',
      'Inventory management and sales reporting dashboard',
      'Print-ready receipt layout and multi-payment checkout',
      'Clean setup instructions and environment template',
    ],
    imageUrl: '',
    stock: -1,
    featured: true,
    active: true,
    createdAt: nowIso,
  },
  {
    id: 'prod-custom-web-build',
    title: 'Custom Web App / Storefront Build',
    category: 'Services',
    type: 'service',
    price: 450,
    badge: 'Custom Build',
    description:
      'End-to-end custom Next.js website, personal portfolio, or e-commerce storefront tailored to your brand, content, and workflow.',
    features: [
      'Custom responsive UI built with React, Next.js & Tailwind CSS',
      'Admin dashboard to manage your own content and products',
      'Database or file-backed persistence and deployment setup',
      '14 days of post-launch support and refinements',
    ],
    imageUrl: '',
    stock: 4,
    featured: true,
    active: true,
    createdAt: nowIso,
  },
  {
    id: 'prod-code-review',
    title: '1-on-1 Code Review & Debugging Session',
    category: 'Services',
    type: 'service',
    price: 95,
    badge: '60 Min Call',
    description:
      'Focused 60-minute technical session to review your codebase, fix stubborn bugs, optimize database queries, or plan your architecture.',
    features: [
      'Live 60-minute walkthrough and hands-on debugging',
      'Next.js, TypeScript, Node.js, Python, or MongoDB/Postgres review',
      'Actionable follow-up summary with recommended fixes',
    ],
    imageUrl: '',
    stock: 10,
    featured: false,
    active: true,
    createdAt: nowIso,
  },
];

export const DEFAULT_TELEGRAM_CONFIG: TelegramConfig = {
  enabled: Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID),
  botToken: process.env.TELEGRAM_BOT_TOKEN || '',
  chatId: process.env.TELEGRAM_CHAT_ID || '',
  notifyContact: true,
  notifyChat: true,
  notifyOrders: true,
};

export const DEFAULT_PAYSTACK_CONFIG: PaystackConfig = {
  enabled: false,
  publicKey: '',
  secretKey: '',
};

export const DEFAULT_BANK_TRANSFER_CONFIG: BankTransferConfig = {
  enabled: false,
  bankName: '',
  accountName: '',
  accountNumber: '',
  instructions: 'Include your order/project reference in the transfer narration.',
};

export function resolvePaystackConfigWithEnv(
  adminCfg?: Partial<PaystackConfig> | null,
  env: NodeJS.ProcessEnv = process.env
): { config: PaystackConfig; fromEnv: boolean } {
  const envSecret = (env.PAYSTACK_SECRET_KEY || '').trim();
  const envPublic = (env.PAYSTACK_PUBLIC_KEY || '').trim();
  const db: PaystackConfig = {
    ...DEFAULT_PAYSTACK_CONFIG,
    ...(adminCfg || {}),
  };

  if (envSecret) {
    return {
      fromEnv: true,
      config: {
        enabled: true,
        secretKey: envSecret,
        publicKey: envPublic || db.publicKey || '',
      },
    };
  }

  return {
    fromEnv: false,
    config: {
      enabled: Boolean(db.enabled && db.secretKey),
      secretKey: db.secretKey || '',
      publicKey: envPublic || db.publicKey || '',
    },
  };
}

export function resolveBankTransferConfigWithEnv(
  adminCfg?: Partial<BankTransferConfig> | null,
  env: NodeJS.ProcessEnv = process.env
): { config: BankTransferConfig; fromEnv: boolean } {
  const envBankName = (env.BANK_TRANSFER_BANK_NAME || '').trim();
  const envAccountName = (env.BANK_TRANSFER_ACCOUNT_NAME || '').trim();
  const envAccountNumber = (env.BANK_TRANSFER_ACCOUNT_NUMBER || '').trim();
  const envInstructions = (env.BANK_TRANSFER_INSTRUCTIONS || '').trim();
  const db: BankTransferConfig = {
    ...DEFAULT_BANK_TRANSFER_CONFIG,
    ...(adminCfg || {}),
  };

  if (envBankName && envAccountName && envAccountNumber) {
    return {
      fromEnv: true,
      config: {
        enabled: true,
        bankName: envBankName,
        accountName: envAccountName,
        accountNumber: envAccountNumber,
        instructions:
          envInstructions || db.instructions || DEFAULT_BANK_TRANSFER_CONFIG.instructions,
      },
    };
  }

  const bankName = envBankName || db.bankName || '';
  const accountName = envAccountName || db.accountName || '';
  const accountNumber = envAccountNumber || db.accountNumber || '';
  const instructions = envInstructions || db.instructions || '';

  return {
    fromEnv: false,
    config: {
      enabled: Boolean(db.enabled && bankName && accountName && accountNumber),
      bankName,
      accountName,
      accountNumber,
      instructions,
    },
  };
}

export const DEFAULT_HOSTING_CONFIG: HostingConfig = {
  price: 50000,
  onshorePrice: 25000,
  offshorePrice: 50000,
  redirectFee: 15000,
  vpnAddonFee: 20000,
  exclusiveDomainFee: 15000,
  customDomainFee: 5000,
  platformSubdomainBase: '0uth.com',
  currencyCode: 'NGN',
  currencySymbol: '₦',
  badge: 'Dual-Engine Hosting',
  title: 'Onshore (Wasmer Edge) & Offshore (Ubuntu) ZIP Hosting',
  subtitle:
    'Upload a .zip project and deploy live automatically: choose fast Onshore Wasmer Edge or Offshore Ubuntu Docker with full .htaccess support & Country VPN.',
  supportedStacksNotice:
    'Supports Static HTML, PHP, Node.js / Next.js, and Python from Day 1. Offshore supports .htaccess and Country VPN egress.',
  availableVpnCountries: ['Italy', 'USA', 'UK', 'Germany', 'Netherlands', 'Canada'],
};

export const DEFAULT_HOST_AGENT_CONFIG: HostAgentConfig = {
  enabled: false,
  baseUrl: '',
  authToken: '',
  signingSecret: '',
};

export function resolveHostAgentConfigWithEnv(
  adminCfg?: Partial<HostAgentConfig> | null,
  env: NodeJS.ProcessEnv = process.env
): { config: HostAgentConfig; fromEnv: boolean } {
  const envUrl = (env.UBUNTU_HOST_AGENT_URL || '').trim().replace(/\/+$/, '');
  const envToken = (env.UBUNTU_HOST_AGENT_TOKEN || '').trim();
  const envSecret = (env.UBUNTU_HOST_AGENT_SECRET || '').trim();
  const db: HostAgentConfig = {
    ...DEFAULT_HOST_AGENT_CONFIG,
    ...(adminCfg || {}),
  };

  if (envUrl && envToken && envSecret) {
    return {
      fromEnv: true,
      config: {
        enabled: true,
        baseUrl: envUrl,
        authToken: envToken,
        signingSecret: envSecret,
      },
    };
  }

  const baseUrl = (envUrl || db.baseUrl || '').trim().replace(/\/+$/, '');
  const authToken = (envToken || db.authToken || '').trim();
  const signingSecret = (envSecret || db.signingSecret || '').trim();

  return {
    fromEnv: false,
    config: {
      enabled: Boolean(db.enabled && baseUrl && authToken && signingSecret),
      baseUrl,
      authToken,
      signingSecret,
    },
  };
}

export const DEFAULT_GOOGLE_AUTH_CONFIG: GoogleAuthConfig = {
  enabled: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
  clientId: process.env.GOOGLE_CLIENT_ID || '',
  clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
  adminEmails: (process.env.ADMIN_GOOGLE_EMAILS || '')
    .split(/[\n,;]+/)
    .map(e => e.trim().toLowerCase())
    .filter(Boolean),
};

function createInitialSettings(): AdminSettings {
  return {
    masterPin: process.env.ADMIN_PIN?.trim() || '',
    sessionSecret: crypto.randomBytes(32).toString('hex'),
    telegram: { ...DEFAULT_TELEGRAM_CONFIG },
    paystack: { ...DEFAULT_PAYSTACK_CONFIG },
    bankTransfer: { ...DEFAULT_BANK_TRANSFER_CONFIG },
    hosting: { ...DEFAULT_HOSTING_CONFIG },
    googleAuth: {
      ...DEFAULT_GOOGLE_AUTH_CONFIG,
      adminEmails: [...DEFAULT_GOOGLE_AUTH_CONFIG.adminEmails],
    },
    hostAgent: { ...DEFAULT_HOST_AGENT_CONFIG },
  };
}

export function createInitialStore(): AppDataStore {
  return {
    profile: { ...INITIAL_PROFILE },
    projects: INITIAL_PROJECTS.map(p => ({ ...p })),
    products: INITIAL_PRODUCTS.map(p => ({ ...p })),
    orders: [],
    messages: [],
    settings: createInitialSettings(),
  };
}
