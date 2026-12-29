/**
 * A worker signed in on their own approved phone.
 *
 * The phone holds a slim copy of the shop, made by the cloud from an
 * allow-list (supabase/migrations/20261011232226_staff_sign_in.sql): the
 * price list without costs, customers without spending or debt, this
 * worker's own record without PIN or salary. Sales, expenses, balances,
 * other workers and everything of the owner's never reach it.
 *
 * The copy is kept under its own name - STAFF-<Store ID> - so it can never be
 * mistaken for, or overwrite, a real shop on the same phone. It is marked
 * `staffDevice`, which keeps it out of the shop list and the store switcher,
 * hides Switch Role, and stops it ever being sent to the cloud as a whole
 * shop: what a worker does travels as single records, through doors that
 * check who they are.
 *
 * Signing in needs the worker's PIN every time. Online, the cloud checks it
 * and gives a pass for 24 hours. Offline, the phone checks it against a
 * scrambled copy it kept at the last online sign-in - for 24 hours after
 * that, and no longer, so a revoked phone is shut out at its next check.
 */

import type { Sale, StoreData, UndoReason } from '@/types/store';
import { DEFAULT_MANAGER_SETTINGS } from '@/types/store';
import { rpcAheadOfTypes, supabase } from '@/integrations/supabase/client';
import { deviceKey, readJoin, writeJoin, type JoinRecord } from '@/lib/staff-join';
import { laundryPaymentsTakenHere, type PaymentTakenHere } from '@/lib/laundry-money';
import { saveWorkerLockTimer } from '@/lib/store-session';
import { unsentCustomerEdits, writeCustomerEdits } from '@/lib/worker-customer-edits';
import { getServicePricingLabel, getStoredServicePricing } from '@/lib/service-pricing';
import { shopStorage } from '@/lib/shop-storage';
import { getLocalLaundryRecords, laundryLocalStorageKey, type LocalLaundryRecord } from '@/lib/laundry-offline';

const SESSION_KEY = 'storeflow_staff_session';
export const OFFLINE_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface Worker {
  id: string;
  name: string;
  role: string;
  permissions?: Record<string, boolean>;
}

export interface WorkerSession {
  token: string;
  expiresAt: string;
  /** The last time the cloud said yes to this worker on this phone. */
  lastOnlineAt: string;
  /** SHA-256 of this phone's key and the PIN - never the PIN itself. */
  pinHash: string;
  worker: Worker;
  storeRef: string;
}

export type SignInResult =
  | { ok: true; store: StoreData; worker: Worker; offline: boolean }
  | { ok: false; error: string };

/** The worker copy's own name on this phone. */
export const workerAccessCode = (storeRef: string) => `STAFF-${storeRef}`;

/** A worker copy's name on this phone, from the code alone. */
export const isWorkerCode = (code: string | null | undefined) => /^STAFF-/i.test(String(code || ''));

export function isWorkerCopy(store: Pick<StoreData, 'staffDevice'> | null | undefined): boolean {
  return !!store?.staffDevice;
}

export function readWorkerSession(): WorkerSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) as WorkerSession : null;
  } catch {
    return null;
  }
}

function writeWorkerSession(session: WorkerSession | null): void {
  try {
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_KEY);
  } catch { /* private mode */ }
}

async function pinHash(pin: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${deviceKey()}:${pin}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

/** Lists kept by id: what the cloud has wins, what only this phone has stays. */
const UNION_BY_ID = ['customers', 'pieceWork', 'staffExpenseRequests'] as const;

function unionById<T extends { id?: string }>(local: T[] | undefined, cloud: T[] | undefined): T[] {
  const fromCloud = cloud || [];
  const ids = new Set(fromCloud.map(item => item.id));
  return [...fromCloud, ...(local || []).filter(item => !ids.has(item.id))];
}

/**
 * The worker copy, from the cloud's slim view.
 *
 * Laid over what the phone already has, so work recorded here and not yet
 * sent - a customer added, an expense waiting - is not lost when the copy is
 * refreshed. Anything the view does not carry is never put back in from
 * elsewhere: the copy starts empty of money and stays that way.
 */
export function workerStoreFromView(
  view: Record<string, any>,
  record: Pick<JoinRecord, 'requestId' | 'staffId'>,
  storeRef: string,
  existing?: StoreData | null,
): StoreData {
  const accessCode = workerAccessCode(storeRef);
  const base: StoreData = existing && existing.accessCode === accessCode ? existing : {
    storeName: view.storeName || 'Shop',
    accessCode,
    products: [],
    sales: [],
    restocks: [],
    expenses: [],
    investments: [],
    createdAt: view.createdAt || new Date().toISOString(),
    simpleOnboarding: { complete: true },
  } as StoreData;

  const next: StoreData = {
    ...base,
    ...view,
    accessCode,
    // The shop's real, public Store ID - left empty, loading a shop invents
    // one. It never makes the copy a cloud shop: staffDevice stops saveStore
    // and the sync queue from ever sending it up as the shop.
    storeId: storeRef,
    staffDevice: { requestId: record.requestId, storeRef, staffId: record.staffId },
    profile: { location: '', phone: '', email: '', ...(view.profile || {}) },
    managerSettings: {
      ...DEFAULT_MANAGER_SETTINGS,
      ...(view.managerSettings || {}),
      multiDeviceSync: false,
      autoBackupsEnabled: false,
    },
  } as StoreData;
  for (const key of UNION_BY_ID) {
    (next as any)[key] = unionById((base as any)[key], view[key]);
  }
  // A fix the cloud has not taken yet stays on screen until it has.
  const edits = new Map(unsentCustomerEdits(accessCode).map(edit => [edit.id, edit]));
  if (edits.size) next.customers = (next.customers || []).map(customer => {
    const edit = edits.get(customer.id);
    return edit ? { ...customer, name: edit.name, phone: edit.phone, address: edit.address || undefined } : customer;
  });
  if (Array.isArray(view.ironingClaims) && Array.isArray(view.pieceWork)) {
    const sent = readSent(accessCode);
    const confirmed = new Set(view.pieceWork.map((entry: { id?: string }) => entry.id));
    next.pieceWork = next.pieceWork?.filter(entry => entry.task !== 'ironing' || !sent.has(entry.id) || confirmed.has(entry.id));
  }
  // A manager's service the cloud has not taken yet stays, with its item
  // prices, until it has - or the refresh would take it away again.
  const role = (view.staffMembers || []).find((m: { id?: string }) => m?.id === record.staffId)?.role;
  if (existing && existing.accessCode === accessCode && role === 'manager') {
    for (const service of servicesNotYetSent(existing)) {
      const products = next.products || [];
      const at = products.findIndex(p => String(p.id) === String(service.id));
      next.products = at >= 0 ? products.map((p, i) => i === at ? service : p) : [...products, service];
      const row = (existing as any).laundryPricing?.matrix?.[String(service.id)];
      if (row && typeof row === 'object') {
        const pricing = (next as any).laundryPricing || (existing as any).laundryPricing || { version: 1 };
        (next as any).laundryPricing = { ...pricing, matrix: { ...(pricing.matrix || {}), [String(service.id)]: row } };
      }
    }
  }
  // The cloud leaves spending and debt out of a worker's copy; the screens
  // still expect the numbers to be there, so they read as nothing.
  next.customers = (next.customers || []).map(customer => ({
    totalPurchases: 0, outstandingDebt: 0, purchaseHistory: [], loyaltyPoints: 0, visitsCount: 0, ...customer,
  }));
  return next;
}

/* ── what a worker's phone sends ────────────────────────────────────────── */

const sentKey = (code: string) => `storeflow_staff_sent_${code}`;
const recoveryKey = (code: string, staffId: string) => `storeflow_staff_recovery_${code}_${staffId}`;
export const STAFF_UPLOAD_CHANGED = 'storeflow:staff-upload-changed';

function readSent(code: string): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(sentKey(code)) || '[]')); } catch { return new Set(); }
}

function writeSent(code: string, ids: Set<string>): void {
  try { localStorage.setItem(sentKey(code), JSON.stringify([...ids])); } catch { /* Retry by ID if storage is full. */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(STAFF_UPLOAD_CHANGED));
}

/** Everything the cloud's copy already holds counts as sent. */
export function markViewAsSent(code: string, view: Record<string, any>): void {
  const sent = readSent(code);
  for (const key of UNION_BY_ID) for (const item of (view[key] || []) as { id?: string }[]) if (item?.id) sent.add(item.id);
  writeSent(code, sent);
  // Services are told apart by what they say, not only by id: an edit is news.
  const seen: Record<string, string> = {};
  for (const product of (view.products || []) as StoreData['products']) {
    if (product?.isService) seen[String(product.id)] = serviceFingerprint(serviceForCloud(product, view));
  }
  writeSeenServices(code, seen);
}

/* ── services a manager adds or changes on their own phone ──────────────── */

const seenServicesKey = (code: string) => `storeflow_staff_services_seen_${code}`;

/** Each service as the cloud last had it. Null until the first refresh. */
function readSeenServices(code: string): Record<string, string> | null {
  try {
    const raw = localStorage.getItem(seenServicesKey(code));
    return raw ? JSON.parse(raw) as Record<string, string> : null;
  } catch { return null; }
}

function writeSeenServices(code: string, seen: Record<string, string>): void {
  try { localStorage.setItem(seenServicesKey(code), JSON.stringify(seen)); } catch { /* private mode */ }
}

export interface ServiceForCloud {
  id: string;
  name: string;
  description: string;
  sellingPrice: number;
  unit?: string;
  unitLabel: string;
  turnaround: string;
  servicePricing: string;
  serviceWorkflow: Record<string, unknown>;
  discontinued: boolean;
  /** A laundry's price for each item, for this service. */
  garmentPrices?: Record<string, number>;
}

/**
 * A service as staff_save_services takes it: what a manager may change, and
 * nothing of stock. The same shape for the phone's copy and the cloud's, so
 * comparing the two says whether there is anything to send.
 */
export function serviceForCloud(product: StoreData['products'][number], shop: object): ServiceForCloud {
  const pricing = getStoredServicePricing(product);
  const flow = ((product as any).serviceWorkflow || {}) as Record<string, unknown>;
  const duration = Number(flow.durationMinutes);
  const row = (shop as any)?.laundryPricing?.matrix?.[String(product.id)];
  return {
    id: String(product.id),
    name: String(product.name || '').trim(),
    description: String(product.description || '').trim(),
    sellingPrice: Math.round((Number(product.sellingPrice) || 0) * 100) / 100,
    unit: product.unit || undefined,
    unitLabel: getServicePricingLabel(pricing).unitLabel,
    turnaround: String(product.turnaround || '').trim(),
    servicePricing: pricing,
    serviceWorkflow: {
      mode: ['job', 'session', 'appointment'].includes(String(flow.mode)) ? flow.mode : 'job',
      requiresStart: flow.requiresStart !== false,
      timer: flow.timer === true,
      allowPause: flow.allowPause === true,
      allowAddTime: flow.allowAddTime === true,
      ...(duration >= 1 && duration <= 1440 ? { durationMinutes: Math.round(duration) } : {}),
    },
    discontinued: product.discontinued === true,
    ...(row && typeof row === 'object' ? { garmentPrices: row as Record<string, number> } : {}),
  };
}

/** The same service gives the same text, whatever order its keys came in. */
function serviceFingerprint(service: ServiceForCloud): string {
  const sorted = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sorted);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.keys(value as object).sort()
        .filter(key => (value as any)[key] !== undefined).map(key => [key, sorted((value as any)[key])]));
    }
    return value;
  };
  return JSON.stringify(sorted(service));
}

/** This phone's services that differ from the cloud's last copy, or that it has never had. */
function servicesNotYetSent(store: StoreData): StoreData['products'] {
  const seen = readSeenServices(store.accessCode);
  // Before this phone has ever been told the cloud's services there is
  // nothing to compare with - and sending the lot would write old copies
  // over the owner's newer ones.
  if (!seen) return [];
  return (store.products || []).filter(product =>
    product.isService && seen[String(product.id)] !== serviceFingerprint(serviceForCloud(product, store)));
}

/**
 * The services a manager added or changed here, for the cloud's door. Only a
 * manager's: nobody else may open Services, and the cloud would say no.
 */
export function unsentServices(store: StoreData): ServiceForCloud[] {
  if (readWorkerSession()?.worker?.role !== 'manager') return [];
  return servicesNotYetSent(store).slice(0, 50).map(product => serviceForCloud(product, store));
}

export interface Unsent {
  customers: Record<string, unknown>[];
  expenseRequests: Record<string, unknown>[];
  pieceWork: Record<string, unknown>[];
}

/**
 * What this phone recorded that the cloud has not got: new customers, this
 * worker's expenses, this worker's piece work. Only those - the cloud's door
 * takes nothing else, and decides for itself what to keep of these.
 */
export function unsentRecords(store: StoreData): Unsent {
  const sent = readSent(store.accessCode);
  const me = store.staffDevice?.staffId;
  const fresh = <T extends { id?: string }>(items: T[] | undefined) => (items || []).filter(item => item.id && !sent.has(item.id));
  return {
    customers: fresh(store.customers).map(c => ({ id: c.id, name: c.name, phone: c.phone, address: c.address })),
    expenseRequests: fresh(store.staffExpenseRequests).filter(r => r.recordedBy?.staffId === me).map(r => ({
      id: r.id, amount: r.amount, category: r.category, note: r.note, date: r.date, paidFrom: r.paidFrom,
    })),
    pieceWork: fresh(store.pieceWork).filter(w => w.workerId === me).map(w => ({
      id: w.id, clientRef: w.clientRef, tagCode: w.tagCode, customerName: w.customerName,
      task: w.task, garmentType: w.garmentType, quantity: w.quantity,
    })),
  };
}

/** Money a worker took on a bundle, as the cloud's door takes it. */
export type WorkerLaundryPayment = PaymentTakenHere;

/**
 * The money this phone took that the owner has not got.
 *
 * A worker taking a bundle in, or handing one back and being paid, records
 * it on this phone exactly as the counter phone does: an amount owed on the
 * bundle, and each payment against it. That stayed on this phone - a worker's
 * copy is never sent up as the shop - so the owner's sales and Money Owed
 * never heard of it. Each bundle's taking-in and each later payment now go
 * up once, through staff_send_payments, which checks the bundle exists and
 * that its total is never exceeded. Read from what is already saved: nothing
 * new is stored.
 */
export function unsentLaundryPayments(store: StoreData): WorkerLaundryPayment[] {
  const sent = readSent(store.accessCode);
  return laundryPaymentsTakenHere(store).filter(payment => !sent.has(payment.id));
}

/**
 * A payment a worker undid after the cloud already had it. The phone takes it
 * back at once; the cloud is told the next time this phone sends, and keeps a
 * record of who undid what, so the owner sees every undo.
 */
export interface WorkerUndo { key: string; id: string; amount: number; at: string; reason: UndoReason }

const undoKey = (code: string) => `storeflow_staff_undos_${code}`;

export function unsentUndos(code: string): WorkerUndo[] {
  try { const list = JSON.parse(localStorage.getItem(undoKey(code)) || '[]'); return Array.isArray(list) ? list : []; } catch { return []; }
}

function writeUndos(code: string, list: WorkerUndo[]): void {
  try { localStorage.setItem(undoKey(code), JSON.stringify(list)); } catch { /* Kept for the next try. */ }
}

/** The id a payment on this phone goes to the cloud under (see laundryPaymentsTakenHere). */
export function workerPaymentId(store: StoreData, sale: Sale): string | null {
  const owed = (store.pendingPayments || []).find(item => item.id === sale.pendingPaymentId);
  if (!owed || !owed.id.startsWith('laundry-')) return null;
  if (owed.takenInElsewhere !== true && sale.date === owed.createdAt) return `${owed.id}-in`;
  return `${owed.id}-${Date.parse(sale.date)}`;
}

/**
 * Remembers to take these payments back in the cloud. Call with the store as
 * it was before the undo. A payment the cloud never got needs nothing: the
 * phone has already dropped it, so it is never sent.
 */
export function queueWorkerUndos(store: StoreData, sales: Sale[], reason: UndoReason, at: Date = new Date()): number {
  if (!store.staffDevice) return 0;
  const sent = readSent(store.accessCode);
  const list = unsentUndos(store.accessCode);
  let added = 0;
  sales.forEach((sale, index) => {
    const id = workerPaymentId(store, sale);
    if (!id || !sent.has(id)) return;
    list.push({ key: `${id}@${at.getTime()}-${index}`, id, amount: sale.total, at: sale.date, reason });
    added++;
  });
  if (added) writeUndos(store.accessCode, list);
  return added;
}

export type SendResult = { state: 'sent' | 'nothing' | 'unchanged' | 'shut_out' };

const workerUploads = new Map<string, Promise<SendResult>>();

/** Share an in-flight upload across edits, reconnects and timed retries. */
export function sendWorkerRecords(store: StoreData): Promise<SendResult> {
  const running = workerUploads.get(store.accessCode);
  if (running) return running;
  const upload = uploadWorkerRecords(store).finally(() => workerUploads.delete(store.accessCode));
  workerUploads.set(store.accessCode, upload);
  return upload;
}

async function uploadWorkerRecords(store: StoreData): Promise<SendResult> {
  if (!store.staffDevice) return { state: 'nothing' };
  const unsent = unsentRecords(store);
  const payments = unsentLaundryPayments(store).slice(0, 50);
  const services = unsentServices(store);
  const undos = unsentUndos(store.accessCode).slice(0, 50);
  const customerEdits = unsentCustomerEdits(store.accessCode).slice(0, 50);
  const records = unsent.customers.length + unsent.expenseRequests.length + unsent.pieceWork.length;
  if (!records && !payments.length && !services.length && !undos.length && !customerEdits.length) return { state: 'nothing' };
  const session = readWorkerSession();
  if (!session || !navigator.onLine) return { state: 'unchanged' };
  if (session.storeRef !== store.staffDevice.storeRef || session.worker.id !== store.staffDevice.staffId) return { state: 'unchanged' };
  const sent = readSent(store.accessCode);
  let any = false;

  const batchLimit = Math.max(unsent.customers.length, unsent.expenseRequests.length, unsent.pieceWork.length);
  for (let offset = 0; offset < batchLimit; offset += 50) {
    const customers = unsent.customers.slice(offset, offset + 50);
    const expenses = unsent.expenseRequests.slice(offset, offset + 50);
    const pieceWork = unsent.pieceWork.slice(offset, offset + 50);
    const reply = await callCloud('staff_send_records', {
      p_token: session.token, p_device_key: deviceKey(),
      p_customers: customers, p_expense_requests: expenses, p_piece_work: pieceWork,
    });
    if (reply && !reply.ok && SHUT_OUT.has(reply.error)) { forgetWorkerPhone(); return { state: 'shut_out' }; }
    if (!reply?.ok) break;
    for (const [sentBatch, acknowledged] of [[customers, reply.customers], [expenses, reply.expenses], [pieceWork, reply.pieceWork]] as const) {
      const ids = new Set(sentBatch.map(item => String(item.id)));
      for (const id of Array.isArray(acknowledged) ? acknowledged : []) {
        if (ids.has(String(id))) sent.add(String(id));
      }
    }
    writeSent(store.accessCode, new Set([...readSent(store.accessCode), ...sent]));
    any = true;
  }

  if (payments.length) {
    const reply = await callCloud('staff_send_payments', { p_token: session.token, p_device_key: deviceKey(), p_payments: payments });
    if (reply && !reply.ok && SHUT_OUT.has(reply.error)) { forgetWorkerPhone(); return { state: 'shut_out' }; }
    if (reply?.ok) {
      // Only what the cloud took: a payment on a bundle the cloud has not got
      // yet waits, and goes with the next send once the bundle is there.
      for (const id of (Array.isArray(reply.payments) ? reply.payments : [])) sent.add(String(id));
      any = true;
    }
  }

  if (services.length) {
    const reply = await callCloud('staff_save_services', { p_token: session.token, p_device_key: deviceKey(), p_services: services });
    if (reply && !reply.ok && SHUT_OUT.has(reply.error)) { forgetWorkerPhone(); return { state: 'shut_out' }; }
    if (reply?.ok) {
      // Saved, or refused for a reason sending again would not change (no
      // name, a price that is not money): either way, answered.
      const answered = new Set([
        ...(Array.isArray(reply.saved) ? reply.saved : []),
        ...(Array.isArray(reply.refused) ? reply.refused.map((r: { id?: string }) => r?.id) : []),
      ].map(String));
      const seen = readSeenServices(store.accessCode) || {};
      for (const service of services) if (answered.has(service.id)) seen[service.id] = serviceFingerprint(service);
      writeSeenServices(store.accessCode, seen);
      any = true;
      // Ping the owner's phone. The cloud words it from what was just saved.
      if (Array.isArray(reply.saved) && reply.saved.length) {
        supabase.functions.invoke('notify-price-request', { body: { token: session.token, device_key: deviceKey() } }).catch(() => {});
      }
    }
  }

  // After new customers, so a fix never reaches the cloud ahead of its customer.
  if (customerEdits.length) {
    const reply = await callCloud('staff_update_customers', { p_token: session.token, p_device_key: deviceKey(), p_customers: customerEdits });
    if (reply && !reply.ok && SHUT_OUT.has(reply.error)) { forgetWorkerPhone(); return { state: 'shut_out' }; }
    if (reply?.ok) {
      const answered = new Set((Array.isArray(reply.customers) ? reply.customers : []).map(String));
      // A newer fix made while this one was on its way stays for the next send.
      writeCustomerEdits(store.accessCode, unsentCustomerEdits(store.accessCode)
        .filter(edit => !(answered.has(edit.id) && customerEdits.some(sent => JSON.stringify(sent) === JSON.stringify(edit)))));
      any = true;
    }
  }

  // After the payments, so an undo never reaches the cloud ahead of its payment.
  if (undos.length) {
    const reply = await callCloud('staff_undo_payments', { p_token: session.token, p_device_key: deviceKey(), p_undos: undos });
    if (reply && !reply.ok && SHUT_OUT.has(reply.error)) { forgetWorkerPhone(); return { state: 'shut_out' }; }
    if (reply?.ok) {
      const answered = new Set((Array.isArray(reply.undone) ? reply.undone : []).map(String));
      writeUndos(store.accessCode, unsentUndos(store.accessCode).filter(undo => !answered.has(undo.key)));
      any = true;
    }
  }

  if (any) writeSent(store.accessCode, new Set([...readSent(store.accessCode), ...sent]));
  return { state: any ? 'sent' : 'unchanged' };
}

/*
 * The pass lasts 24 hours, but nothing but a restart ever asked for the PIN. A
 * phone left open past that kept taking work in with nothing able to leave it:
 * every door said "expired", and every caller treated that as nothing to act
 * on. So the first door to say it now says so to the app, which asks for the
 * PIN on top of whatever is on screen. Signing out would be wrong - the work
 * waits on the phone and goes as soon as there is a new pass.
 */
export const WORKER_PASS_EXPIRED_EVENT = 'storeflow:worker-pass-expired';
export const WORKER_PASS_RENEWED_EVENT = 'storeflow:worker-pass-renewed';

/** A door refused this pass. An answer to an older pass says nothing about the current one. */
export function noteWorkerPassExpired(token?: unknown): void {
  const current = readWorkerSession()?.token;
  if (token !== undefined && current && token !== current) return;
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(WORKER_PASS_EXPIRED_EVENT));
}

async function callCloud(fn: string, args: Record<string, unknown>): Promise<Record<string, any> | null> {
  try {
    const { data, error } = await rpcAheadOfTypes(fn, args);
    if (error) return null;
    const reply = (data || null) as Record<string, any> | null;
    if (reply && reply.ok === false && reply.error === 'expired') noteWorkerPassExpired(args.p_token);
    return reply;
  } catch {
    return null;
  }
}

type WorkerRecovery = { store: StoreData; laundry: LocalLaundryRecord[] };

function archiveWorkerCopy(copy: StoreData): void {
  if (!copy.staffDevice) return;
  const code = copy.accessCode;
  const laundry = getLocalLaundryRecords(code).filter(record => record.syncStatus === 'pending');
  const pending = Object.values(unsentRecords(copy)).some(records => records.length > 0);
  const manager = copy.staffMembers?.some(member => member.id === copy.staffDevice?.staffId && member.role === 'manager');
  if (pending || laundry.length || (manager && servicesNotYetSent(copy).length) || unsentLaundryPayments(copy).length) {
    shopStorage.setItem(recoveryKey(code, copy.staffDevice.staffId), JSON.stringify({ store: copy, laundry }));
  }
}

/** Remove access immediately. Keep pending work for this worker's next authorized sign-in. */
export function forgetWorkerPhone(): void {
  const session = readWorkerSession();
  const join = readJoin();
  const ref = session?.storeRef || join?.storeRef;
  writeWorkerSession(null);
  writeJoin(null);
  if (!ref) return;
  const code = workerAccessCode(ref);
  const copyKey = `storeflow_${code}`;
  try {
    const raw = shopStorage.getItem(copyKey);
    if (raw) {
      archiveWorkerCopy(JSON.parse(raw) as StoreData);
      shopStorage.removeItem(laundryLocalStorageKey(code));
      shopStorage.removeItem(copyKey);
    }
  } catch {
    // Keep the original data if the recovery copy could not be saved.
    // Without a join or pass it cannot be opened by the worker.
  }
}

const SHUT_OUT = new Set(['revoked', 'no_staff', 'not_found']);

/**
 * Sign in with the worker's PIN. Online the cloud decides; offline the phone
 * may, within 24 hours of the cloud last saying yes.
 */
export async function signInWorker(
  pin: string,
  deps: { loadCopy: (code: string) => StoreData | null; saveCopy: (store: StoreData) => void; now?: () => number } ,
): Promise<SignInResult> {
  const join = readJoin();
  if (!join || join.status !== 'authorized') return { ok: false, error: 'not_joined' };
  const now = deps.now ? deps.now() : Date.now();

  const reply = navigator.onLine
    ? await callCloud('staff_sign_in', { p_request_id: join.requestId, p_device_key: deviceKey(), p_pin: pin })
    : null;

  if (reply && reply.ok) {
    const storeRef = String(reply.store_ref || join.storeRef);
    const worker = reply.worker as Worker;
    const code = workerAccessCode(storeRef);
    const archiveKey = recoveryKey(code, worker.id);
    const local = deps.loadCopy(code);
    if (local?.staffDevice && local.staffDevice.staffId !== worker.id) {
      archiveWorkerCopy(local);
      shopStorage.removeItem(laundryLocalStorageKey(code));
    }
    const rawArchive = shopStorage.getItem(archiveKey);
    const archived = rawArchive ? JSON.parse(rawArchive) as WorkerRecovery : null;
    const existing = local?.staffDevice?.staffId === worker.id ? local : archived?.store;
    const store = workerStoreFromView(reply.view || {}, join, storeRef, existing);
    deps.saveCopy(store);
    if (archived) {
      const laundry = getLocalLaundryRecords(code);
      const localIds = new Set(laundry.map(record => record.clientRef));
      shopStorage.setItem(laundryLocalStorageKey(code), JSON.stringify([
        ...laundry, ...archived.laundry.filter(record => !localIds.has(record.clientRef)),
      ]));
      shopStorage.removeItem(archiveKey);
    }
    markViewAsSent(store.accessCode, reply.view || {});
    saveWorkerLockTimer(store.managerSettings?.workerLockTimer);
    writeWorkerSession({
      token: reply.token, expiresAt: reply.expires_at, lastOnlineAt: new Date(now).toISOString(),
      pinHash: await pinHash(pin), worker, storeRef,
    });
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(WORKER_PASS_RENEWED_EVENT));
    return { ok: true, store, worker, offline: false };
  }

  if (reply && !reply.ok) {
    if (SHUT_OUT.has(reply.error)) forgetWorkerPhone();
    return { ok: false, error: reply.error };
  }

  // The cloud could not be reached. The phone may let the worker in on its
  // own, for a while, with the PIN it last saw the cloud accept.
  const session = readWorkerSession();
  if (!session) return { ok: false, error: 'offline_first' };
  if (now - new Date(session.lastOnlineAt).getTime() > OFFLINE_WINDOW_MS) return { ok: false, error: 'offline_too_long' };
  if (session.pinHash !== await pinHash(pin)) return { ok: false, error: 'wrong_pin' };
  const store = deps.loadCopy(workerAccessCode(session.storeRef));
  if (!store) return { ok: false, error: 'offline_first' };
  return { ok: true, store, worker: session.worker, offline: true };
}

export type RefreshResult =
  | { state: 'fresh'; store: StoreData; worker: Worker }
  | { state: 'unchanged' }
  | { state: 'shut_out' };

/**
 * Bring the copy up to date while signed in, without asking for the PIN.
 * Returns shut_out when the phone has been revoked or the worker removed, so
 * the app can sign them out at once.
 */
export async function refreshWorkerCopy(
  deps: { loadCopy: (code: string) => StoreData | null; saveCopy: (store: StoreData) => void; now?: () => number },
): Promise<RefreshResult> {
  const session = readWorkerSession();
  const join = readJoin();
  if (!session || !join || !navigator.onLine) return { state: 'unchanged' };
  const reply = await callCloud('staff_session_view', { p_token: session.token, p_device_key: deviceKey() });
  if (!reply) return { state: 'unchanged' };
  if (!reply.ok) {
    if (SHUT_OUT.has(reply.error)) {
      forgetWorkerPhone();
      return { state: 'shut_out' };
    }
    return { state: 'unchanged' };
  }
  const storeRef = String(reply.store_ref || session.storeRef);
  const store = workerStoreFromView(reply.view || {}, join, storeRef, deps.loadCopy(workerAccessCode(storeRef)));
  markViewAsSent(store.accessCode, reply.view || {});
  saveWorkerLockTimer(store.managerSettings?.workerLockTimer);
  deps.saveCopy(store);
  const now = deps.now ? deps.now() : Date.now();
  writeWorkerSession({ ...session, worker: reply.worker, lastOnlineAt: new Date(now).toISOString(), storeRef });
  return { state: 'fresh', store, worker: reply.worker as Worker };
}

export function signInErrorText(error: string): string {
  switch (error) {
    case 'wrong_pin': return 'That PIN is not right.';
    case 'paused': return 'Too many wrong tries. Wait an hour, or ask the owner.';
    case 'revoked': return 'The owner has removed this phone. Ask them if you need it again.';
    case 'no_staff': return 'You are no longer on this shop’s staff list.';
    case 'not_found': return 'This phone is no longer linked to the shop.';
    case 'offline_first': return 'Connect to the internet to sign in the first time.';
    case 'offline_too_long': return 'Connect to the internet to sign in. It has been more than a day.';
    case 'not_joined': return 'This phone has not joined a shop yet.';
    default: return 'Something went wrong. Try again.';
  }
}

/** How often a worker's phone asks what changed in the shop's bundles, while in front. */
export const WORKER_BUNDLES_MS = 3 * 60 * 1000;

export type BundlesResult =
  | { state: 'ok'; orders: Record<string, any>[]; asOf: string }
  | { state: 'unchanged' }
  | { state: 'shut_out' };

/**
 * The shop's laundry bundles, for a worker's phone.
 *
 * The first time, open bundles and anything finished in the last week; after
 * that, only what changed since `since` - normally nothing, a reply of a few
 * dozen bytes. The cloud leaves out each customer's private order key and
 * account id. A pass that has run out is not a reason to sign out - the PIN
 * gets a new one - but a revoked phone or a removed worker is.
 */
export async function fetchWorkerBundles(since: string | null): Promise<BundlesResult> {
  const session = readWorkerSession();
  if (!session || !navigator.onLine) return { state: 'unchanged' };
  const reply = await callCloud('staff_laundry_list', { p_token: session.token, p_device_key: deviceKey(), p_since: since });
  if (!reply) return { state: 'unchanged' };
  if (!reply.ok) {
    if (SHUT_OUT.has(reply.error)) {
      forgetWorkerPhone();
      return { state: 'shut_out' };
    }
    return { state: 'unchanged' };
  }
  return { state: 'ok', orders: Array.isArray(reply.orders) ? reply.orders : [], asOf: String(reply.as_of) };
}

/** Lay newer bundles over the ones already shown, newest first. */
export function mergeBundles(current: Record<string, any>[], incoming: Record<string, any>[]): Record<string, any>[] {
  const byId = new Map(current.map(order => [order.id, order]));
  for (const order of incoming) byId.set(order.id, order);
  return [...byId.values()].sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime());
}
