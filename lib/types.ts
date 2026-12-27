export type ProjectStatus = 'in_progress' | 'live' | 'completed' | 'archived';

export interface ProjectItem {
  id: string;
  title: string;
  tagline: string;
  description: string;
  status: ProjectStatus;
  category: string;
  techStack: string[];
  highlights: string[];
  imageUrl?: string;
  liveUrl?: string;
  repoUrl?: string;
  featured: boolean;
  createdAt: string;
  updatedAt: string;
}

export type ProductType = 'digital' | 'service' | 'physical';

export interface Product {
  id: string;
  title: string;
  category: string;
  type: ProductType;
  price: number;
  badge?: string;
  description: string;
  features: string[];
  imageUrl?: string;
  stock: number; // -1 means unlimited (e.g. digital downloads)
  featured: boolean;
  active: boolean;
  createdAt: string;
}

export interface CartItem {
  product: Product;
  quantity: number;
}

export type OrderStatus = 'pending' | 'completed' | 'cancelled';
export type PaymentStatus = 'unpaid' | 'pending' | 'paid' | 'failed';

export interface OrderItem {
  productId: string;
  title: string;
  price: number;
  quantity: number;
  type: ProductType;
}

export interface Order {
  id: string;
  userId?: string;
  keyHint?: string;
  items: OrderItem[];
  total: number;
  currencySymbol: string;
  currencyCode: string;
  paymentMethod: string;
  paymentStatus?: PaymentStatus;
  paymentReference?: string;
  paystackTransactionId?: string;
  paidAt?: string;
  customerName: string;
  customerEmail: string;
  notes?: string;
  createdAt: string;
  status: OrderStatus;
  stockRestored?: boolean;
}

export interface ContactMessage {
  id: string;
  name: string;
  email: string;
  subject: string;
  message: string;
  createdAt: string;
  read: boolean;
}

export type FontScale = 'small' | 'medium' | 'large';
export type ContainerMode = 'container' | 'fluid';
export type ThemeMode = 'dark' | 'light';

export interface SiteProfile {
  name: string;
  brandTitle: string;
  role: string;
  headline: string;
  bio: string;
  aboutText: string;
  location: string;
  availability: string;
  email: string;
  githubUrl: string;
  xUrl?: string;
  linkedinUrl?: string;
  telegramHandle?: string;
  skills: string[];
  announcement?: string;
  currencyCode: string;
  currencySymbol: string;
  fontScale?: FontScale;
  containerMode?: ContainerMode;
}

export interface TelegramConfig {
  enabled: boolean;
  botToken: string;
  chatId: string;
  notifyContact: boolean;
  notifyChat: boolean;
  notifyOrders: boolean;
}

export interface PaystackConfig {
  enabled: boolean;
  publicKey: string;
  secretKey: string;
}

export interface BankTransferConfig {
  enabled: boolean;
  bankName: string;
  accountName: string;
  accountNumber: string;
  instructions?: string;
}

export type HostRuntimeType = 'docker' | 'systemd';
export type HostStackType = 'nodejs' | 'nextjs' | 'php' | 'docker' | 'python' | 'static';
export type HostEgressMode = 'direct' | 'vpn';

export interface HostAgentConfig {
  enabled: boolean;
  baseUrl: string;
  authToken: string;
  signingSecret: string;
}

export type HostEngine = 'onshore' | 'offshore';
export type HostDomainMode = 'platform_subdomain' | 'pool_domain' | 'custom_domain';
export type CustomDomainSetupMethod = 'cloudflare_connect' | 'dns_records' | 'nameservers';
export type HostPoolDomainStatus = 'active' | 'expiring_soon' | 'inactive' | 'expired' | 'retired';
export type HostPoolDomainMode = 'shared_subdomains' | 'exclusive_apex';

export interface HostPoolDomain {
  id: string;
  domain: string;
  cloudflareZoneId?: string;
  cloudflareAccountId?: string;
  autoRouted?: boolean;
  mode: HostPoolDomainMode;
  status: HostPoolDomainStatus;
  expiresAt?: string;
  addonFee: number;
  replacementDomain?: string;
  notes?: string;
  lastCheckedAt?: string;
  lastHealthError?: string;
  dnsResolved?: boolean;
  httpStatus?: number;
  consecutiveFailures?: number;
  createdAt: string;
  updatedAt: string;
}

export interface CloudflareAccountRecord {
  id: string;
  label: string;
  cfAccountId: string;
  cfAccountName: string;
  encryptedToken: string;
  tokenHint: string;
  tunnelId?: string;
  tunnelName?: string;
  isPrimaryHostTunnel?: boolean;
  connectorContainer?: string;
  zonesCount?: number;
  excludedDomains?: string[];
  createdAt: string;
  updatedAt: string;
}

export type PublicCloudflareAccount = Omit<CloudflareAccountRecord, 'encryptedToken'>;

export interface UserCloudflareAccountRecord {
  id: string;
  userId: string;
  label: string;
  cfAccountId: string;
  cfAccountName: string;
  encryptedToken: string;
  tokenHint: string;
  tunnelId?: string;
  tunnelName?: string;
  connectorContainer?: string;
  zonesCount?: number;
  createdAt: string;
  updatedAt: string;
}

export type PublicUserCloudflareAccount = Omit<UserCloudflareAccountRecord, 'encryptedToken'>;

export interface UserCustomDomainRecord {
  id: string;
  userId: string;
  domain: string;
  method: CustomDomainSetupMethod;
  cfAccountId?: string;
  cfZoneId?: string;
  nameservers?: string[];
  verifyToken?: string;
  verified: boolean;
  verifiedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface HostHtaccessReport {
  found: boolean;
  files: string[];
  directives: string[];
  acknowledgedOnshore?: boolean;
}

export interface HostBuildPlan {
  framework: string;
  runtime: 'node' | 'bun' | 'python' | 'php' | 'static' | 'docker';
  runtimeVersion: string;
  versionSource: string;
  packageManager: string;
  installCommand: string;
  buildCommand: string;
  startCommand: string;
  baseImage: string;
  staticOutputDir?: string;
}

export interface AdminDeployedApp {
  id: string;
  name: string;
  slug: string;
  containerName: string;
  hostname?: string;
  url?: string;
  internalPort?: number | null;
  egressMode: 'direct' | 'vpn';
  vpnProfile?: string;
  envCount?: number;
  envKeys?: string[];
  buildPlan?: HostBuildPlan;
  lastDeployedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface HostUserNotification {
  id: string;
  userId: string;
  title: string;
  message: string;
  kind: 'domain_expiring' | 'domain_replaced' | 'domain_retired' | 'deploy_ready' | 'deploy_failed';
  read: boolean;
  relatedDomain?: string;
  replacementDomain?: string;
  createdAt: string;
}

export interface HostingConfig {
  price: number;
  onshorePrice?: number;
  offshorePrice?: number;
  redirectFee?: number;
  vpnAddonFee?: number;
  exclusiveDomainFee?: number;
  customDomainFee?: number;
  platformSubdomainBase?: string;
  customDomainCnameTarget?: string;
  customDomainNameservers?: string[];
  currencyCode: string;
  currencySymbol: string;
  badge?: string;
  title?: string;
  subtitle?: string;
  supportedStacksNotice?: string;
  availableVpnCountries?: string[];
}

export interface GoogleAuthConfig {
  enabled: boolean;
  clientId: string;
  clientSecret: string;
  adminEmails: string[];
}

export type AuthProviderKind = 'access_key' | 'google' | 'both';

export interface HostUser {
  id: string;
  name: string;
  email: string;
  keyHash?: string;
  keyHint?: string;
  googleSub?: string;
  avatarUrl?: string;
  authProvider?: AuthProviderKind;
  createdAt: string;
}

export interface PublicHostUser {
  id: string;
  name: string;
  email: string;
  keyHint: string;
  avatarUrl?: string;
  authProvider?: AuthProviderKind;
  createdAt: string;
}

export interface HostSessionDoc {
  id: string;
  userId: string;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
}

export type HostingStatus =
  | 'awaiting_payment'
  | 'awaiting_upload'
  | 'submitted'
  | 'in_review'
  | 'live'
  | 'rejected';

export interface HostingRequest {
  id: string;
  userId: string;
  userName: string;
  userEmail: string;
  projectName: string;
  notes?: string;
  amount: number;
  currencyCode: string;
  currencySymbol: string;
  redirectAddon?: boolean;
  redirectFee?: number;
  redirectTargetUrl?: string;
  engine?: HostEngine;
  runtimeType?: HostRuntimeType;
  stackType?: HostStackType;
  egressMode?: HostEgressMode;
  vpnCountry?: string;
  vpnFee?: number;
  domainMode?: HostDomainMode;
  poolDomainId?: string;
  assignedHostname?: string;
  customDomain?: string;
  customDomainMethod?: CustomDomainSetupMethod;
  customDomainCfAccountId?: string;
  customDomainCfZoneId?: string;
  customDomainVerified?: boolean;
  customDomainNameservers?: string[];
  customDomainVerifyToken?: string;
  domainFee?: number;
  htaccessReport?: HostHtaccessReport;
  buildPlan?: HostBuildPlan;
  deployEngineUsed?: 'ubuntu_wasmer_cli' | 'wasmer_graphql_fallback' | 'ubuntu_docker';
  deploymentError?: string;
  linkedProjectId?: string;
  paymentMethod?: string;
  transferProof?: string;
  paymentStatus: PaymentStatus;
  paymentReference?: string;
  paystackTransactionId?: string;
  paidAt?: string;
  hostingStatus: HostingStatus;
  zipFileId?: string;
  zipFileName?: string;
  zipSizeBytes?: number;
  uploadedAt?: string;
  liveUrl?: string;
  adminNotes?: string;
  createdAt: string;
  updatedAt: string;
}

export type HostedProjectStatus = 'unknown' | 'running' | 'stopped' | 'degraded' | 'deploying';

export interface HostedProject {
  id: string;
  name: string;
  slug: string;
  runtimeType: HostRuntimeType;
  stackType?: HostStackType;
  sourcePath?: string;
  image?: string;
  containerName?: string;
  systemdUnit?: string;
  internalPort: number;
  bindAddress: string;
  publicHostname?: string;
  egressMode: HostEgressMode;
  vpnProfile?: string;
  protectedService?: boolean;
  status: HostedProjectStatus;
  ownerNote?: string;
  linkedRequestId?: string;
  createdAt: string;
  updatedAt: string;
}

export type VpnProfileStatus =
  | 'unknown'
  | 'connected'
  | 'disconnected'
  | 'not_logged_in'
  | 'stopped';

export interface VpnProfileRecord {
  id: string;
  name: string;
  containerName: string;
  image: string;
  region: string;
  protectedProfile?: boolean;
  status: VpnProfileStatus;
  lastKnownExitIp?: string;
  lastCheckedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export type DomainRouteStatus = 'planned' | 'healthy' | 'unreachable' | 'published';

export interface DomainRouteRecord {
  id: string;
  projectId?: string;
  hostname: string;
  localOrigin: string;
  internalPort: number;
  routeStatus: DomainRouteStatus;
  lastCheckedAt?: string;
  lastHttpStatus?: number;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface HostAuditEvent {
  id: string;
  actor: string;
  action: string;
  targetType: 'agent' | 'project' | 'vpn' | 'domain' | 'request';
  targetId: string;
  result: 'success' | 'blocked' | 'error';
  summary: string;
  timestamp: string;
}

export interface AdminSettings {
  masterPin: string;
  sessionSecret: string;
  adminSessionSecret?: string;
  telegram?: TelegramConfig;
  paystack?: PaystackConfig;
  bankTransfer?: BankTransferConfig;
  hosting?: HostingConfig;
  googleAuth?: GoogleAuthConfig;
  hostAgent?: HostAgentConfig;
}

export type ChatSender = 'visitor' | 'admin';

export interface ChatMessage {
  id: string;
  sender: ChatSender;
  text: string;
  createdAt: string;
}

export interface ChatThread {
  id: string;
  visitorName: string;
  messages: ChatMessage[];
  unreadByAdmin: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Donation {
  id: string;
  donorName: string;
  donorEmail: string;
  anonymous: boolean;
  message: string;
  amount: number;
  currencyCode: string;
  currencySymbol: string;
  paymentMethod: 'Paystack' | 'Bank Transfer';
  paymentStatus: PaymentStatus;
  paymentReference: string;
  paystackTransactionId?: string;
  paidAt?: string;
  createdAt: string;
}

export interface PublicDonation {
  id: string;
  displayName: string;
  anonymous: boolean;
  message: string;
  amount: number;
  currencyCode: string;
  currencySymbol: string;
  paidAt?: string;
  createdAt: string;
}

export interface AppDataStore {
  profile: SiteProfile;
  projects: ProjectItem[];
  products: Product[];
  orders: Order[];
  messages: ContactMessage[];
  settings: AdminSettings;
}
