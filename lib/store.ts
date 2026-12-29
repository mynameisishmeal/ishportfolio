import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { Binary, Db, GridFSBucket, ObjectId } from 'mongodb';
import { getDb } from './mongodb';
import { validateZipSecurity } from './zip-security';
import {
  AdminDeployedApp,
  AdminSettings,
  AppDataStore,
  BankTransferConfig,
  ChatMessage,
  ChatThread,
  CloudflareAccountRecord,
  ContactMessage,
  CustomDomainSetupMethod,
  Donation,
  DomainRouteRecord,
  DomainRouteStatus,
  GoogleAuthConfig,
  HostAgentConfig,
  HostAuditEvent,
  HostBuildPlan,
  HostDomainMode,
  HostedProject,
  HostedProjectStatus,
  HostEgressMode,
  HostEngine,
  HostHtaccessReport,
  HostingConfig,
  HostingRequest,
  HostingStatus,
  HostPoolDomain,
  HostPoolDomainMode,
  HostPoolDomainStatus,
  HostRuntimeType,
  HostSessionDoc,
  HostStackType,
  HostUser,
  HostUserNotification,
  Order,
  OrderStatus,
  PaymentStatus,
  PaystackConfig,
  Product,
  ProjectItem,
  PublicCloudflareAccount,
  PublicDonation,
  PublicHostUser,
  PublicUserCloudflareAccount,
  SiteProfile,
  TelegramConfig,
  UserCloudflareAccountRecord,
  UserCustomDomainRecord,
  VpnProfileRecord,
  VpnProfileStatus,
} from './types';
import {
  createInitialStore,
  DEFAULT_BANK_TRANSFER_CONFIG,
  DEFAULT_GOOGLE_AUTH_CONFIG,
  DEFAULT_HOST_AGENT_CONFIG,
  DEFAULT_HOSTING_CONFIG,
  DEFAULT_PAYSTACK_CONFIG,
  DEFAULT_TELEGRAM_CONFIG,
  INITIAL_PROFILE,
  resolveBankTransferConfigWithEnv,
  resolveHostAgentConfigWithEnv,
  resolvePaystackConfigWithEnv,
} from './data';
import { isProtectedWorkload, isReservedHostPort } from './host-agent';

const LEGACY_FILE_PATH = path.join(process.cwd(), '.portfolio-data.json');

interface MetaDoc<T> {
  _id: string;
  value: T;
}

export interface StoredUpload {
  id: string;
  contentType: string;
  data: Buffer;
}

declare global {
  // eslint-disable-next-line no-var
  var __ishMongoSeedPromise: Promise<void> | undefined;
  // eslint-disable-next-line no-var
  var __ishChatIndexPromise: Promise<void> | undefined;
  // eslint-disable-next-line no-var
  var __ishOrderIndexPromise: Promise<void> | undefined;
  // eslint-disable-next-line no-var
  var __ishHostIndexV3Promise: Promise<void> | undefined;
  // eslint-disable-next-line no-var
  var __ishHostControlIndexPromise: Promise<void> | undefined;
  // eslint-disable-next-line no-var
  var __ishLastOrderExpirySweepAt: number | undefined;
}

function readLegacyFileIfPresent(): AppDataStore | null {
  try {
    if (!fs.existsSync(LEGACY_FILE_PATH)) return null;
    const raw = JSON.parse(fs.readFileSync(LEGACY_FILE_PATH, 'utf-8')) as Partial<AppDataStore>;
    if (!raw.profile || !Array.isArray(raw.projects)) return null;
    const defaults = createInitialStore();
    return {
      profile: {
        ...INITIAL_PROFILE,
        ...raw.profile,
        skills: Array.isArray(raw.profile.skills) ? raw.profile.skills : INITIAL_PROFILE.skills,
      },
      projects: raw.projects,
      products: Array.isArray(raw.products) ? raw.products : defaults.products,
      orders: Array.isArray(raw.orders) ? raw.orders : [],
      messages: Array.isArray(raw.messages) ? raw.messages : [],
      settings: {
        masterPin: raw.settings?.masterPin || defaults.settings.masterPin,
        sessionSecret: raw.settings?.sessionSecret || crypto.randomBytes(32).toString('hex'),
      },
    };
  } catch {
    return null;
  }
}

async function seedIfEmpty(db: Db): Promise<void> {
  const meta = db.collection<MetaDoc<unknown>>('site_meta');
  const [profileDoc, settingsDoc] = await Promise.all([
    meta.findOne({ _id: 'profile' }),
    meta.findOne({ _id: 'settings' }),
  ]);

  if (profileDoc && settingsDoc) {
    return;
  }

  const seed = readLegacyFileIfPresent() || createInitialStore();

  await Promise.all([
    db.collection('projects').createIndex({ id: 1 }, { unique: true }),
    db.collection('products').createIndex({ id: 1 }, { unique: true }),
    db.collection('orders').createIndex({ id: 1 }, { unique: true }),
    db.collection('messages').createIndex({ id: 1 }, { unique: true }),
    db.collection('chats').createIndex({ id: 1 }, { unique: true }),
  ]);

  if (!profileDoc) {
    await meta.updateOne(
      { _id: 'profile' },
      { $setOnInsert: { value: seed.profile } },
      { upsert: true }
    );
  }

  if (!settingsDoc) {
    await meta.updateOne(
      { _id: 'settings' },
      { $setOnInsert: { value: seed.settings } },
      { upsert: true }
    );
  }

  const projCol = db.collection<ProjectItem>('projects');
  if ((await projCol.countDocuments()) === 0 && seed.projects.length > 0) {
    await projCol.insertMany(seed.projects);
  }

  const prodCol = db.collection<Product>('products');
  if ((await prodCol.countDocuments()) === 0 && seed.products.length > 0) {
    await prodCol.insertMany(seed.products);
  }

  const ordCol = db.collection<Order>('orders');
  if ((await ordCol.countDocuments()) === 0 && seed.orders.length > 0) {
    await ordCol.insertMany(seed.orders);
  }

  const msgCol = db.collection<ContactMessage>('messages');
  if ((await msgCol.countDocuments()) === 0 && seed.messages.length > 0) {
    await msgCol.insertMany(seed.messages);
  }
}

async function readyDb(): Promise<Db> {
  const db = await getDb();
  if (!globalThis.__ishMongoSeedPromise) {
    globalThis.__ishMongoSeedPromise = seedIfEmpty(db).catch(err => {
      globalThis.__ishMongoSeedPromise = undefined;
      throw err;
    });
  }
  await globalThis.__ishMongoSeedPromise;
  return db;
}

// Profile
export async function getProfile(): Promise<SiteProfile> {
  const db = await readyDb();
  const doc = await db.collection<MetaDoc<SiteProfile>>('site_meta').findOne({ _id: 'profile' });
  return doc?.value ? { ...INITIAL_PROFILE, ...doc.value } : INITIAL_PROFILE;
}

export async function updateProfile(updates: Partial<SiteProfile>): Promise<SiteProfile> {
  const db = await readyDb();
  const current = await getProfile();
  const patchFields: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(updates)) {
    if (val === undefined) continue;
    if (key === 'skills') {
      if (Array.isArray(val)) patchFields['value.skills'] = val;
    } else {
      patchFields[`value.${key}`] = val;
    }
  }
  if (Object.keys(patchFields).length === 0) {
    return current;
  }

  const col = db.collection<MetaDoc<SiteProfile>>('site_meta');
  // Ensure profile document exists before atomic field update
  await col.updateOne({ _id: 'profile' }, { $setOnInsert: { value: current } }, { upsert: true });
  const updated = await col.findOneAndUpdate(
    { _id: 'profile' },
    { $set: patchFields },
    { returnDocument: 'after' }
  );
  return updated?.value ? { ...INITIAL_PROFILE, ...updated.value } : { ...current, ...updates };
}

// Projects
export async function getProjects(): Promise<ProjectItem[]> {
  const db = await readyDb();
  return db
    .collection<ProjectItem>('projects')
    .find({}, { projection: { _id: 0 } })
    .sort({ createdAt: -1, _id: 1 })
    .toArray();
}

export async function getProjectById(id: string): Promise<ProjectItem | null> {
  const db = await readyDb();
  return db.collection<ProjectItem>('projects').findOne({ id }, { projection: { _id: 0 } });
}

export async function addProject(
  input: Omit<ProjectItem, 'id' | 'createdAt' | 'updatedAt'>
): Promise<ProjectItem> {
  const db = await readyDb();
  const now = new Date().toISOString();
  const project: ProjectItem = {
    ...input,
    id: `proj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    techStack: Array.isArray(input.techStack) ? input.techStack : [],
    highlights: Array.isArray(input.highlights) ? input.highlights : [],
    createdAt: now,
    updatedAt: now,
  };
  await db.collection<ProjectItem>('projects').insertOne({ ...project });
  return project;
}

export async function updateProject(
  id: string,
  updates: Partial<ProjectItem>
): Promise<ProjectItem | null> {
  const db = await readyDb();
  const cleanUpdates = { ...updates, updatedAt: new Date().toISOString() };
  delete (cleanUpdates as Partial<ProjectItem> & { id?: string }).id;

  const updated = await db
    .collection<ProjectItem>('projects')
    .findOneAndUpdate(
      { id },
      { $set: cleanUpdates },
      { returnDocument: 'after', projection: { _id: 0 } }
    );
  return updated ?? null;
}

export async function deleteProject(id: string): Promise<boolean> {
  const db = await readyDb();
  const res = await db.collection<ProjectItem>('projects').deleteOne({ id });
  return res.deletedCount > 0;
}

// Products
const PAYSTACK_ORDER_HOLD_MS = 45 * 60_000; // Release finite stock if Paystack checkout abandoned >45m
const BANK_ORDER_HOLD_MS = 24 * 60 * 60_000; // Release finite stock if unpaid Bank Transfer >24h
const EXPIRY_SWEEP_INTERVAL_MS = 60_000;

async function ensureOrderIndexes(db: Db): Promise<void> {
  if (!globalThis.__ishOrderIndexPromise) {
    globalThis.__ishOrderIndexPromise = (async () => {
      const ordCol = db.collection('orders');
      await Promise.all([
        ordCol.createIndex({ id: 1 }, { unique: true }).catch(() => undefined),
        ordCol.createIndex({ userId: 1, createdAt: -1 }).catch(() => undefined),
        ordCol
          .createIndex({ paymentReference: 1 }, { unique: true, sparse: true })
          .catch(() => undefined),
        ordCol
          .createIndex({ paystackTransactionId: 1 }, { unique: true, sparse: true })
          .catch(() => undefined),
      ]);
    })().catch(err => {
      globalThis.__ishOrderIndexPromise = undefined;
      throw err;
    });
  }
  await globalThis.__ishOrderIndexPromise;
}

async function expireStalePendingOrders(db: Db): Promise<void> {
  const now = Date.now();
  if (
    globalThis.__ishLastOrderExpirySweepAt &&
    now - globalThis.__ishLastOrderExpirySweepAt < EXPIRY_SWEEP_INTERVAL_MS
  ) {
    return;
  }
  globalThis.__ishLastOrderExpirySweepAt = now;

  const paystackCutoffIso = new Date(now - PAYSTACK_ORDER_HOLD_MS).toISOString();
  const bankCutoffIso = new Date(now - BANK_ORDER_HOLD_MS).toISOString();
  const ordCol = db.collection<Order>('orders');
  const staleDocs = await ordCol
    .find(
      {
        paymentStatus: 'pending',
        status: 'pending',
        stockRestored: { $ne: true },
        $or: [
          { paymentMethod: 'Paystack', createdAt: { $lt: paystackCutoffIso } },
          { paymentMethod: 'Bank Transfer', createdAt: { $lt: bankCutoffIso } },
        ],
      },
      { projection: { id: 1 } }
    )
    .limit(30)
    .toArray();

  for (const doc of staleDocs) {
    const expired = await ordCol.findOneAndUpdate(
      {
        id: doc.id,
        paymentStatus: 'pending',
        status: 'pending',
        stockRestored: { $ne: true },
      },
      { $set: { status: 'cancelled', paymentStatus: 'failed', stockRestored: true } },
      { returnDocument: 'after', projection: { _id: 0 } }
    );
    if (expired) {
      await restoreOrderStock(db, expired.items);
    }
  }
}

export async function getProducts(includeInactive = false): Promise<Product[]> {
  const db = await readyDb();
  await expireStalePendingOrders(db).catch(() => undefined);
  const filter = includeInactive ? {} : { active: { $ne: false } };
  return db
    .collection<Product>('products')
    .find(filter, { projection: { _id: 0 } })
    .sort({ createdAt: -1, _id: 1 })
    .toArray();
}

export async function getProductById(id: string): Promise<Product | null> {
  const db = await readyDb();
  return db.collection<Product>('products').findOne({ id }, { projection: { _id: 0 } });
}

export async function addProduct(input: Omit<Product, 'id' | 'createdAt'>): Promise<Product> {
  const db = await readyDb();
  const product: Product = {
    ...input,
    id: `prod-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    features: Array.isArray(input.features) ? input.features : [],
    createdAt: new Date().toISOString(),
  };
  await db.collection<Product>('products').insertOne({ ...product });
  return product;
}

export async function updateProduct(
  id: string,
  updates: Partial<Product>
): Promise<Product | null> {
  const db = await readyDb();
  const cleanUpdates = { ...updates };
  delete (cleanUpdates as Partial<Product> & { id?: string }).id;

  const updated = await db
    .collection<Product>('products')
    .findOneAndUpdate(
      { id },
      { $set: cleanUpdates },
      { returnDocument: 'after', projection: { _id: 0 } }
    );
  return updated ?? null;
}

export async function deleteProduct(id: string): Promise<boolean> {
  const db = await readyDb();
  const res = await db.collection<Product>('products').deleteOne({ id });
  return res.deletedCount > 0;
}

// Orders
export async function getOrders(): Promise<Order[]> {
  const db = await readyDb();
  return db
    .collection<Order>('orders')
    .find({}, { projection: { _id: 0 } })
    .sort({ createdAt: -1 })
    .toArray();
}

const MAX_ORDER_ITEMS = 50;
const MAX_ITEM_QUANTITY = 99;

async function restoreOrderStock(db: Db, items: Order['items']): Promise<void> {
  const prodCol = db.collection<Product>('products');
  for (const item of items) {
    if (!item?.productId || !Number.isFinite(item.quantity) || item.quantity <= 0) continue;
    await prodCol.updateOne(
      { id: item.productId, stock: { $gte: 0 } },
      { $inc: { stock: Math.floor(item.quantity) } }
    );
  }
}

export async function countPendingOrdersByUser(
  userId: string,
  paymentMethod?: 'Paystack' | 'Bank Transfer'
): Promise<number> {
  const db = await readyDb();
  await ensureOrderIndexes(db);
  await expireStalePendingOrders(db).catch(() => undefined);
  return db.collection<Order>('orders').countDocuments({
    userId,
    paymentStatus: 'pending',
    status: 'pending',
    ...(paymentMethod ? { paymentMethod } : {}),
  });
}

export async function createOrder(input: {
  userId?: string;
  keyHint?: string;
  items: { productId: string; quantity: number }[];
  paymentMethod: string;
  paymentStatus?: PaymentStatus;
  paymentReference?: string;
  customerName: string;
  customerEmail: string;
  notes?: string;
}): Promise<{ order?: Order; error?: string }> {
  const db = await readyDb();
  await ensureOrderIndexes(db);
  await expireStalePendingOrders(db).catch(() => undefined);
  if (!input.items || input.items.length === 0) {
    return { error: 'Cart is empty.' };
  }

  // Merge duplicate product lines and enforce safe bounds
  const mergedMap = new Map<string, number>();
  for (const rawItem of input.items) {
    const pid = String(rawItem?.productId || '').trim();
    if (!pid) continue;
    const rawQty = Number(rawItem?.quantity);
    const safeQty = Number.isFinite(rawQty) ? Math.max(1, Math.min(MAX_ITEM_QUANTITY, Math.floor(rawQty))) : 1;
    const prev = mergedMap.get(pid) ?? 0;
    mergedMap.set(pid, Math.min(MAX_ITEM_QUANTITY, prev + safeQty));
    if (mergedMap.size > MAX_ORDER_ITEMS) {
      return { error: `Too many distinct items in one order (max ${MAX_ORDER_ITEMS}).` };
    }
  }

  if (mergedMap.size === 0) {
    return { error: 'Cart is empty.' };
  }

  const prodCol = db.collection<Product>('products');
  const deducted: { productId: string; quantity: number }[] = [];
  const resolvedItems: Order['items'] = [];
  let total = 0;

  const rollbackStock = async () => {
    for (const d of deducted) {
      await prodCol.updateOne({ id: d.productId, stock: { $gte: 0 } }, { $inc: { stock: d.quantity } });
    }
  };

  for (const [productId, qty] of mergedMap.entries()) {
    const prod = await prodCol.findOne(
      { id: productId, active: { $ne: false } },
      { projection: { _id: 0 } }
    );
    if (!prod) {
      await rollbackStock();
      return { error: `Product no longer available (${productId}).` };
    }

    if (prod.stock >= 0) {
      const updatedProd = await prodCol.findOneAndUpdate(
        { id: prod.id, active: { $ne: false }, stock: { $gte: qty } },
        { $inc: { stock: -qty } },
        { returnDocument: 'after' }
      );
      if (!updatedProd) {
        await rollbackStock();
        return { error: `Insufficient stock for "${prod.title}" (${prod.stock} left).` };
      }
      deducted.push({ productId: prod.id, quantity: qty });
    }

    resolvedItems.push({
      productId: prod.id,
      title: prod.title,
      price: prod.price,
      quantity: qty,
      type: prod.type,
    });
    total += prod.price * qty;
  }

  if (!Number.isFinite(total)) {
    await rollbackStock();
    return { error: 'Order total is invalid.' };
  }

  const profile = await getProfile();
  const order: Order = {
    id: `ORD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    ...(input.userId ? { userId: input.userId } : {}),
    ...(input.keyHint ? { keyHint: input.keyHint } : {}),
    items: resolvedItems,
    total: +total.toFixed(2),
    currencySymbol: profile.currencySymbol,
    currencyCode: profile.currencyCode,
    paymentMethod: input.paymentMethod || 'Direct / Invoice',
    ...(input.paymentStatus ? { paymentStatus: input.paymentStatus } : {}),
    ...(input.paymentReference ? { paymentReference: input.paymentReference } : {}),
    customerName: input.customerName.trim().slice(0, 120),
    customerEmail: input.customerEmail.trim().slice(0, 160),
    notes: input.notes?.trim().slice(0, 1000) || '',
    createdAt: new Date().toISOString(),
    status: 'pending',
    stockRestored: false,
  };

  try {
    await db.collection<Order>('orders').insertOne({ ...order });
  } catch (err: unknown) {
    await rollbackStock();
    const mongoErr = err as { code?: number } | null;
    if (mongoErr?.code === 11000) {
      return { error: 'Duplicate payment reference detected. Please retry with a fresh code.' };
    }
    throw err;
  }
  return { order };
}

export async function getOrdersByUserId(userId: string): Promise<Order[]> {
  const db = await readyDb();
  await ensureOrderIndexes(db);
  await expireStalePendingOrders(db).catch(() => undefined);
  return db
    .collection<Order>('orders')
    .find({ userId }, { projection: { _id: 0 } })
    .sort({ createdAt: -1 })
    .toArray();
}

export async function getOrderByPaymentReference(reference: string): Promise<Order | null> {
  const db = await readyDb();
  await ensureOrderIndexes(db);
  const doc = await db
    .collection<Order>('orders')
    .findOne({ paymentReference: reference }, { projection: { _id: 0 } });
  return doc ?? null;
}

export async function markOrderPaidByReference(
  reference: string,
  paystackTransactionId?: string
): Promise<{ order: Order | null; newlyPaid: boolean; error?: string }> {
  const db = await readyDb();
  await ensureOrderIndexes(db);
  const col = db.collection<Order>('orders');
  const now = new Date().toISOString();
  const cleanTxId = paystackTransactionId?.trim() || '';

  // Block Paystack transaction ID replay across two different orders
  if (cleanTxId) {
    const txConflict = await col.findOne(
      { paystackTransactionId: cleanTxId, paymentReference: { $ne: reference } },
      { projection: { id: 1 } }
    );
    if (txConflict) {
      return {
        order: null,
        newlyPaid: false,
        error: 'This Paystack transaction ID was already applied to another order.',
      };
    }
  }

  // Normal path: pending Paystack order whose stock is still reserved
  const updated = await col.findOneAndUpdate(
    {
      paymentReference: reference,
      paymentMethod: 'Paystack',
      paymentStatus: 'pending',
      status: 'pending',
      stockRestored: { $ne: true },
    },
    {
      $set: {
        paymentStatus: 'paid',
        status: 'completed',
        paidAt: now,
        ...(cleanTxId ? { paystackTransactionId: cleanTxId } : {}),
      },
    },
    { returnDocument: 'after', projection: { _id: 0 } }
  );

  if (updated) {
    return { order: updated, newlyPaid: true };
  }

  const existing = await col.findOne({ paymentReference: reference }, { projection: { _id: 0 } });
  if (!existing) {
    return { order: null, newlyPaid: false };
  }
  if (existing.paymentStatus === 'paid') {
    return { order: existing, newlyPaid: false };
  }
  if (existing.paymentMethod !== 'Paystack') {
    return {
      order: null,
      newlyPaid: false,
      error: 'Order was not created for Paystack checkout.',
    };
  }

  // Late verified Paystack payment after expiry released stock: attempt safe stock re-reservation
  const prodCol = db.collection<Product>('products');
  const reDeducted: { productId: string; quantity: number }[] = [];
  let stockReclaimed = true;
  for (const item of existing.items) {
    const prod = await prodCol.findOne({ id: item.productId }, { projection: { _id: 0 } });
    if (!prod) {
      stockReclaimed = false;
      break;
    }
    if (prod.stock >= 0) {
      const ok = await prodCol.findOneAndUpdate(
        { id: prod.id, stock: { $gte: item.quantity } },
        { $inc: { stock: -item.quantity } },
        { returnDocument: 'after' }
      );
      if (!ok) {
        stockReclaimed = false;
        break;
      }
      reDeducted.push({ productId: prod.id, quantity: item.quantity });
    }
  }
  if (!stockReclaimed) {
    for (const d of reDeducted) {
      await prodCol.updateOne({ id: d.productId, stock: { $gte: 0 } }, { $inc: { stock: d.quantity } });
    }
  }

  const lateNote = stockReclaimed
    ? existing.notes || ''
    : `${existing.notes ? `${existing.notes} | ` : ''}[LATE PAYSTACK PAYMENT AFTER EXPIRY — CHECK STOCK / REFUND]`;

  const lateUpdated = await col.findOneAndUpdate(
    { paymentReference: reference, paymentMethod: 'Paystack', paymentStatus: { $ne: 'paid' } },
    {
      $set: {
        paymentStatus: 'paid',
        status: stockReclaimed ? 'completed' : 'pending',
        stockRestored: !stockReclaimed,
        paidAt: now,
        notes: lateNote,
        ...(cleanTxId ? { paystackTransactionId: cleanTxId } : {}),
      },
    },
    { returnDocument: 'after', projection: { _id: 0 } }
  );

  return { order: lateUpdated ?? existing, newlyPaid: Boolean(lateUpdated) };
}

export async function rollbackOrderAndStock(orderId: string): Promise<void> {
  const db = await readyDb();
  const ordCol = db.collection<Order>('orders');
  const prodCol = db.collection<Product>('products');

  const existing = await ordCol.findOne({ id: orderId }, { projection: { _id: 0 } });
  if (!existing) return;

  for (const item of existing.items) {
    await prodCol.updateOne(
      { id: item.productId, stock: { $gte: 0 } },
      { $inc: { stock: item.quantity } }
    );
  }
  await ordCol.deleteOne({ id: orderId });
}

export async function updateOrderStatus(
  id: string,
  status?: OrderStatus,
  paymentStatus?: PaymentStatus
): Promise<Order | null> {
  const db = await readyDb();
  const ordCol = db.collection<Order>('orders');
  const patch: Partial<Order> = {};
  if (status) {
    patch.status = status;
  }
  if (paymentStatus) {
    patch.paymentStatus = paymentStatus;
    if (paymentStatus === 'paid') {
      patch.paidAt = new Date().toISOString();
    }
  }
  if (Object.keys(patch).length === 0) return null;

  const shouldRestoreStock = status === 'cancelled' || paymentStatus === 'failed';
  if (shouldRestoreStock) {
    // Atomically mark stockRestored=true only once to prevent double restoration
    const restored = await ordCol.findOneAndUpdate(
      { id, stockRestored: { $ne: true } },
      { $set: { ...patch, stockRestored: true } },
      { returnDocument: 'after', projection: { _id: 0 } }
    );
    if (restored) {
      await restoreOrderStock(db, restored.items);
      return restored;
    }
  }

  const updated = await ordCol.findOneAndUpdate(
    { id },
    { $set: patch },
    { returnDocument: 'after', projection: { _id: 0 } }
  );
  return updated ?? null;
}

export async function deleteOrder(id: string): Promise<boolean> {
  const db = await readyDb();
  const deleted = await db
    .collection<Order>('orders')
    .findOneAndDelete({ id }, { projection: { _id: 0 } });
  if (!deleted) return false;
  if (deleted.paymentStatus !== 'paid' && !deleted.stockRestored) {
    await restoreOrderStock(db, deleted.items);
  }
  return true;
}

// Contact Messages
export async function getMessages(): Promise<ContactMessage[]> {
  const db = await readyDb();
  return db
    .collection<ContactMessage>('messages')
    .find({}, { projection: { _id: 0 } })
    .sort({ createdAt: -1 })
    .toArray();
}

export async function addMessage(
  input: Omit<ContactMessage, 'id' | 'createdAt' | 'read'>
): Promise<ContactMessage> {
  const db = await readyDb();
  const msg: ContactMessage = {
    ...input,
    id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: new Date().toISOString(),
    read: false,
  };
  await db.collection<ContactMessage>('messages').insertOne({ ...msg });
  return msg;
}

export async function updateMessage(id: string, read: boolean): Promise<ContactMessage | null> {
  const db = await readyDb();
  const updated = await db
    .collection<ContactMessage>('messages')
    .findOneAndUpdate(
      { id },
      { $set: { read } },
      { returnDocument: 'after', projection: { _id: 0 } }
    );
  return updated ?? null;
}

export async function deleteMessage(id: string): Promise<boolean> {
  const db = await readyDb();
  const res = await db.collection<ContactMessage>('messages').deleteOne({ id });
  return res.deletedCount > 0;
}

// Admin Settings
function normalizeSettings(raw?: Partial<AdminSettings>): AdminSettings {
  const defaults = createInitialStore().settings;
  return {
    masterPin: raw?.masterPin || defaults.masterPin,
    sessionSecret: raw?.sessionSecret || defaults.sessionSecret,
    ...(raw?.adminSessionSecret ? { adminSessionSecret: raw.adminSessionSecret } : {}),
    telegram: {
      ...DEFAULT_TELEGRAM_CONFIG,
      ...(raw?.telegram || {}),
    },
    paystack: {
      ...DEFAULT_PAYSTACK_CONFIG,
      ...(raw?.paystack || {}),
    },
    bankTransfer: {
      ...DEFAULT_BANK_TRANSFER_CONFIG,
      ...(raw?.bankTransfer || {}),
    },
    hosting: {
      ...DEFAULT_HOSTING_CONFIG,
      ...(raw?.hosting || {}),
    },
    googleAuth: {
      ...DEFAULT_GOOGLE_AUTH_CONFIG,
      ...(raw?.googleAuth || {}),
      adminEmails: Array.isArray(raw?.googleAuth?.adminEmails)
        ? raw.googleAuth.adminEmails
        : [...DEFAULT_GOOGLE_AUTH_CONFIG.adminEmails],
    },
    hostAgent: {
      ...DEFAULT_HOST_AGENT_CONFIG,
      ...(raw?.hostAgent || {}),
    },
  };
}

export async function getSettings(): Promise<AdminSettings> {
  const db = await readyDb();
  const doc = await db.collection<MetaDoc<AdminSettings>>('site_meta').findOne({ _id: 'settings' });
  if (doc?.value) return normalizeSettings(doc.value);

  const defaults = createInitialStore().settings;
  await db
    .collection<MetaDoc<AdminSettings>>('site_meta')
    .updateOne({ _id: 'settings' }, { $setOnInsert: { value: defaults } }, { upsert: true });
  return defaults;
}

export async function updateSettings(updates: Partial<AdminSettings>): Promise<AdminSettings> {
  const db = await readyDb();
  const current = await getSettings();
  const patchFields: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(updates)) {
    if (val !== undefined) {
      patchFields[`value.${key}`] = val;
    }
  }
  if (Object.keys(patchFields).length === 0) {
    return current;
  }

  const col = db.collection<MetaDoc<AdminSettings>>('site_meta');
  const updated = await col.findOneAndUpdate(
    { _id: 'settings' },
    { $set: patchFields },
    { returnDocument: 'after' }
  );
  return updated?.value ? normalizeSettings(updated.value) : normalizeSettings({ ...current, ...updates });
}

export async function getTelegramConfig(): Promise<TelegramConfig> {
  const settings = await getSettings();
  return {
    ...DEFAULT_TELEGRAM_CONFIG,
    ...(settings.telegram || {}),
  };
}

export async function updateTelegramConfig(
  updates: Partial<TelegramConfig>
): Promise<TelegramConfig> {
  const current = await getTelegramConfig();
  const nextTelegram: TelegramConfig = {
    ...current,
    ...updates,
  };
  await updateSettings({ telegram: nextTelegram });
  return nextTelegram;
}

export async function getStoredPaystackConfig(): Promise<PaystackConfig> {
  const settings = await getSettings();
  return {
    ...DEFAULT_PAYSTACK_CONFIG,
    ...(settings.paystack || {}),
  };
}

export async function getPaystackConfig(): Promise<PaystackConfig> {
  let stored: Partial<PaystackConfig> | null = null;
  try {
    const settings = await getSettings();
    stored = settings.paystack || null;
  } catch {
    stored = null;
  }
  return resolvePaystackConfigWithEnv(stored).config;
}

export async function updatePaystackConfig(
  updates: Partial<PaystackConfig>
): Promise<PaystackConfig> {
  const current = await getStoredPaystackConfig();
  const nextPaystack: PaystackConfig = {
    ...current,
    ...updates,
  };
  await updateSettings({ paystack: nextPaystack });
  return nextPaystack;
}

export async function getStoredBankTransferConfig(): Promise<BankTransferConfig> {
  const settings = await getSettings();
  return {
    ...DEFAULT_BANK_TRANSFER_CONFIG,
    ...(settings.bankTransfer || {}),
  };
}

export async function getBankTransferConfig(): Promise<BankTransferConfig> {
  let stored: Partial<BankTransferConfig> | null = null;
  try {
    const settings = await getSettings();
    stored = settings.bankTransfer || null;
  } catch {
    stored = null;
  }
  return resolveBankTransferConfigWithEnv(stored).config;
}

export async function updateBankTransferConfig(
  updates: Partial<BankTransferConfig>
): Promise<BankTransferConfig> {
  const current = await getStoredBankTransferConfig();
  const nextBankTransfer: BankTransferConfig = {
    ...current,
    ...updates,
  };
  await updateSettings({ bankTransfer: nextBankTransfer });
  return nextBankTransfer;
}

export async function getHostingConfig(): Promise<HostingConfig> {
  const settings = await getSettings();
  return {
    ...DEFAULT_HOSTING_CONFIG,
    ...(settings.hosting || {}),
  };
}

export async function updateHostingConfig(
  updates: Partial<HostingConfig>
): Promise<HostingConfig> {
  const current = await getHostingConfig();
  const nextHosting: HostingConfig = {
    ...current,
    ...updates,
  };
  await updateSettings({ hosting: nextHosting });
  return nextHosting;
}

export async function getStoredHostAgentConfig(): Promise<HostAgentConfig> {
  const settings = await getSettings();
  return {
    ...DEFAULT_HOST_AGENT_CONFIG,
    ...(settings.hostAgent || {}),
  };
}

export async function getHostAgentConfig(): Promise<HostAgentConfig> {
  let stored: Partial<HostAgentConfig> | null = null;
  try {
    const settings = await getSettings();
    stored = settings.hostAgent || null;
  } catch {
    stored = null;
  }
  return resolveHostAgentConfigWithEnv(stored).config;
}

export async function updateHostAgentConfig(
  updates: Partial<HostAgentConfig>
): Promise<HostAgentConfig> {
  const current = await getStoredHostAgentConfig();
  const nextAgent: HostAgentConfig = {
    ...current,
    ...updates,
  };
  await updateSettings({ hostAgent: nextAgent });
  return nextAgent;
}

export async function getGoogleAuthConfig(): Promise<GoogleAuthConfig> {
  let stored: Partial<GoogleAuthConfig> | null = null;
  try {
    const settings = await getSettings();
    stored = settings.googleAuth || null;
  } catch {
    stored = null;
  }
  const envClientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
  const envClientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
  const envAdminEmails = (process.env.ADMIN_GOOGLE_EMAILS || '')
    .split(/[\n,;]+/)
    .map(e => e.trim().toLowerCase())
    .filter(Boolean);

  if (stored && stored.clientId && stored.clientSecret) {
    return {
      ...DEFAULT_GOOGLE_AUTH_CONFIG,
      ...stored,
      adminEmails:
        Array.isArray(stored.adminEmails) && stored.adminEmails.length > 0
          ? stored.adminEmails
          : envAdminEmails,
    };
  }

  if (envClientId && envClientSecret) {
    return {
      enabled: true,
      clientId: envClientId,
      clientSecret: envClientSecret,
      adminEmails:
        Array.isArray(stored?.adminEmails) && stored.adminEmails.length > 0
          ? stored.adminEmails
          : envAdminEmails,
    };
  }

  return {
    ...DEFAULT_GOOGLE_AUTH_CONFIG,
    ...(stored || {}),
    adminEmails: Array.isArray(stored?.adminEmails) ? stored.adminEmails : envAdminEmails,
  };
}

export async function updateGoogleAuthConfig(
  updates: Partial<GoogleAuthConfig>
): Promise<GoogleAuthConfig> {
  const current = await getGoogleAuthConfig();
  const nextGoogle: GoogleAuthConfig = {
    ...current,
    ...updates,
    adminEmails: Array.isArray(updates.adminEmails) ? updates.adminEmails : current.adminEmails,
  };
  await updateSettings({ googleAuth: nextGoogle });
  return nextGoogle;
}

// Image Uploads stored in MongoDB (works locally and on serverless hosts)
interface UploadDoc {
  _id: string;
  contentType: string;
  data: Binary;
  createdAt: string;
}

export async function saveUpload(id: string, contentType: string, buffer: Buffer): Promise<void> {
  const db = await readyDb();
  await db.collection<UploadDoc>('uploads').insertOne({
    _id: id,
    contentType,
    data: new Binary(buffer),
    createdAt: new Date().toISOString(),
  });
}

export async function getUploadById(id: string): Promise<StoredUpload | null> {
  const db = await readyDb();
  const doc = await db.collection<UploadDoc>('uploads').findOne({ _id: id });
  if (!doc) return null;
  const rawBuffer = Buffer.isBuffer(doc.data)
    ? doc.data
    : Buffer.from(doc.data.buffer);
  return {
    id: doc._id,
    contentType: doc.contentType,
    data: rawBuffer,
  };
}

// Persistent Live Chats (Visitor cookie/localStorage identity synced with MongoDB)
const CHAT_ID_PATTERN = /^[a-zA-Z0-9_-]{8,80}$/;

export function sanitizeChatId(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return CHAT_ID_PATTERN.test(trimmed) ? trimmed : null;
}

export function generateChatId(): string {
  return `chat-${crypto.randomUUID()}`;
}

async function chatsCollection(db: Db) {
  const col = db.collection<ChatThread>('chats');
  if (!globalThis.__ishChatIndexPromise) {
    globalThis.__ishChatIndexPromise = col
      .createIndex({ id: 1 }, { unique: true })
      .then(() => undefined)
      .catch(err => {
        globalThis.__ishChatIndexPromise = undefined;
        throw err;
      });
  }
  await globalThis.__ishChatIndexPromise;
  return col;
}

export async function getAllChats(): Promise<ChatThread[]> {
  const db = await readyDb();
  const col = await chatsCollection(db);
  return col.find({}, { projection: { _id: 0 } }).sort({ updatedAt: -1 }).toArray();
}

export async function getChatById(chatId: string): Promise<ChatThread | null> {
  const cleanId = sanitizeChatId(chatId);
  if (!cleanId) return null;
  const db = await readyDb();
  const col = await chatsCollection(db);
  return col.findOne({ id: cleanId }, { projection: { _id: 0 } });
}

export async function sendVisitorChatMessage(input: {
  chatId: string;
  visitorName?: string;
  text: string;
  messageId?: string;
}): Promise<ChatThread> {
  const db = await readyDb();
  const col = await chatsCollection(db);
  const now = new Date().toISOString();
  const cleanName = input.visitorName?.trim().slice(0, 60);
  const cleanText = input.text.trim().slice(0, 2000);
  const msgId = sanitizeChatId(input.messageId) || `cmsg-${crypto.randomUUID()}`;

  const existing = await col.findOne({ id: input.chatId }, { projection: { _id: 0 } });
  const newMsg: ChatMessage = {
    id: msgId,
    sender: 'visitor',
    text: cleanText,
    createdAt: now,
  };

  if (!existing) {
    const thread: ChatThread = {
      id: input.chatId,
      visitorName: cleanName || 'Visitor',
      messages: [newMsg],
      unreadByAdmin: true,
      createdAt: now,
      updatedAt: now,
    };
    await col.insertOne({ ...thread });
    return thread;
  }

  if (existing.messages.some(m => m.id === msgId)) {
    return existing;
  }

  const nextName = cleanName || existing.visitorName || 'Visitor';
  const updated = await col.findOneAndUpdate(
    { id: input.chatId },
    {
      $set: {
        visitorName: nextName,
        unreadByAdmin: true,
        updatedAt: now,
      },
      $push: { messages: newMsg },
    },
    { returnDocument: 'after', projection: { _id: 0 } }
  );

  return (
    updated ?? {
      ...existing,
      visitorName: nextName,
      unreadByAdmin: true,
      updatedAt: now,
      messages: [...existing.messages, newMsg],
    }
  );
}

export async function sendAdminChatReply(
  chatId: string,
  text: string
): Promise<ChatThread | null> {
  const cleanId = sanitizeChatId(chatId);
  if (!cleanId) return null;
  const db = await readyDb();
  const col = await chatsCollection(db);
  const now = new Date().toISOString();
  const newMsg: ChatMessage = {
    id: `cmsg-${crypto.randomUUID()}`,
    sender: 'admin',
    text: text.trim().slice(0, 2000),
    createdAt: now,
  };

  const updated = await col.findOneAndUpdate(
    { id: cleanId },
    {
      $set: {
        unreadByAdmin: false,
        updatedAt: now,
      },
      $push: { messages: newMsg },
    },
    { returnDocument: 'after', projection: { _id: 0 } }
  );
  return updated ?? null;
}

export async function markChatRead(
  chatId: string,
  unreadByAdmin: boolean
): Promise<ChatThread | null> {
  const cleanId = sanitizeChatId(chatId);
  if (!cleanId) return null;
  const db = await readyDb();
  const col = await chatsCollection(db);
  const updated = await col.findOneAndUpdate(
    { id: cleanId },
    { $set: { unreadByAdmin } },
    { returnDocument: 'after', projection: { _id: 0 } }
  );
  return updated ?? null;
}

export async function deleteChatThread(chatId: string): Promise<boolean> {
  const cleanId = sanitizeChatId(chatId);
  if (!cleanId) return false;
  const db = await readyDb();
  const col = await chatsCollection(db);
  const res = await col.deleteOne({ id: cleanId });
  return res.deletedCount > 0;
}

// Managed ZIP Hosting (Users with Unique Access Keys, Stored Sessions, Requests, GridFS)
const HOST_SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 90; // 90 days

async function ensureHostIndexes(db: Db) {
  if (!globalThis.__ishHostIndexV3Promise) {
    globalThis.__ishHostIndexV3Promise = (async () => {
      await db.collection('host_users').dropIndex('email_1').catch(() => undefined);
      // Upgrade legacy non-unique paymentReference_1 index to unique sparse
      await db.collection('host_requests').dropIndex('paymentReference_1').catch(() => undefined);
      await Promise.all([
        db.collection('host_users').createIndex({ id: 1 }, { unique: true }),
        db.collection('host_users').createIndex({ keyHash: 1 }, { unique: true, sparse: true }),
        db.collection('host_users').createIndex({ googleSub: 1 }, { unique: true, sparse: true }),
        db.collection('host_sessions').createIndex({ id: 1 }, { unique: true }),
        db.collection('host_sessions').createIndex({ userId: 1 }),
        db.collection('host_requests').createIndex({ id: 1 }, { unique: true }),
        db.collection('host_requests').createIndex({ userId: 1, updatedAt: -1 }),
        db
          .collection('host_requests')
          .createIndex({ paymentReference: 1 }, { unique: true, sparse: true })
          .catch(() => undefined),
        db
          .collection('host_requests')
          .createIndex({ paystackTransactionId: 1 }, { unique: true, sparse: true })
          .catch(() => undefined),
        db
          .collection('host_upload_chunks')
          .createIndex({ uploadId: 1, chunkIndex: 1 }, { unique: true }),
        db
          .collection('host_upload_chunks')
          .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      ]);
    })().catch(err => {
      globalThis.__ishHostIndexV3Promise = undefined;
      throw err;
    });
  }
  await globalThis.__ishHostIndexV3Promise;
}

function toPublicHostUser(user: HostUser): PublicHostUser {
  const authProvider =
    user.authProvider ||
    (user.googleSub ? (user.keyHash ? 'both' : 'google') : 'access_key');
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    keyHint: user.keyHint || '',
    ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
    authProvider,
    createdAt: user.createdAt,
  };
}

export async function findOrCreateGoogleHostUser(input: {
  googleSub: string;
  email: string;
  name: string;
  avatarUrl?: string;
  linkToUserId?: string;
}): Promise<PublicHostUser> {
  const db = await readyDb();
  await ensureHostIndexes(db);
  const col = db.collection<HostUser>('host_users');
  const cleanEmail = input.email.trim().toLowerCase();
  const cleanName = input.name.trim().slice(0, 80) || cleanEmail.split('@')[0] || 'Client';

  const bySub = await col.findOne({ googleSub: input.googleSub }, { projection: { _id: 0 } });
  if (bySub) {
    const patch: Partial<HostUser> = {
      name: cleanName || bySub.name,
      email: cleanEmail || bySub.email,
      ...(input.avatarUrl ? { avatarUrl: input.avatarUrl } : {}),
      authProvider: bySub.keyHash ? 'both' : 'google',
    };
    const updated = await col.findOneAndUpdate(
      { id: bySub.id },
      { $set: patch },
      { returnDocument: 'after', projection: { _id: 0 } }
    );
    return toPublicHostUser(updated ?? { ...bySub, ...patch });
  }

  if (input.linkToUserId) {
    const existing = await col.findOne(
      { id: input.linkToUserId },
      { projection: { _id: 0 } }
    );
    if (existing && !existing.googleSub) {
      const patch: Partial<HostUser> = {
        googleSub: input.googleSub,
        ...(input.avatarUrl ? { avatarUrl: input.avatarUrl } : {}),
        authProvider: existing.keyHash ? 'both' : 'google',
      };
      const updated = await col.findOneAndUpdate(
        { id: existing.id },
        { $set: patch },
        { returnDocument: 'after', projection: { _id: 0 } }
      );
      return toPublicHostUser(updated ?? { ...existing, ...patch });
    }
  }

  const created: HostUser = {
    id: `huser-${crypto.randomUUID()}`,
    name: cleanName,
    email: cleanEmail,
    googleSub: input.googleSub,
    ...(input.avatarUrl ? { avatarUrl: input.avatarUrl } : {}),
    authProvider: 'google',
    createdAt: new Date().toISOString(),
  };

  try {
    await col.insertOne({ ...created });
  } catch (err: unknown) {
    if (err instanceof Error && err.message.includes('email_1')) {
      await col.dropIndex('email_1').catch(() => undefined);
      await col.insertOne({ ...created });
    } else {
      throw err;
    }
  }
  return toPublicHostUser(created);
}

export async function createKeyHostUser(input: {
  name?: string;
  email: string;
  keyHash: string;
  keyHint: string;
}): Promise<PublicHostUser> {
  const db = await readyDb();
  await ensureHostIndexes(db);
  const col = db.collection<HostUser>('host_users');

  const user: HostUser = {
    id: `huser-${crypto.randomUUID()}`,
    name: input.name?.trim().slice(0, 80) || 'Host Client',
    email: input.email.trim().toLowerCase(),
    keyHash: input.keyHash,
    keyHint: input.keyHint,
    createdAt: new Date().toISOString(),
  };

  try {
    await col.insertOne({ ...user });
  } catch (err: unknown) {
    if (err instanceof Error && err.message.includes('email_1')) {
      await col.dropIndex('email_1').catch(() => undefined);
      await col.insertOne({ ...user });
    } else {
      throw err;
    }
  }
  return toPublicHostUser(user);
}

export async function findHostUserByKeyHash(keyHash: string): Promise<PublicHostUser | null> {
  const db = await readyDb();
  await ensureHostIndexes(db);
  const doc = await db
    .collection<HostUser>('host_users')
    .findOne({ keyHash }, { projection: { _id: 0 } });
  return doc ? toPublicHostUser(doc) : null;
}

async function getHostUserById(userId: string): Promise<PublicHostUser | null> {
  const db = await readyDb();
  await ensureHostIndexes(db);
  const doc = await db
    .collection<HostUser>('host_users')
    .findOne({ id: userId }, { projection: { _id: 0 } });
  return doc ? toPublicHostUser(doc) : null;
}

export async function createHostSession(userId: string): Promise<HostSessionDoc> {
  const db = await readyDb();
  await ensureHostIndexes(db);
  const now = Date.now();
  const session: HostSessionDoc = {
    id: `hsess-${crypto.randomUUID()}`,
    userId,
    createdAt: new Date(now).toISOString(),
    lastUsedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + HOST_SESSION_TTL_MS).toISOString(),
  };
  await db.collection<HostSessionDoc>('host_sessions').insertOne({ ...session });
  return session;
}

export async function getValidHostSession(
  sessionId: string
): Promise<{ session: HostSessionDoc; user: PublicHostUser } | null> {
  const db = await readyDb();
  await ensureHostIndexes(db);
  const sessCol = db.collection<HostSessionDoc>('host_sessions');
  const session = await sessCol.findOne({ id: sessionId }, { projection: { _id: 0 } });
  if (!session) return null;

  const now = Date.now();
  if (new Date(session.expiresAt).getTime() <= now) {
    await sessCol.deleteOne({ id: sessionId });
    return null;
  }

  const user = await getHostUserById(session.userId);
  if (!user) {
    await sessCol.deleteOne({ id: sessionId });
    return null;
  }

  // Sliding renewal when lastUsedAt is over 1 hour old so users stay logged in
  const lastUsedMs = new Date(session.lastUsedAt).getTime();
  if (now - lastUsedMs > 60 * 60 * 1000) {
    const nextIso = new Date(now).toISOString();
    const nextExpiry = new Date(now + HOST_SESSION_TTL_MS).toISOString();
    await sessCol.updateOne(
      { id: sessionId },
      { $set: { lastUsedAt: nextIso, expiresAt: nextExpiry } }
    );
    session.lastUsedAt = nextIso;
    session.expiresAt = nextExpiry;
  }

  return { session, user };
}

export async function deleteHostSession(sessionId: string): Promise<void> {
  const db = await readyDb();
  await ensureHostIndexes(db);
  await db.collection<HostSessionDoc>('host_sessions').deleteOne({ id: sessionId });
}

export async function countPendingHostingByUser(
  userId: string,
  paymentMethod?: 'Paystack' | 'Bank Transfer'
): Promise<number> {
  const db = await readyDb();
  await ensureHostIndexes(db);
  return db.collection<HostingRequest>('host_requests').countDocuments({
    userId,
    paymentStatus: 'pending',
    hostingStatus: 'awaiting_payment',
    ...(paymentMethod ? { paymentMethod } : {}),
  });
}

export async function createHostingRequest(input: {
  user: PublicHostUser;
  projectName: string;
  notes?: string;
  includeRedirect?: boolean;
  redirectTargetUrl?: string;
  engine?: HostEngine;
  runtimeType?: HostRuntimeType;
  stackType?: HostStackType;
  egressMode?: HostEgressMode;
  vpnCountry?: string;
  domainMode?: HostDomainMode;
  poolDomainId?: string;
  customDomain?: string;
  customDomainMethod?: CustomDomainSetupMethod;
  customDomainCfAccountId?: string;
  customDomainCfZoneId?: string;
  customDomainVerified?: boolean;
  customDomainNameservers?: string[];
  customDomainVerifyToken?: string;
  htaccessReport?: HostHtaccessReport;
  paymentMethod?: string;
  transferProof?: string;
  paymentReference: string;
}): Promise<HostingRequest> {
  const db = await readyDb();
  await ensureHostIndexes(db);
  const cfg = await getHostingConfig();
  const now = new Date().toISOString();

  const engine: HostEngine = input.engine === 'onshore' ? 'onshore' : 'offshore';
  const baseAmount =
    engine === 'onshore'
      ? Number(cfg.onshorePrice ?? 25000)
      : Number(cfg.offshorePrice ?? cfg.price ?? 50000);
  const configuredRedirectFee = Number(cfg.redirectFee ?? 15000);
  const configuredVpnFee = Number(cfg.vpnAddonFee ?? 20000);
  const redirectAddon = Boolean(input.includeRedirect);
  const redirectFee = redirectAddon ? Math.max(0, configuredRedirectFee) : 0;
  const runtimeType: HostRuntimeType =
    engine === 'offshore' && input.runtimeType === 'systemd' ? 'systemd' : 'docker';
  const egressMode: HostEgressMode =
    engine === 'offshore' && input.egressMode === 'vpn' && runtimeType === 'docker'
      ? 'vpn'
      : 'direct';
  const vpnFee = egressMode === 'vpn' ? Math.max(0, configuredVpnFee) : 0;

  const domainMode: HostDomainMode =
    input.domainMode === 'pool_domain' || input.domainMode === 'custom_domain'
      ? input.domainMode
      : 'platform_subdomain';

  let domainFee = 0;
  let assignedHostname = '';
  let poolDomainId: string | undefined;

  if (domainMode === 'custom_domain') {
    domainFee = Math.max(0, Number(cfg.customDomainFee ?? 5000));
  } else if (domainMode === 'pool_domain' && input.poolDomainId?.trim()) {
    const poolDoc = await db
      .collection<HostPoolDomain>('host_domain_pool')
      .findOne({ id: input.poolDomainId.trim(), status: 'active' });
    if (poolDoc) {
      poolDomainId = poolDoc.id;
      domainFee = Math.max(0, Number(poolDoc.addonFee ?? cfg.exclusiveDomainFee ?? 15000));
      const slug = input.projectName
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32) || 'app';
      assignedHostname =
        poolDoc.mode === 'exclusive_apex' ? poolDoc.domain : `${slug}.${poolDoc.domain}`;
    }
  } else {
    const base = (cfg.platformSubdomainBase || '0uth.com').trim().toLowerCase();
    const slug = input.projectName
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'app';
    assignedHostname = `${slug}-${crypto.randomBytes(2).toString('hex')}.${base}`;
  }

  const totalAmount = baseAmount + redirectFee + vpnFee + domainFee;

  const req: HostingRequest = {
    id: `HOST-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    userId: input.user.id,
    userName: input.user.name,
    userEmail: input.user.email,
    projectName: input.projectName.trim().slice(0, 120) || 'Hosted Project',
    notes: input.notes?.trim().slice(0, 1000) || '',
    amount: totalAmount,
    currencyCode: cfg.currencyCode || 'NGN',
    currencySymbol: cfg.currencySymbol || '₦',
    redirectAddon,
    redirectFee,
    ...(redirectAddon && input.redirectTargetUrl?.trim()
      ? { redirectTargetUrl: input.redirectTargetUrl.trim().slice(0, 300) }
      : {}),
    engine,
    runtimeType,
    ...(input.stackType ? { stackType: input.stackType } : {}),
    egressMode,
    ...(egressMode === 'vpn' && input.vpnCountry?.trim()
      ? { vpnCountry: input.vpnCountry.trim().slice(0, 60), vpnFee }
      : {}),
    domainMode,
    ...(poolDomainId ? { poolDomainId } : {}),
    ...(assignedHostname ? { assignedHostname } : {}),
    ...(domainFee > 0 ? { domainFee } : {}),
    ...(input.customDomain?.trim()
      ? { customDomain: input.customDomain.trim().toLowerCase().slice(0, 160) }
      : {}),
    ...(input.customDomainMethod ? { customDomainMethod: input.customDomainMethod } : {}),
    ...(input.customDomainCfAccountId?.trim()
      ? { customDomainCfAccountId: input.customDomainCfAccountId.trim().slice(0, 80) }
      : {}),
    ...(input.customDomainCfZoneId?.trim()
      ? { customDomainCfZoneId: input.customDomainCfZoneId.trim().slice(0, 80) }
      : {}),
    ...(input.customDomainVerified !== undefined
      ? { customDomainVerified: Boolean(input.customDomainVerified) }
      : {}),
    ...(Array.isArray(input.customDomainNameservers) && input.customDomainNameservers.length > 0
      ? { customDomainNameservers: input.customDomainNameservers.slice(0, 4) }
      : {}),
    ...(input.customDomainVerifyToken?.trim()
      ? { customDomainVerifyToken: input.customDomainVerifyToken.trim().slice(0, 80) }
      : {}),
    ...(input.htaccessReport ? { htaccessReport: input.htaccessReport } : {}),
    ...(input.paymentMethod ? { paymentMethod: input.paymentMethod.trim().slice(0, 60) } : {}),
    ...(input.transferProof ? { transferProof: input.transferProof.trim().slice(0, 200) } : {}),
    paymentStatus: 'pending',
    paymentReference: input.paymentReference,
    hostingStatus: 'awaiting_payment',
    createdAt: now,
    updatedAt: now,
  };

  await db.collection<HostingRequest>('host_requests').insertOne({ ...req });
  return req;
}

export async function getHostingRequestsByUserId(userId: string): Promise<HostingRequest[]> {
  const db = await readyDb();
  await ensureHostIndexes(db);
  return db
    .collection<HostingRequest>('host_requests')
    .find({ userId }, { projection: { _id: 0 } })
    .sort({ updatedAt: -1 })
    .toArray();
}

export async function getAllHostingRequests(): Promise<HostingRequest[]> {
  const db = await readyDb();
  await ensureHostIndexes(db);
  return db
    .collection<HostingRequest>('host_requests')
    .find({}, { projection: { _id: 0 } })
    .sort({ updatedAt: -1 })
    .toArray();
}

export async function getHostingRequestById(id: string): Promise<HostingRequest | null> {
  const db = await readyDb();
  await ensureHostIndexes(db);
  const doc = await db
    .collection<HostingRequest>('host_requests')
    .findOne({ id }, { projection: { _id: 0 } });
  return doc ?? null;
}

export async function getHostingRequestByPaymentReference(
  reference: string
): Promise<HostingRequest | null> {
  const db = await readyDb();
  await ensureHostIndexes(db);
  const doc = await db
    .collection<HostingRequest>('host_requests')
    .findOne({ paymentReference: reference }, { projection: { _id: 0 } });
  return doc ?? null;
}

export async function markHostingPaidByReference(
  reference: string,
  paystackTransactionId?: string
): Promise<{ request: HostingRequest | null; newlyPaid: boolean; error?: string }> {
  const db = await readyDb();
  await ensureHostIndexes(db);
  const col = db.collection<HostingRequest>('host_requests');
  const now = new Date().toISOString();
  const cleanTxId = paystackTransactionId?.trim() || '';

  // Block Paystack transaction ID replay across two different hosting slots
  if (cleanTxId) {
    const txConflict = await col.findOne(
      { paystackTransactionId: cleanTxId, paymentReference: { $ne: reference } },
      { projection: { id: 1 } }
    );
    if (txConflict) {
      return {
        request: null,
        newlyPaid: false,
        error: 'This Paystack transaction ID was already applied to another hosting request.',
      };
    }
  }

  const updated = await col.findOneAndUpdate(
    {
      paymentReference: reference,
      paymentMethod: 'Paystack',
      paymentStatus: 'pending',
    },
    {
      $set: {
        paymentStatus: 'paid',
        hostingStatus: 'awaiting_upload',
        paidAt: now,
        updatedAt: now,
        ...(cleanTxId ? { paystackTransactionId: cleanTxId } : {}),
      },
    },
    { returnDocument: 'after', projection: { _id: 0 } }
  );

  if (updated) {
    return { request: updated, newlyPaid: true };
  }

  const existing = await col.findOne(
    { paymentReference: reference },
    { projection: { _id: 0 } }
  );
  if (existing && existing.paymentMethod !== 'Paystack' && existing.paymentStatus !== 'paid') {
    return {
      request: null,
      newlyPaid: false,
      error: 'Hosting request was not created for Paystack checkout.',
    };
  }
  return { request: existing ?? null, newlyPaid: false };
}

export async function rollbackHostingRequest(id: string): Promise<void> {
  const db = await readyDb();
  await ensureHostIndexes(db);
  await db.collection<HostingRequest>('host_requests').deleteOne({ id, paymentStatus: { $ne: 'paid' } });
}

export async function attachHostingZipUpload(input: {
  requestId: string;
  userId: string;
  fileBuffer: Buffer;
  fileName: string;
  projectName?: string;
  notes?: string;
}): Promise<{ request?: HostingRequest; error?: string }> {
  const db = await readyDb();
  await ensureHostIndexes(db);
  const col = db.collection<HostingRequest>('host_requests');

  const existing = await col.findOne({ id: input.requestId }, { projection: { _id: 0 } });
  if (!existing || existing.userId !== input.userId) {
    return { error: 'Hosting slot not found.' };
  }

  if (existing.paymentStatus !== 'paid') {
    return { error: 'Please complete payment before uploading your ZIP folder.' };
  }

  if (existing.hostingStatus === 'live') {
    return { error: 'This hosting slot is already live. Create a new paid slot to upload another project.' };
  }

  const bucket = new GridFSBucket(db, { bucketName: 'host_zips' });

  // Clean up previous ZIP file if user re-uploads before going live
  if (existing.zipFileId) {
    try {
      await bucket.delete(new ObjectId(existing.zipFileId));
    } catch {
      // Ignore missing previous GridFS entry
    }
  }

  const safeName = input.fileName.replace(/[^a-zA-Z0-9._-]/g, '_') || 'project.zip';
  const uploadId = await new Promise<string>((resolve, reject) => {
    const stream = bucket.openUploadStream(safeName, {
      metadata: {
        requestId: input.requestId,
        userId: input.userId,
      },
    });
    stream.on('error', reject);
    stream.on('finish', () => resolve(stream.id.toString()));
    stream.end(input.fileBuffer);
  });

  const now = new Date().toISOString();
  const nextProjectName = input.projectName?.trim().slice(0, 120) || existing.projectName;
  const nextNotes =
    typeof input.notes === 'string' ? input.notes.trim().slice(0, 1000) : existing.notes;

  const updated = await col.findOneAndUpdate(
    {
      id: input.requestId,
      userId: input.userId,
      paymentStatus: 'paid',
      hostingStatus: { $ne: 'live' },
    },
    {
      $set: {
        projectName: nextProjectName,
        notes: nextNotes,
        zipFileId: uploadId,
        zipFileName: safeName,
        zipSizeBytes: input.fileBuffer.length,
        hostingStatus: 'submitted',
        uploadedAt: now,
        updatedAt: now,
      },
    },
    { returnDocument: 'after', projection: { _id: 0 } }
  );

  if (!updated) {
    await bucket.delete(new ObjectId(uploadId)).catch(() => undefined);
    return { error: 'Hosting slot is no longer eligible for ZIP upload.' };
  }

  return { request: updated };
}

interface HostUploadChunkDoc {
  uploadId: string;
  requestId: string;
  userId: string;
  chunkIndex: number;
  totalChunks: number;
  data: Binary;
  size: number;
  expiresAt: Date;
}

const MAX_HOST_ZIP_BYTES = 50 * 1024 * 1024;
const MAX_HOST_UPLOAD_CHUNKS = 25;

export async function saveHostingZipChunk(input: {
  uploadId: string;
  requestId: string;
  userId: string;
  chunkIndex: number;
  totalChunks: number;
  chunkBuffer: Buffer;
}): Promise<{ ok: boolean; error?: string }> {
  const db = await readyDb();
  await ensureHostIndexes(db);

  if (
    !Number.isInteger(input.chunkIndex) ||
    !Number.isInteger(input.totalChunks) ||
    input.totalChunks < 1 ||
    input.totalChunks > MAX_HOST_UPLOAD_CHUNKS ||
    input.chunkIndex < 0 ||
    input.chunkIndex >= input.totalChunks
  ) {
    return { ok: false, error: 'Invalid upload chunk metadata.' };
  }

  const existing = await db
    .collection<HostingRequest>('host_requests')
    .findOne({ id: input.requestId }, { projection: { _id: 0 } });
  if (!existing || existing.userId !== input.userId) {
    return { ok: false, error: 'Hosting slot not found.' };
  }
  if (existing.paymentStatus !== 'paid') {
    return { ok: false, error: 'Please complete payment before uploading your ZIP folder.' };
  }
  if (existing.hostingStatus === 'live') {
    return {
      ok: false,
      error: 'This hosting slot is already live. Create a new paid slot to upload another project.',
    };
  }

  if (
    input.chunkIndex === 0 &&
    (input.chunkBuffer.length < 4 ||
      input.chunkBuffer[0] !== 0x50 ||
      input.chunkBuffer[1] !== 0x4b)
  ) {
    return { ok: false, error: 'Uploaded file does not appear to be a valid ZIP archive.' };
  }

  const chunkCol = db.collection<HostUploadChunkDoc>('host_upload_chunks');
  await chunkCol.updateOne(
    { uploadId: input.uploadId, chunkIndex: input.chunkIndex },
    {
      $set: {
        uploadId: input.uploadId,
        requestId: input.requestId,
        userId: input.userId,
        chunkIndex: input.chunkIndex,
        totalChunks: input.totalChunks,
        data: new Binary(input.chunkBuffer),
        size: input.chunkBuffer.length,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    },
    { upsert: true }
  );

  return { ok: true };
}

export async function finalizeHostingZipChunks(input: {
  uploadId: string;
  requestId: string;
  userId: string;
  totalChunks: number;
  fileName: string;
  projectName?: string;
  notes?: string;
}): Promise<{ request?: HostingRequest; error?: string }> {
  const db = await readyDb();
  await ensureHostIndexes(db);
  const col = db.collection<HostingRequest>('host_requests');
  const chunkCol = db.collection<HostUploadChunkDoc>('host_upload_chunks');

  try {
    const existing = await col.findOne({ id: input.requestId }, { projection: { _id: 0 } });
    if (!existing || existing.userId !== input.userId) {
      return { error: 'Hosting slot not found.' };
    }
    if (existing.paymentStatus !== 'paid') {
      return { error: 'Please complete payment before uploading your ZIP folder.' };
    }
    if (existing.hostingStatus === 'live') {
      return {
        error: 'This hosting slot is already live. Create a new paid slot to upload another project.',
      };
    }

    const metaDocs = await chunkCol
      .find(
        { uploadId: input.uploadId, requestId: input.requestId, userId: input.userId },
        { projection: { chunkIndex: 1, size: 1 } }
      )
      .sort({ chunkIndex: 1 })
      .toArray();

    if (metaDocs.length !== input.totalChunks) {
      return { error: 'Upload incomplete — missing one or more chunks. Please retry.' };
    }

    let totalBytes = 0;
    for (let i = 0; i < input.totalChunks; i += 1) {
      if (metaDocs[i]?.chunkIndex !== i) {
        return { error: 'Upload chunk sequence mismatch. Please retry.' };
      }
      totalBytes += Number(metaDocs[i]?.size || 0);
    }

    if (totalBytes <= 0 || totalBytes > MAX_HOST_ZIP_BYTES) {
      return { error: 'ZIP file must be between 1 byte and 50 MB.' };
    }

    const bucket = new GridFSBucket(db, { bucketName: 'host_zips' });
    const safeName = input.fileName.replace(/[^a-zA-Z0-9._-]/g, '_') || 'project.zip';

    // Stream each chunk sequentially into GridFS to keep memory bounded
    const uploadStream = bucket.openUploadStream(safeName, {
      metadata: {
        requestId: input.requestId,
        userId: input.userId,
      },
    });

    const uploadDone = new Promise<string>((resolve, reject) => {
      uploadStream.on('error', reject);
      uploadStream.on('finish', () => resolve(uploadStream.id.toString()));
    });

    for (let i = 0; i < input.totalChunks; i += 1) {
      const chunkDoc = await chunkCol.findOne({
        uploadId: input.uploadId,
        requestId: input.requestId,
        userId: input.userId,
        chunkIndex: i,
      });
      if (!chunkDoc?.data) {
        uploadStream.destroy(new Error('Missing chunk during assembly.'));
        return { error: 'Upload chunk missing during assembly. Please retry.' };
      }
      const buf = Buffer.isBuffer(chunkDoc.data)
        ? chunkDoc.data
        : Buffer.from(chunkDoc.data.buffer);
      if (i === 0 && (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b)) {
        uploadStream.destroy(new Error('Invalid ZIP header.'));
        return { error: 'Uploaded file does not appear to be a valid ZIP archive.' };
      }
      if (!uploadStream.write(buf)) {
        await new Promise<void>(resolve => uploadStream.once('drain', resolve));
      }
    }

    uploadStream.end();
    const gridFsId = await uploadDone;

    // Re-read assembled ZIP from GridFS and run full Zip-Slip / Symlink / Zip-Bomb validation
    const assembled = await readHostingZipBuffer(gridFsId);
    if (!assembled) {
      await bucket.delete(new ObjectId(gridFsId)).catch(() => undefined);
      return { error: 'Could not verify assembled ZIP archive.' };
    }
    const secCheck = validateZipSecurity(assembled);
    if (!secCheck.ok) {
      await bucket.delete(new ObjectId(gridFsId)).catch(() => undefined);
      return { error: secCheck.error || 'ZIP archive failed security validation.' };
    }

    if (existing.zipFileId) {
      try {
        await bucket.delete(new ObjectId(existing.zipFileId));
      } catch {
        // Ignore missing previous GridFS entry
      }
    }

    const now = new Date().toISOString();
    const nextProjectName = input.projectName?.trim().slice(0, 120) || existing.projectName;
    const nextNotes =
      typeof input.notes === 'string' ? input.notes.trim().slice(0, 1000) : existing.notes;

    const updated = await col.findOneAndUpdate(
      {
        id: input.requestId,
        userId: input.userId,
        paymentStatus: 'paid',
        hostingStatus: { $ne: 'live' },
      },
      {
        $set: {
          projectName: nextProjectName,
          notes: nextNotes,
          zipFileId: gridFsId,
          zipFileName: safeName,
          zipSizeBytes: totalBytes,
          hostingStatus: 'submitted',
          uploadedAt: now,
          updatedAt: now,
        },
      },
      { returnDocument: 'after', projection: { _id: 0 } }
    );

    if (!updated) {
      await bucket.delete(new ObjectId(gridFsId)).catch(() => undefined);
      return { error: 'Hosting slot is no longer eligible for ZIP upload.' };
    }
    return { request: updated };
  } finally {
    await chunkCol.deleteMany({ uploadId: input.uploadId }).catch(() => undefined);
  }
}

export async function openHostingZipDownloadStream(
  requestId: string
): Promise<{
  fileName: string;
  sizeBytes?: number;
  stream: ReturnType<GridFSBucket['openDownloadStream']>;
} | null> {
  const db = await readyDb();
  const reqDoc = await getHostingRequestById(requestId);
  if (!reqDoc?.zipFileId) return null;

  const bucket = new GridFSBucket(db, { bucketName: 'host_zips' });
  const fileObjectId = new ObjectId(reqDoc.zipFileId);
  const stream = bucket.openDownloadStream(fileObjectId);

  return {
    fileName: reqDoc.zipFileName || `${reqDoc.id}.zip`,
    sizeBytes: reqDoc.zipSizeBytes,
    stream,
  };
}

export async function updateHostingRequestAdmin(
  requestId: string,
  updates: {
    hostingStatus?: HostingStatus;
    paymentStatus?: PaymentStatus;
    liveUrl?: string;
    adminNotes?: string;
    linkedProjectId?: string;
    buildPlan?: HostBuildPlan;
    deploymentError?: string;
  }
): Promise<HostingRequest | null> {
  const db = await readyDb();
  await ensureHostIndexes(db);
  const col = db.collection<HostingRequest>('host_requests');
  const existing = await getHostingRequestById(requestId);
  if (!existing) return null;

  const patch: Partial<HostingRequest> = {
    updatedAt: new Date().toISOString(),
  };

  if (updates.paymentStatus) {
    patch.paymentStatus = updates.paymentStatus;
    if (updates.paymentStatus === 'paid') {
      patch.paidAt = existing.paidAt || new Date().toISOString();
      if (!updates.hostingStatus && existing.hostingStatus === 'awaiting_payment') {
        patch.hostingStatus = existing.zipFileId ? 'submitted' : 'awaiting_upload';
      }
    }
  }

  if (updates.hostingStatus) {
    patch.hostingStatus = updates.hostingStatus;
  }
  if (typeof updates.liveUrl === 'string') {
    patch.liveUrl = updates.liveUrl.trim();
    if (patch.liveUrl && !updates.hostingStatus) {
      patch.hostingStatus = 'live';
    }
  }
  if (typeof updates.adminNotes === 'string') {
    patch.adminNotes = updates.adminNotes.trim().slice(0, 1000);
  }
  if (typeof updates.linkedProjectId === 'string') {
    patch.linkedProjectId = updates.linkedProjectId.trim().slice(0, 80);
  }
  if (updates.buildPlan) {
    patch.buildPlan = updates.buildPlan;
  }
  if (typeof updates.deploymentError === 'string') {
    patch.deploymentError = updates.deploymentError.slice(0, 600);
  }

  const updated = await col.findOneAndUpdate(
    { id: requestId },
    { $set: patch },
    { returnDocument: 'after', projection: { _id: 0 } }
  );
  return updated ?? null;
}

export async function deleteHostingRequest(requestId: string): Promise<boolean> {
  const db = await readyDb();
  await ensureHostIndexes(db);
  const existing = await getHostingRequestById(requestId);
  if (!existing) return false;

  if (existing.zipFileId) {
    try {
      const bucket = new GridFSBucket(db, { bucketName: 'host_zips' });
      await bucket.delete(new ObjectId(existing.zipFileId));
    } catch {
      // Ignore GridFS delete failure if already removed
    }
  }

  const res = await db.collection<HostingRequest>('host_requests').deleteOne({ id: requestId });
  return res.deletedCount > 0;
}

// ============================================================================
// Ubuntu Multi-Project Hosting Control Plane (Projects, VPN, Domains, Audit)
// ============================================================================

async function ensureHostControlIndexes(db: Db) {
  if (!globalThis.__ishHostControlIndexPromise) {
    globalThis.__ishHostControlIndexPromise = Promise.all([
      db.collection('host_projects').createIndex({ id: 1 }, { unique: true }),
      db.collection('host_projects').createIndex({ slug: 1 }, { unique: true }),
      db.collection('host_projects').createIndex({ internalPort: 1 }),
      db.collection('host_vpn_profiles').createIndex({ id: 1 }, { unique: true }),
      db.collection('host_vpn_profiles').createIndex({ name: 1 }, { unique: true }),
      db.collection('host_domain_routes').createIndex({ id: 1 }, { unique: true }),
      db.collection('host_domain_routes').createIndex({ hostname: 1 }, { unique: true }),
      db.collection('host_audit_events').createIndex({ timestamp: -1 }),
    ])
      .then(() => undefined)
      .catch(err => {
        globalThis.__ishHostControlIndexPromise = undefined;
        throw err;
      });
  }
  await globalThis.__ishHostControlIndexPromise;
}

export async function listHostedProjects(): Promise<HostedProject[]> {
  const db = await readyDb();
  await ensureHostControlIndexes(db);
  return db
    .collection<HostedProject>('host_projects')
    .find({}, { projection: { _id: 0 } })
    .sort({ protectedService: -1, createdAt: -1 })
    .toArray();
}

export async function getHostedProjectById(id: string): Promise<HostedProject | null> {
  const db = await readyDb();
  await ensureHostControlIndexes(db);
  const doc = await db
    .collection<HostedProject>('host_projects')
    .findOne({ id }, { projection: { _id: 0 } });
  return doc ?? null;
}

export async function createHostedProject(input: {
  name: string;
  slug: string;
  runtimeType: HostRuntimeType;
  stackType?: HostStackType;
  sourcePath?: string;
  image?: string;
  containerName?: string;
  systemdUnit?: string;
  internalPort: number;
  bindAddress?: string;
  publicHostname?: string;
  egressMode: HostEgressMode;
  vpnProfile?: string;
  protectedService?: boolean;
  ownerNote?: string;
  linkedRequestId?: string;
}): Promise<{ project?: HostedProject; error?: string }> {
  const db = await readyDb();
  await ensureHostControlIndexes(db);
  const col = db.collection<HostedProject>('host_projects');
  const cleanSlug = input.slug.trim().toLowerCase();

  const isKnownProtected =
    Boolean(input.protectedService) ||
    isProtectedWorkload(cleanSlug) ||
    isProtectedWorkload(input.containerName) ||
    isProtectedWorkload(input.systemdUnit);

  const reservedCheck = isReservedHostPort(input.internalPort);
  if (reservedCheck.reserved && !isKnownProtected) {
    return {
      error: `Port ${input.internalPort} is reserved for existing service (${reservedCheck.service}). Choose a free port.`,
    };
  }

  const [existingSlug, existingPort] = await Promise.all([
    col.findOne({ slug: cleanSlug }, { projection: { id: 1 } }),
    col.findOne({ internalPort: input.internalPort }, { projection: { name: 1 } }),
  ]);

  if (existingSlug) {
    return { error: `A hosted project with slug "${cleanSlug}" already exists.` };
  }
  if (existingPort) {
    return {
      error: `Port ${input.internalPort} is already allocated to "${existingPort.name}".`,
    };
  }

  // Host/systemd projects cannot silently attach to Docker VPN container namespaces
  const egressMode: HostEgressMode =
    input.egressMode === 'vpn' && input.runtimeType === 'docker' ? 'vpn' : 'direct';

  const now = new Date().toISOString();
  const project: HostedProject = {
    id: `hproj-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    name: input.name.trim().slice(0, 100),
    slug: cleanSlug,
    runtimeType: input.runtimeType,
    ...(input.stackType ? { stackType: input.stackType } : {}),
    ...(input.sourcePath?.trim() ? { sourcePath: input.sourcePath.trim().slice(0, 240) } : {}),
    ...(input.image?.trim() ? { image: input.image.trim().slice(0, 160) } : {}),
    ...(input.containerName?.trim()
      ? { containerName: input.containerName.trim().slice(0, 80) }
      : input.runtimeType === 'docker'
        ? { containerName: cleanSlug }
        : {}),
    ...(input.systemdUnit?.trim()
      ? { systemdUnit: input.systemdUnit.trim().slice(0, 80) }
      : input.runtimeType === 'systemd'
        ? { systemdUnit: `${cleanSlug}.service` }
        : {}),
    internalPort: input.internalPort,
    bindAddress: input.bindAddress?.trim() || '127.0.0.1',
    ...(input.publicHostname?.trim()
      ? { publicHostname: input.publicHostname.trim().toLowerCase().slice(0, 160) }
      : {}),
    egressMode,
    ...(egressMode === 'vpn' && input.vpnProfile?.trim()
      ? { vpnProfile: input.vpnProfile.trim().toLowerCase().slice(0, 40) }
      : {}),
    protectedService: isKnownProtected,
    status: 'unknown',
    ...(input.ownerNote?.trim() ? { ownerNote: input.ownerNote.trim().slice(0, 500) } : {}),
    ...(input.linkedRequestId?.trim() ? { linkedRequestId: input.linkedRequestId.trim() } : {}),
    createdAt: now,
    updatedAt: now,
  };

  await col.insertOne({ ...project });
  if (project.linkedRequestId) {
    await updateHostingRequestAdmin(project.linkedRequestId, { linkedProjectId: project.id }).catch(
      () => undefined
    );
  }
  return { project };
}

export async function updateHostedProject(
  id: string,
  updates: Partial<
    Pick<
      HostedProject,
      | 'name'
      | 'sourcePath'
      | 'image'
      | 'containerName'
      | 'systemdUnit'
      | 'internalPort'
      | 'bindAddress'
      | 'publicHostname'
      | 'egressMode'
      | 'vpnProfile'
      | 'status'
      | 'ownerNote'
    >
  >
): Promise<{ project?: HostedProject; error?: string }> {
  const db = await readyDb();
  await ensureHostControlIndexes(db);
  const col = db.collection<HostedProject>('host_projects');
  const existing = await col.findOne({ id }, { projection: { _id: 0 } });
  if (!existing) return { error: 'Project not found.' };

  if (updates.internalPort !== undefined && updates.internalPort !== existing.internalPort) {
    const reserved = isReservedHostPort(updates.internalPort);
    if (reserved.reserved && !existing.protectedService) {
      return {
        error: `Port ${updates.internalPort} is reserved for ${reserved.service}.`,
      };
    }
    const collision = await col.findOne(
      { internalPort: updates.internalPort, id: { $ne: id } },
      { projection: { name: 1 } }
    );
    if (collision) {
      return { error: `Port ${updates.internalPort} is already allocated to "${collision.name}".` };
    }
  }

  const patch: Partial<HostedProject> = {
    ...updates,
    updatedAt: new Date().toISOString(),
  };

  const updated = await col.findOneAndUpdate(
    { id },
    { $set: patch },
    { returnDocument: 'after', projection: { _id: 0 } }
  );
  return updated ? { project: updated } : { error: 'Could not update project.' };
}

export async function deleteHostedProject(
  id: string,
  confirmProtected = false
): Promise<{ ok: boolean; error?: string }> {
  const db = await readyDb();
  await ensureHostControlIndexes(db);
  const col = db.collection<HostedProject>('host_projects');
  const existing = await col.findOne({ id }, { projection: { _id: 0 } });
  if (!existing) return { ok: false, error: 'Project not found.' };

  if (existing.protectedService && !confirmProtected) {
    return {
      ok: false,
      error: `"${existing.name}" is marked as a protected server workload. Explicit confirmation is required to remove it from the registry.`,
    };
  }

  const res = await col.deleteOne({ id });
  return { ok: res.deletedCount > 0 };
}

export async function listVpnProfiles(): Promise<VpnProfileRecord[]> {
  const db = await readyDb();
  await ensureHostControlIndexes(db);
  return db
    .collection<VpnProfileRecord>('host_vpn_profiles')
    .find({}, { projection: { _id: 0 } })
    .sort({ protectedProfile: -1, name: 1 })
    .toArray();
}

export async function upsertVpnProfile(input: {
  name: string;
  region: string;
  image?: string;
  status?: VpnProfileStatus;
  lastKnownExitIp?: string;
  protectedProfile?: boolean;
}): Promise<VpnProfileRecord> {
  const db = await readyDb();
  await ensureHostControlIndexes(db);
  const col = db.collection<VpnProfileRecord>('host_vpn_profiles');
  const cleanName = input.name.trim().toLowerCase();
  const now = new Date().toISOString();
  const isProtected = Boolean(input.protectedProfile) || cleanName === 'italy';

  const existing = await col.findOne({ name: cleanName }, { projection: { _id: 0 } });
  if (existing) {
    const patch: Partial<VpnProfileRecord> = {
      region: input.region.trim().toLowerCase() || existing.region,
      ...(input.image ? { image: input.image } : {}),
      ...(input.status ? { status: input.status } : {}),
      ...(input.lastKnownExitIp !== undefined ? { lastKnownExitIp: input.lastKnownExitIp } : {}),
      protectedProfile: isProtected || existing.protectedProfile,
      lastCheckedAt: now,
      updatedAt: now,
    };
    const updated = await col.findOneAndUpdate(
      { name: cleanName },
      { $set: patch },
      { returnDocument: 'after', projection: { _id: 0 } }
    );
    return updated ?? { ...existing, ...patch };
  }

  const created: VpnProfileRecord = {
    id: `vpn-${cleanName}`,
    name: cleanName,
    containerName: `expressvpn-${cleanName}`,
    image: input.image || 'expressvpn-italy:14.3.1',
    region: input.region.trim().toLowerCase(),
    protectedProfile: isProtected,
    status: input.status || 'unknown',
    ...(input.lastKnownExitIp ? { lastKnownExitIp: input.lastKnownExitIp } : {}),
    lastCheckedAt: now,
    createdAt: now,
    updatedAt: now,
  };
  await col.insertOne({ ...created });
  return created;
}

export async function deleteVpnProfileRecord(
  name: string
): Promise<{ ok: boolean; error?: string; dependentProjects?: string[] }> {
  const db = await readyDb();
  await ensureHostControlIndexes(db);
  const cleanName = name.trim().toLowerCase();

  if (cleanName === 'italy' || isProtectedWorkload(cleanName)) {
    return {
      ok: false,
      error:
        'Profile "italy" (expressvpn-italy) is protected because Mailbox Scanner depends on its network namespace.',
    };
  }

  const dependents = await db
    .collection<HostedProject>('host_projects')
    .find({ egressMode: 'vpn', vpnProfile: cleanName }, { projection: { name: 1 } })
    .toArray();

  if (dependents.length > 0) {
    const names = dependents.map(d => d.name);
    return {
      ok: false,
      error: `Cannot delete VPN profile "${cleanName}" while dependent projects use it: ${names.join(', ')}. Migrate or stop those projects first.`,
      dependentProjects: names,
    };
  }

  await db.collection<VpnProfileRecord>('host_vpn_profiles').deleteOne({ name: cleanName });
  return { ok: true };
}

export async function listDomainRoutes(): Promise<DomainRouteRecord[]> {
  const db = await readyDb();
  await ensureHostControlIndexes(db);
  return db
    .collection<DomainRouteRecord>('host_domain_routes')
    .find({}, { projection: { _id: 0 } })
    .sort({ createdAt: -1 })
    .toArray();
}

export async function createDomainRoute(input: {
  projectId?: string;
  hostname: string;
  internalPort: number;
  notes?: string;
}): Promise<{ route?: DomainRouteRecord; error?: string }> {
  const db = await readyDb();
  await ensureHostControlIndexes(db);
  const col = db.collection<DomainRouteRecord>('host_domain_routes');
  const cleanHost = input.hostname.trim().toLowerCase();

  if (cleanHost === 's.0uth.com') {
    return {
      error: 'Hostname "s.0uth.com" is already bound to the preserved Mailbox Scanner route.',
    };
  }

  const existing = await col.findOne({ hostname: cleanHost }, { projection: { id: 1 } });
  if (existing) {
    return { error: `Domain route for "${cleanHost}" already exists.` };
  }

  const now = new Date().toISOString();
  const route: DomainRouteRecord = {
    id: `dom-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    ...(input.projectId?.trim() ? { projectId: input.projectId.trim() } : {}),
    hostname: cleanHost,
    localOrigin: `http://127.0.0.1:${input.internalPort}`,
    internalPort: input.internalPort,
    routeStatus: 'planned',
    ...(input.notes?.trim() ? { notes: input.notes.trim().slice(0, 300) } : {}),
    createdAt: now,
    updatedAt: now,
  };
  await col.insertOne({ ...route });
  return { route };
}

export async function updateDomainRouteStatus(
  id: string,
  updates: { routeStatus?: DomainRouteStatus; lastHttpStatus?: number; notes?: string }
): Promise<DomainRouteRecord | null> {
  const db = await readyDb();
  await ensureHostControlIndexes(db);
  const now = new Date().toISOString();
  const patch: Partial<DomainRouteRecord> = {
    ...(updates.routeStatus ? { routeStatus: updates.routeStatus } : {}),
    ...(updates.lastHttpStatus !== undefined ? { lastHttpStatus: updates.lastHttpStatus } : {}),
    ...(updates.notes !== undefined ? { notes: updates.notes.trim().slice(0, 300) } : {}),
    lastCheckedAt: now,
    updatedAt: now,
  };
  const updated = await db
    .collection<DomainRouteRecord>('host_domain_routes')
    .findOneAndUpdate({ id }, { $set: patch }, { returnDocument: 'after', projection: { _id: 0 } });
  return updated ?? null;
}

export async function deleteDomainRoute(id: string): Promise<boolean> {
  const db = await readyDb();
  await ensureHostControlIndexes(db);
  const res = await db.collection<DomainRouteRecord>('host_domain_routes').deleteOne({ id });
  return res.deletedCount > 0;
}

export async function appendHostAuditEvent(input: {
  actor?: string;
  action: string;
  targetType: HostAuditEvent['targetType'];
  targetId: string;
  result: HostAuditEvent['result'];
  summary: string;
}): Promise<HostAuditEvent> {
  const db = await readyDb();
  await ensureHostControlIndexes(db);
  const event: HostAuditEvent = {
    id: `haud-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    actor: (input.actor || 'admin').slice(0, 60),
    action: input.action.slice(0, 80),
    targetType: input.targetType,
    targetId: input.targetId.slice(0, 120),
    result: input.result,
    summary: input.summary.slice(0, 400),
    timestamp: new Date().toISOString(),
  };
  await db.collection<HostAuditEvent>('host_audit_events').insertOne({ ...event });
  return event;
}

export async function listHostAuditEvents(limit = 60): Promise<HostAuditEvent[]> {
  const db = await readyDb();
  await ensureHostControlIndexes(db);
  return db
    .collection<HostAuditEvent>('host_audit_events')
    .find({}, { projection: { _id: 0 } })
    .sort({ timestamp: -1 })
    .limit(Math.max(1, Math.min(200, limit)))
    .toArray();
}

export async function listHostPoolDomains(activeOnly = false): Promise<HostPoolDomain[]> {
  const db = await readyDb();
  const filter = activeOnly ? { status: 'active' as HostPoolDomainStatus } : {};
  return db
    .collection<HostPoolDomain>('host_domain_pool')
    .find(filter, { projection: { _id: 0 } })
    .sort({ createdAt: -1 })
    .toArray();
}

export async function updateHostPoolDomainHealth(input: {
  id: string;
  status: HostPoolDomainStatus;
  dnsResolved: boolean;
  httpStatus?: number;
  lastHealthError?: string;
  consecutiveFailures: number;
  lastCheckedAt: string;
}): Promise<{ domain?: HostPoolDomain; flippedInactive: boolean; notifiedUsers: number }> {
  const db = await readyDb();
  const col = db.collection<HostPoolDomain>('host_domain_pool');
  const existing = await col.findOne({ id: input.id }, { projection: { _id: 0 } });
  if (!existing) return { flippedInactive: false, notifiedUsers: 0 };

  const wasActive = existing.status === 'active' || existing.status === 'expiring_soon';
  const nowInactive =
    input.status === 'inactive' || input.status === 'expired' || input.status === 'retired';
  const flippedInactive = wasActive && nowInactive;

  const updated: HostPoolDomain = {
    ...existing,
    status: input.status,
    dnsResolved: input.dnsResolved,
    ...(input.httpStatus !== undefined ? { httpStatus: input.httpStatus } : {}),
    lastHealthError: input.lastHealthError || '',
    consecutiveFailures: input.consecutiveFailures,
    lastCheckedAt: input.lastCheckedAt,
    updatedAt: input.lastCheckedAt,
  };

  await col.updateOne({ id: input.id }, { $set: updated });

  let notifiedUsers = 0;
  if (flippedInactive) {
    notifiedUsers = await notifyUsersForPoolDomainChange(updated);
  }
  return { domain: updated, flippedInactive, notifiedUsers };
}

export async function readHostingZipBuffer(zipFileId: string): Promise<Buffer | null> {
  const opened = await openHostingZipDownloadStream(zipFileId);
  if (!opened) return null;
  const chunks: Buffer[] = [];
  for await (const chunk of opened.stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export async function upsertHostPoolDomain(input: {
  id?: string;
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
}): Promise<{ domain: HostPoolDomain; notifiedUsers: number }> {
  const db = await readyDb();
  const now = new Date().toISOString();
  const cleanDomain = input.domain.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0];
  const id = input.id?.trim() || `hdom-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

  const existing = await db
    .collection<HostPoolDomain>('host_domain_pool')
    .findOne({ $or: [{ id }, { domain: cleanDomain }] }, { projection: { _id: 0 } });

  const finalId = existing?.id || id;

  const doc: HostPoolDomain = {
    ...(existing || {}),
    id: finalId,
    domain: cleanDomain,
    ...(input.cloudflareZoneId?.trim() ? { cloudflareZoneId: input.cloudflareZoneId.trim() } : {}),
    ...(input.cloudflareAccountId?.trim()
      ? { cloudflareAccountId: input.cloudflareAccountId.trim() }
      : {}),
    ...(input.autoRouted !== undefined ? { autoRouted: Boolean(input.autoRouted) } : {}),
    mode: input.mode === 'exclusive_apex' ? 'exclusive_apex' : 'shared_subdomains',
    status: input.status || 'active',
    ...(input.expiresAt?.trim() ? { expiresAt: input.expiresAt.trim() } : {}),
    addonFee: Math.max(0, Number(input.addonFee) || 0),
    ...(input.replacementDomain?.trim()
      ? { replacementDomain: input.replacementDomain.trim().toLowerCase() }
      : {}),
    ...(input.notes?.trim() ? { notes: input.notes.trim().slice(0, 300) } : {}),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };

  await db
    .collection<HostPoolDomain>('host_domain_pool')
    .updateOne({ id: finalId }, { $set: doc }, { upsert: true });

  let notifiedUsers = 0;
  if (
    existing &&
    (doc.status !== existing.status || doc.replacementDomain !== existing.replacementDomain) &&
    (doc.status === 'expiring_soon' ||
      doc.status === 'inactive' ||
      doc.status === 'expired' ||
      doc.status === 'retired')
  ) {
    notifiedUsers = await notifyUsersForPoolDomainChange(doc);
  }

  return { domain: doc, notifiedUsers };
}

export async function deleteHostPoolDomain(id: string): Promise<{ ok: boolean }> {
  const db = await readyDb();
  await db.collection<HostPoolDomain>('host_domain_pool').deleteOne({ id: id.trim() });
  return { ok: true };
}

export async function notifyUsersForPoolDomainChange(domainDoc: HostPoolDomain): Promise<number> {
  const db = await readyDb();
  const affected = await db
    .collection<HostingRequest>('host_requests')
    .find(
      { poolDomainId: domainDoc.id, paymentStatus: 'paid' },
      { projection: { userId: 1, projectName: 1, assignedHostname: 1 } }
    )
    .toArray();

  const seenUsers = new Set<string>();
  const now = new Date().toISOString();
  const notifications: HostUserNotification[] = [];

  for (const req of affected) {
    if (!req.userId || seenUsers.has(req.userId)) continue;
    seenUsers.add(req.userId);
    const kind: HostUserNotification['kind'] = domainDoc.replacementDomain
      ? 'domain_replaced'
      : domainDoc.status === 'expiring_soon'
        ? 'domain_expiring'
        : 'domain_retired';

    const title =
      kind === 'domain_replaced'
        ? `Domain Replaced: ${domainDoc.domain} → ${domainDoc.replacementDomain}`
        : kind === 'domain_expiring'
          ? `Domain Expiring Soon: ${domainDoc.domain}`
          : `Domain Retired: ${domainDoc.domain}`;

    const message = domainDoc.replacementDomain
      ? `Your hosted project "${req.projectName}" on ${domainDoc.domain} is being migrated to ${domainDoc.replacementDomain}.`
      : `The pool domain ${domainDoc.domain} used by "${req.projectName}" is marked as ${domainDoc.status.replace('_', ' ')}. Please update or switch domains in your Host panel.`;

    notifications.push({
      id: `hnot-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      userId: req.userId,
      title,
      message,
      kind,
      read: false,
      relatedDomain: domainDoc.domain,
      ...(domainDoc.replacementDomain ? { replacementDomain: domainDoc.replacementDomain } : {}),
      createdAt: now,
    });
  }

  if (notifications.length > 0) {
    await db.collection<HostUserNotification>('host_user_notifications').insertMany(notifications);
  }
  return notifications.length;
}

export async function listHostUserNotifications(userId: string): Promise<HostUserNotification[]> {
  const db = await readyDb();
  return db
    .collection<HostUserNotification>('host_user_notifications')
    .find({ userId }, { projection: { _id: 0 } })
    .sort({ createdAt: -1 })
    .limit(20)
    .toArray();
}

export async function markHostUserNotificationsRead(userId: string): Promise<void> {
  const db = await readyDb();
  await db
    .collection<HostUserNotification>('host_user_notifications')
    .updateMany({ userId, read: false }, { $set: { read: true } });
}

function toPublicCloudflareAccount(doc: CloudflareAccountRecord): PublicCloudflareAccount {
  const { encryptedToken: _omit, ...pub } = doc;
  void _omit;
  return pub;
}

export async function listCloudflareAccounts(): Promise<PublicCloudflareAccount[]> {
  const db = await readyDb();
  const docs = await db
    .collection<CloudflareAccountRecord>('host_cloudflare_accounts')
    .find({}, { projection: { _id: 0 } })
    .sort({ createdAt: -1 })
    .toArray();
  return docs.map(toPublicCloudflareAccount);
}

export async function getCloudflareAccountSecretById(
  id: string
): Promise<CloudflareAccountRecord | null> {
  const db = await readyDb();
  return db
    .collection<CloudflareAccountRecord>('host_cloudflare_accounts')
    .findOne({ id: id.trim() }, { projection: { _id: 0 } });
}

export async function upsertCloudflareAccount(input: {
  id?: string;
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
}): Promise<PublicCloudflareAccount> {
  const db = await readyDb();
  const now = new Date().toISOString();
  const col = db.collection<CloudflareAccountRecord>('host_cloudflare_accounts');
  const existing = await col.findOne(
    input.id ? { id: input.id.trim() } : { cfAccountId: input.cfAccountId.trim() },
    { projection: { _id: 0 } }
  );

  const id = existing?.id || `cfacct-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const cleanExcluded = Array.isArray(input.excludedDomains)
    ? Array.from(new Set(input.excludedDomains.map(d => d.trim().toLowerCase()).filter(Boolean)))
    : existing?.excludedDomains || [];

  const doc: CloudflareAccountRecord = {
    ...(existing || {}),
    id,
    label: input.label.trim().slice(0, 80) || input.cfAccountName || 'Cloudflare Account',
    cfAccountId: input.cfAccountId.trim(),
    cfAccountName: input.cfAccountName.trim().slice(0, 120),
    encryptedToken: input.encryptedToken,
    tokenHint: input.tokenHint,
    ...(input.tunnelId?.trim() ? { tunnelId: input.tunnelId.trim() } : {}),
    ...(input.tunnelName?.trim() ? { tunnelName: input.tunnelName.trim() } : {}),
    ...(input.isPrimaryHostTunnel !== undefined
      ? { isPrimaryHostTunnel: Boolean(input.isPrimaryHostTunnel) }
      : {}),
    ...(input.connectorContainer?.trim()
      ? { connectorContainer: input.connectorContainer.trim() }
      : {}),
    ...(input.zonesCount !== undefined ? { zonesCount: input.zonesCount } : {}),
    excludedDomains: cleanExcluded,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };

  await col.updateOne({ id }, { $set: doc }, { upsert: true });
  return toPublicCloudflareAccount(doc);
}

export async function setCloudflareExcludedDomain(
  accountId: string,
  domain: string,
  exclude: boolean
): Promise<{ account: PublicCloudflareAccount | null; removedFromPool: boolean }> {
  const db = await readyDb();
  const cleanDomain = domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const col = db.collection<CloudflareAccountRecord>('host_cloudflare_accounts');
  const now = new Date().toISOString();

  const updateOp = exclude
    ? { $addToSet: { excludedDomains: cleanDomain }, $set: { updatedAt: now } }
    : { $pull: { excludedDomains: cleanDomain }, $set: { updatedAt: now } };

  const updated = await col.findOneAndUpdate(
    { id: accountId.trim() },
    updateOp,
    { returnDocument: 'after', projection: { _id: 0 } }
  );

  let removedFromPool = false;
  if (exclude && cleanDomain) {
    const del = await db
      .collection<HostPoolDomain>('host_domain_pool')
      .deleteOne({ domain: cleanDomain });
    removedFromPool = del.deletedCount > 0;
  }

  return {
    account: updated ? toPublicCloudflareAccount(updated) : null,
    removedFromPool,
  };
}

export async function deleteCloudflareAccount(id: string): Promise<{ ok: boolean }> {
  const db = await readyDb();
  await db.collection<CloudflareAccountRecord>('host_cloudflare_accounts').deleteOne({ id: id.trim() });
  return { ok: true };
}

function toPublicUserCloudflareAccount(
  doc: UserCloudflareAccountRecord
): PublicUserCloudflareAccount {
  const { encryptedToken: _omit, ...pub } = doc;
  void _omit;
  return pub;
}

export async function listUserCloudflareAccounts(
  userId: string
): Promise<PublicUserCloudflareAccount[]> {
  const db = await readyDb();
  const docs = await db
    .collection<UserCloudflareAccountRecord>('host_user_cloudflare')
    .find({ userId: userId.trim() }, { projection: { _id: 0 } })
    .sort({ createdAt: -1 })
    .toArray();
  return docs.map(toPublicUserCloudflareAccount);
}

export async function getUserCloudflareAccountSecret(
  userId: string,
  accountId: string
): Promise<UserCloudflareAccountRecord | null> {
  const db = await readyDb();
  return db
    .collection<UserCloudflareAccountRecord>('host_user_cloudflare')
    .findOne({ id: accountId.trim(), userId: userId.trim() }, { projection: { _id: 0 } });
}

export async function upsertUserCloudflareAccount(input: {
  id?: string;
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
}): Promise<PublicUserCloudflareAccount> {
  const db = await readyDb();
  const now = new Date().toISOString();
  const col = db.collection<UserCloudflareAccountRecord>('host_user_cloudflare');
  const existing = await col.findOne(
    input.id
      ? { id: input.id.trim(), userId: input.userId.trim() }
      : { userId: input.userId.trim(), cfAccountId: input.cfAccountId.trim() },
    { projection: { _id: 0 } }
  );

  const id = existing?.id || `ucf-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const doc: UserCloudflareAccountRecord = {
    ...(existing || {}),
    id,
    userId: input.userId.trim(),
    label: input.label.trim().slice(0, 80) || input.cfAccountName || 'My Cloudflare',
    cfAccountId: input.cfAccountId.trim(),
    cfAccountName: input.cfAccountName.trim().slice(0, 120),
    encryptedToken: input.encryptedToken,
    tokenHint: input.tokenHint,
    ...(input.tunnelId?.trim() ? { tunnelId: input.tunnelId.trim() } : {}),
    ...(input.tunnelName?.trim() ? { tunnelName: input.tunnelName.trim() } : {}),
    ...(input.connectorContainer?.trim()
      ? { connectorContainer: input.connectorContainer.trim() }
      : {}),
    ...(input.zonesCount !== undefined ? { zonesCount: input.zonesCount } : {}),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };

  await col.updateOne({ id, userId: doc.userId }, { $set: doc }, { upsert: true });
  return toPublicUserCloudflareAccount(doc);
}

export async function deleteUserCloudflareAccount(
  userId: string,
  accountId: string
): Promise<{ ok: boolean }> {
  const db = await readyDb();
  await db
    .collection<UserCloudflareAccountRecord>('host_user_cloudflare')
    .deleteOne({ id: accountId.trim(), userId: userId.trim() });
  return { ok: true };
}

export async function listUserCustomDomains(userId: string): Promise<UserCustomDomainRecord[]> {
  const db = await readyDb();
  return db
    .collection<UserCustomDomainRecord>('host_user_custom_domains')
    .find({ userId: userId.trim() }, { projection: { _id: 0 } })
    .sort({ verified: -1, updatedAt: -1 })
    .toArray();
}

export async function upsertUserCustomDomain(input: {
  userId: string;
  domain: string;
  method: CustomDomainSetupMethod;
  cfAccountId?: string;
  cfZoneId?: string;
  nameservers?: string[];
  verifyToken?: string;
  verified: boolean;
}): Promise<UserCustomDomainRecord> {
  const db = await readyDb();
  const now = new Date().toISOString();
  const cleanDomain = input.domain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/\.$/, '');
  const col = db.collection<UserCustomDomainRecord>('host_user_custom_domains');
  const existing = await col.findOne(
    { userId: input.userId.trim(), domain: cleanDomain },
    { projection: { _id: 0 } }
  );

  const id = existing?.id || `udom-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const doc: UserCustomDomainRecord = {
    ...(existing || {}),
    id,
    userId: input.userId.trim(),
    domain: cleanDomain,
    method: input.method,
    ...(input.cfAccountId?.trim() ? { cfAccountId: input.cfAccountId.trim() } : {}),
    ...(input.cfZoneId?.trim() ? { cfZoneId: input.cfZoneId.trim() } : {}),
    ...(Array.isArray(input.nameservers) && input.nameservers.length > 0
      ? { nameservers: input.nameservers.slice(0, 4) }
      : {}),
    ...(input.verifyToken?.trim() ? { verifyToken: input.verifyToken.trim() } : {}),
    verified: Boolean(input.verified),
    ...(input.verified ? { verifiedAt: existing?.verifiedAt || now } : {}),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };

  await col.updateOne(
    { userId: doc.userId, domain: doc.domain },
    { $set: doc },
    { upsert: true }
  );
  return doc;
}

export async function deleteUserCustomDomain(
  userId: string,
  domainId: string
): Promise<{ ok: boolean }> {
  const db = await readyDb();
  await db
    .collection<UserCustomDomainRecord>('host_user_custom_domains')
    .deleteOne({ id: domainId.trim(), userId: userId.trim() });
  return { ok: true };
}

export async function listAdminDeployedApps(): Promise<AdminDeployedApp[]> {
  const db = await readyDb();
  return db
    .collection<AdminDeployedApp>('admin_deployed_apps')
    .find({}, { projection: { _id: 0 } })
    .sort({ updatedAt: -1 })
    .toArray();
}

export async function getAdminDeployedAppById(id: string): Promise<AdminDeployedApp | null> {
  const db = await readyDb();
  return db
    .collection<AdminDeployedApp>('admin_deployed_apps')
    .findOne({ id: id.trim() }, { projection: { _id: 0 } });
}

export async function upsertAdminDeployedApp(input: {
  id?: string;
  name: string;
  slug: string;
  containerName: string;
  hostname?: string;
  url?: string;
  internalPort?: number | null;
  egressMode?: 'direct' | 'vpn';
  vpnProfile?: string;
  envCount?: number;
  envKeys?: string[];
  buildPlan?: HostBuildPlan;
}): Promise<AdminDeployedApp> {
  const db = await readyDb();
  const now = new Date().toISOString();
  const col = db.collection<AdminDeployedApp>('admin_deployed_apps');
  const existing = await col.findOne(
    input.id ? { id: input.id.trim() } : { slug: input.slug.trim().toLowerCase() },
    { projection: { _id: 0 } }
  );

  const id = existing?.id || `aapp-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const doc: AdminDeployedApp = {
    ...(existing || {}),
    id,
    name: input.name.trim().slice(0, 80) || input.slug,
    slug: input.slug.trim().toLowerCase(),
    containerName: input.containerName.trim(),
    ...(input.hostname?.trim() ? { hostname: input.hostname.trim().toLowerCase() } : {}),
    ...(input.url?.trim() ? { url: input.url.trim() } : {}),
    ...(input.internalPort !== undefined ? { internalPort: input.internalPort } : {}),
    egressMode: input.egressMode === 'vpn' ? 'vpn' : 'direct',
    ...(input.vpnProfile?.trim() ? { vpnProfile: input.vpnProfile.trim().toLowerCase() } : {}),
    ...(typeof input.envCount === 'number' ? { envCount: input.envCount } : {}),
    ...(Array.isArray(input.envKeys) ? { envKeys: input.envKeys } : {}),
    ...(input.buildPlan ? { buildPlan: input.buildPlan } : {}),
    lastDeployedAt: now,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };

  await col.updateOne({ id }, { $set: doc }, { upsert: true });
  return doc;
}

export async function updateAdminDeployedAppEnvMeta(
  id: string,
  envCount: number,
  envKeys: string[]
): Promise<void> {
  const db = await readyDb();
  await db.collection<AdminDeployedApp>('admin_deployed_apps').updateOne(
    { id: id.trim() },
    { $set: { envCount, envKeys, updatedAt: new Date().toISOString() } }
  );
}

export async function deleteAdminDeployedApp(id: string): Promise<{ ok: boolean }> {
  const db = await readyDb();
  await db.collection<AdminDeployedApp>('admin_deployed_apps').deleteOne({ id: id.trim() });
  return { ok: true };
}

export async function updateHostingRequestCustomDomain(
  userId: string,
  requestId: string,
  updates: Partial<
    Pick<
      HostingRequest,
      | 'customDomain'
      | 'customDomainMethod'
      | 'customDomainCfAccountId'
      | 'customDomainCfZoneId'
      | 'customDomainVerified'
      | 'customDomainNameservers'
      | 'customDomainVerifyToken'
      | 'liveUrl'
    >
  >
): Promise<HostingRequest | null> {
  const db = await readyDb();
  const now = new Date().toISOString();
  return db.collection<HostingRequest>('host_requests').findOneAndUpdate(
    { id: requestId.trim(), userId: userId.trim() },
    { $set: { ...updates, updatedAt: now } },
    { returnDocument: 'after', projection: { _id: 0 } }
  );
}

// ============================================================================
// Public Donations (Paystack + Bank Transfer)
// ============================================================================
let donationIndexPromise: Promise<void> | undefined;

async function ensureDonationIndexes(db: Db): Promise<void> {
  if (!donationIndexPromise) {
    donationIndexPromise = (async () => {
      const col = db.collection<Donation>('donations');
      await Promise.all([
        col.createIndex({ id: 1 }, { unique: true }),
        col.createIndex({ paymentReference: 1 }, { unique: true }),
        col.createIndex({ paymentStatus: 1, createdAt: -1 }),
      ]);
    })().catch(() => {
      donationIndexPromise = undefined;
    });
  }
  await donationIndexPromise;
}

export async function createDonation(input: {
  donorName: string;
  donorEmail: string;
  anonymous: boolean;
  message: string;
  amount: number;
  currencyCode: string;
  currencySymbol: string;
  paymentMethod: 'Paystack' | 'Bank Transfer';
  paymentReference: string;
}): Promise<Donation> {
  const db = await readyDb();
  await ensureDonationIndexes(db);
  const now = new Date().toISOString();
  const doc: Donation = {
    id: `DON-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    donorName: input.donorName.trim().slice(0, 80) || 'Supporter',
    donorEmail: input.donorEmail.trim().toLowerCase().slice(0, 120),
    anonymous: Boolean(input.anonymous),
    message: input.message.trim().slice(0, 280),
    amount: Math.round(input.amount * 100) / 100,
    currencyCode: (input.currencyCode || 'USD').trim().toUpperCase(),
    currencySymbol: (input.currencySymbol || '$').trim(),
    paymentMethod: input.paymentMethod,
    paymentStatus: 'pending',
    paymentReference: input.paymentReference.trim(),
    createdAt: now,
  };
  await db.collection<Donation>('donations').insertOne(doc);
  return doc;
}

export async function getDonationByReference(reference: string): Promise<Donation | null> {
  const db = await readyDb();
  await ensureDonationIndexes(db);
  return db
    .collection<Donation>('donations')
    .findOne({ paymentReference: reference.trim() }, { projection: { _id: 0 } });
}

export async function markDonationPaidByReference(
  reference: string,
  paystackTransactionId?: string
): Promise<{ donation: Donation | null; newlyPaid: boolean; error?: string }> {
  const db = await readyDb();
  await ensureDonationIndexes(db);
  const col = db.collection<Donation>('donations');
  const now = new Date().toISOString();
  const cleanTxId = paystackTransactionId?.trim() || '';

  if (cleanTxId) {
    const conflict = await col.findOne(
      { paystackTransactionId: cleanTxId, paymentReference: { $ne: reference.trim() } },
      { projection: { id: 1 } }
    );
    if (conflict) {
      return {
        donation: null,
        newlyPaid: false,
        error: 'This Paystack transaction ID was already recorded for another donation.',
      };
    }
  }

  const updated = await col.findOneAndUpdate(
    {
      paymentReference: reference.trim(),
      paymentMethod: 'Paystack',
      paymentStatus: 'pending',
    },
    {
      $set: {
        paymentStatus: 'paid',
        paidAt: now,
        ...(cleanTxId ? { paystackTransactionId: cleanTxId } : {}),
      },
    },
    { returnDocument: 'after', projection: { _id: 0 } }
  );

  if (updated) {
    return { donation: updated, newlyPaid: true };
  }

  const existing = await col.findOne(
    { paymentReference: reference.trim() },
    { projection: { _id: 0 } }
  );
  return { donation: existing, newlyPaid: false };
}

export async function listRecentPublicDonations(limit = 10): Promise<{
  donations: PublicDonation[];
  totalSupporters: number;
  monthlyRaised: number;
}> {
  const db = await readyDb();
  await ensureDonationIndexes(db);
  const col = db.collection<Donation>('donations');
  const safeLimit = Math.max(1, Math.min(30, Math.floor(limit)));
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  const monthStartIso = monthStart.toISOString();

  const [rows, totalSupporters, monthRows] = await Promise.all([
    col
      .find({ paymentStatus: 'paid' }, { projection: { _id: 0 } })
      .sort({ paidAt: -1, createdAt: -1 })
      .limit(safeLimit)
      .toArray(),
    col.countDocuments({ paymentStatus: 'paid' }),
    col
      .find(
        {
          paymentStatus: 'paid',
          $or: [{ paidAt: { $gte: monthStartIso } }, { createdAt: { $gte: monthStartIso } }],
        },
        { projection: { _id: 0, amount: 1 } }
      )
      .toArray(),
  ]);

  const monthlyRaised = Math.round(
    monthRows.reduce((sum, item) => sum + (Number.isFinite(item.amount) ? item.amount : 0), 0) * 100
  ) / 100;

  const donations: PublicDonation[] = rows.map(d => ({
    id: d.id,
    displayName: d.anonymous ? 'Anonymous Supporter' : d.donorName || 'Supporter',
    anonymous: Boolean(d.anonymous),
    message: d.message || '',
    amount: d.amount,
    currencyCode: d.currencyCode,
    currencySymbol: d.currencySymbol,
    paidAt: d.paidAt,
    createdAt: d.createdAt,
  }));

  return { donations, totalSupporters, monthlyRaised };
}
