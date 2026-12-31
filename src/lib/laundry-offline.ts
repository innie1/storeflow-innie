import { supabase } from '@/integrations/supabase/client';
import { appendRunEvent, type LaundryFulfillment, type LaundryRunStatus, type RunEvent } from '@/lib/laundry-runs';
import { generateLaundryReceiptNumber, sanitizeGarmentSelections, summarizeLaundryGarments, type LaundryGarmentSelection } from '@/lib/laundry-intake';
import { isWorkerCode, noteWorkerPassExpired, readWorkerSession } from '@/lib/staff-session';
import { deviceKey } from '@/lib/staff-join';
import { askForBackgroundSend, dropFromOutbox, keepInOutbox, outboxKey } from '@/lib/laundry-outbox';
import { currentActor } from '@/lib/current-actor';
import { shopStorage } from '@/lib/shop-storage';
import { BUNDLE_REPLACED_EVENT } from '@/lib/laundry-service-change';
import { readLaundryPacking, type LaundryPacking } from '@/lib/supply-stock';
import { canHandOverSome, mergeLaundryPickups, readLaundryPickups, type LaundryPickup } from '@/lib/laundry-pickup';

/**
 * One move of a bundle along the wash: to which stage, when, and who did it.
 * The cloud keeps the same list in service_metadata.stage_history.
 */
export interface LaundryStageStep {
  stage: LaundryWorkflowStage;
  at: string;
  by?: string;
  role?: string;
  /** Shown instead of the stage's own name, for an old step known only roughly. */
  label?: string;
}

export type LaundrySyncStatus = 'pending' | 'synced';
export type LaundryWorkflowStage = 'received' | 'washing' | 'drying' | 'ironing' | 'folding' | 'ready' | 'collected';

export const LAUNDRY_WORKFLOW_STAGES: { id: LaundryWorkflowStage; label: string }[] = [
  { id: 'received', label: 'Received' },
  { id: 'washing', label: 'Washing' },
  { id: 'drying', label: 'Drying' },
  { id: 'ironing', label: 'Ironing' },
  { id: 'folding', label: 'Folding' },
  { id: 'ready', label: 'Ready' },
  { id: 'collected', label: 'Collected' },
];

/** Stages a bundle has already passed through -- nothing is pending on it. */
export const LAUNDRY_SETTLED_STAGES: LaundryWorkflowStage[] = ['ready', 'collected'];

/**
 * The stage a bundle moves to next, so the counter can advance a job in one
 * tap instead of opening the full stage dropdown. Returns null once a bundle
 * has been collected, which is the end of the workflow.
 */
export function nextLaundryStage(stage: LaundryWorkflowStage, washes = true): { id: LaundryWorkflowStage; label: string } | null {
  const index = LAUNDRY_WORKFLOW_STAGES.findIndex(item => item.id === stage);
  if (index < 0 || index >= LAUNDRY_WORKFLOW_STAGES.length - 1) return null;
  const next = LAUNDRY_WORKFLOW_STAGES[index + 1];
  // A job that is only ironed goes from Received straight to Ironing: nothing is washed or dried.
  if (!washes && (next.id === 'washing' || next.id === 'drying')) return LAUNDRY_WORKFLOW_STAGES.find(item => item.id === 'ironing') || next;
  return next;
}

/** What the stage button says: the step just finished, or the one starting. */
export function stageButtonLabel(from: LaundryWorkflowStage, to: LaundryWorkflowStage): string {
  if (to === 'washing') return 'Start washing';
  if (to === 'drying') return 'Mark as washed';
  if (to === 'ironing') return from === 'received' ? 'Start ironing' : from === 'drying' ? 'Mark as dried' : 'Mark as washed';
  if (to === 'folding') return 'Mark as ironed';
  return 'Mark as ready';
}

/** Somebody other than the customer who may collect a bundle. */
export interface LaundryCollector {
  name: string;
  phone?: string;
}

export interface LocalLaundryRecord {
  clientRef: string;
  accessCode: string;
  tagCode: string;
  /**
   * Whose bundle this is, by internal customer id.
   *
   * One customer record, one id, one balance, many bundles. The name on the
   * ticket is how the counter finds them; this is which of the two Musa
   * Bellos it actually was. Absent on everything taken in before it existed.
   */
  customerId?: string;
  customerName: string;
  customerPhone: string;
  customerAddress?: string;
  /**
   * Other people the customer has said may collect these clothes - a brother,
   * a driver. Kept on this phone only: the cloud copy of a bundle is never
   * given them.
   */
  collectors?: LaundryCollector[];
  /** Who the clothes were handed to, when it was not the customer. */
  collectedBy?: string;
  /**
   * Where the bundle physically is.
   *
   * Losing a bundle is the most damaging thing that happens in a laundry, and
   * the app could say everything about a job except which shelf it was on. Free
   * text, because every shop numbers its own space differently - "Rack B",
   * "3rd shelf", "under the counter".
   */
  shelfLocation?: string;
  /** How the bundle reaches the shop and gets back: walk-in, we collect, we deliver. */
  fulfillment?: LaundryFulfillment;
  /** Where to go. Free text, with a landmark, because that is how it is given. */
  runAddress?: string;
  runLandmark?: string;
  /**
   * The journey, kept apart from the wash stage: a bundle can be ready and out
   * on a bike at the same time.
   */
  runStatus?: LaundryRunStatus;
  /** Charged for the run, and part of what the customer owes. */
  deliveryFee?: number;
  /** What has happened to the run and when, oldest first. */
  runEvents?: RunEvent[];
  promisedFor?: string;
  washMethodId?: string;
  washMethodName?: string;
  dryMethodId?: string;
  dryMethodName?: string;
  serviceId: string;
  serviceName: string;
  pricing: string;
  billingQuantity: number;
  total: number;
  notes: string;
  garments: LaundryGarmentSelection[];
  pieceCount: number;
  garmentSummary: string;
  createdAt: string;
  workflowStage?: LaundryWorkflowStage;
  stageUpdatedAt?: string;
  /** Cloud order edit used for merge ordering only, not elapsed stage time. */
  stageTimeFromOrderEdit?: boolean;
  /** Each move along the wash, with who made it (see LaundryStageStep). */
  stageHistory?: LaundryStageStep[];
  packing?: LaundryPacking;
  pickups?: LaundryPickup[];
  pendingPickupIds?: string[];
  pickupOnly?: boolean;
  cloudStageOnly?: boolean;
  syncStatus: LaundrySyncStatus;
  runSynced?: boolean;
  syncedAt?: string;
  cloudOrderId?: string;
  lastSyncError?: string;
  /**
   * Who put this record in, and the role they held at the time.
   *
   * The actor was already passed into recordSale and used only for the
   * activity log, so once a shop had two people working nothing on the record
   * itself said who did it.
   */
  recordedByName?: string;
  recordedByRole?: string;
  /** What the price list said, kept only when the price charged was lower - so the owner can see it. */
  listPrice?: number;
  /** An emergency job: the fixed rush fee included in the total. Done first. */
  emergencyFee?: number;
  /** Each time the service was changed after intake, with why and by whom. The last ten. */
  serviceChanges?: ServiceChange[];
  /** Each time the job was moved to another customer, and by whom (cloud's customer_changes). */
  customerChanges?: { at: string; from?: string; to: string; by?: string; role?: string }[];
}

/** A bundle moved to another service after it was taken in - "Full service" that was only ironing. */
export interface ServiceChange {
  at: string;
  from?: string;
  to: string;
  fromTotal: number;
  toTotal: number;
  reason: string;
  by?: string;
  role?: string;
}

/** The cloud keeps these as `service_changes`, in its own spelling. */
export function readServiceChanges(value: unknown): ServiceChange[] | undefined {
  if (!Array.isArray(value) || !value.length) return undefined;
  return value
    .filter(step => step && typeof step === 'object' && step.at && step.to)
    .map((step: any) => ({
      at: String(step.at),
      from: step.from ? String(step.from) : undefined,
      to: String(step.to),
      fromTotal: Number(step.from_total ?? step.fromTotal) || 0,
      toTotal: Number(step.to_total ?? step.toTotal) || 0,
      reason: String(step.reason || ''),
      by: step.by ? String(step.by) : undefined,
      role: step.role ? String(step.role) : undefined,
    }));
}

function writeServiceChanges(changes: ServiceChange[] | undefined): Record<string, unknown>[] | undefined {
  return changes?.map(step => ({
    at: step.at, from: step.from, to: step.to, from_total: step.fromTotal, to_total: step.toTotal,
    reason: step.reason, by: step.by, role: step.role,
  }));
}

export interface NewLocalLaundryRecord {
  accessCode: string;
  clientRef?: string;
  /** Which customer, when the counter picked or created one. */
  customerId?: string;
  customerName: string;
  customerPhone: string;
  customerAddress?: string;
  /** Other people allowed to collect. */
  collectors?: LaundryCollector[];
  /**
   * Where the bundle physically is.
   *
   * Losing a bundle is the most damaging thing that happens in a laundry, and
   * the app could say everything about a job except which shelf it was on. Free
   * text, because every shop numbers its own space differently - "Rack B",
   * "3rd shelf", "under the counter".
   */
  shelfLocation?: string;
  /** How the bundle reaches the shop and gets back: walk-in, we collect, we deliver. */
  fulfillment?: LaundryFulfillment;
  /** Where to go. Free text, with a landmark, because that is how it is given. */
  runAddress?: string;
  runLandmark?: string;
  /**
   * The journey, kept apart from the wash stage: a bundle can be ready and out
   * on a bike at the same time.
   */
  runStatus?: LaundryRunStatus;
  /** Charged for the run, and part of what the customer owes. */
  deliveryFee?: number;
  /** What has happened to the run and when, oldest first. */
  runEvents?: RunEvent[];
  promisedFor?: string;
  washMethodId?: string;
  washMethodName?: string;
  dryMethodId?: string;
  dryMethodName?: string;
  serviceId: string;
  serviceName: string;
  pricing: string;
  billingQuantity: number;
  total: number;
  notes?: string;
  garments: LaundryGarmentSelection[];
  recordedByName?: string;
  recordedByRole?: string;
  listPrice?: number;
  emergencyFee?: number;
}

export const LAUNDRY_LOCAL_CHANGED_EVENT = 'storeflow:laundry-local-changed';
export const LAUNDRY_SYNC_CHANGED_EVENT = 'storeflow:laundry-sync-changed';
const STORAGE_PREFIX = 'storeflow_laundry_local_records_';
const inflight = new Set<string>();

function normalizeAccessCode(accessCode: string): string {
  return accessCode.trim().toUpperCase();
}

export function laundryLocalStorageKey(accessCode: string): string {
  return `${STORAGE_PREFIX}${normalizeAccessCode(accessCode)}`;
}

function emit(name: string, record?: LocalLaundryRecord) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(name, { detail: record ? { record } : undefined }));
}

export function getLocalLaundryRecords(accessCode: string): LocalLaundryRecord[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = shopStorage.getItem(laundryLocalStorageKey(accessCode));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * `announce` is false only for writing down how a send to the cloud went. The
 * sync agent sends on every announced change, so announcing its own results
 * would have it send again straight away - see "Sending bundles to the cloud".
 */
function writeLocalLaundryRecords(accessCode: string, records: LocalLaundryRecord[], announce = true): void {
  if (typeof localStorage === 'undefined') return;
  shopStorage.setItem(laundryLocalStorageKey(accessCode), serializeLaundryRecords(records));
  if (announce) emit(LAUNDRY_LOCAL_CHANGED_EVENT);
}

function serializeLaundryRecords(records: LocalLaundryRecord[]): string {
  let synced = 0;
  return JSON.stringify(records.filter(record => record.syncStatus !== 'synced' || ++synced <= 1000));
}

export function laundryIntakeWrite(record: LocalLaundryRecord): readonly [string, string] {
  return [laundryLocalStorageKey(record.accessCode), serializeLaundryRecords([record, ...getLocalLaundryRecords(record.accessCode)])];
}

export function announceSavedLaundry(): void {
  emit(LAUNDRY_LOCAL_CHANGED_EVENT);
}

function makeClientRef(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `laundry-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function uniqueLocalTag(existing: LocalLaundryRecord[]): string {
  const used = new Set(existing.map(record => record.tagCode.toUpperCase()));
  let tag = generateLaundryReceiptNumber();
  let attempts = 0;
  while (used.has(tag) && attempts < 50) {
    tag = generateLaundryReceiptNumber();
    attempts += 1;
  }
  if (used.has(tag)) throw new Error('Could not generate a unique laundry tag');
  return tag;
}

function isLaundryWorkflowStage(value: string): value is LaundryWorkflowStage {
  return LAUNDRY_WORKFLOW_STAGES.some(stage => stage.id === value);
}

/** Named people only, trimmed and each once, with a phone where one was given. */
export function cleanCollectors(list: LaundryCollector[] | undefined): LaundryCollector[] | undefined {
  const seen = new Set<string>();
  const kept: LaundryCollector[] = [];
  for (const entry of list || []) {
    const name = String(entry?.name || '').trim();
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    const phone = String(entry?.phone || '').trim();
    kept.push(phone ? { name, phone } : { name });
  }
  return kept.length ? kept : undefined;
}

export function createLocalLaundryRecord(input: NewLocalLaundryRecord, persist = true): LocalLaundryRecord {
  const accessCode = normalizeAccessCode(input.accessCode);
  const customerName = input.customerName.trim();
  const customerPhone = input.customerPhone.trim();
  if (!accessCode) throw new Error('Store access code is missing');
  if (!customerName) throw new Error('Customer name is required');
  /*
   * No phone is allowed here on purpose.
   *
   * The counter stopped demanding one - a walk-in who will not give a number
   * has to be recordable, or the attendant reaches for the paper book and
   * stays there - and this refusing would have made that change fail at the
   * last step, with an error about a field the form no longer asks for.
   */
  const garments = sanitizeGarmentSelections(input.garments);
  if (!garments.length) throw new Error('Record at least one clothing item');

  const existing = getLocalLaundryRecords(accessCode);
  const now = new Date().toISOString();
  const record: LocalLaundryRecord = {
    clientRef: input.clientRef || makeClientRef(),
    accessCode,
    tagCode: uniqueLocalTag(existing),
    customerId: (input.customerId || '').trim() || undefined,
    customerName,
    customerPhone,
    customerAddress: (input.customerAddress || '').trim() || undefined,
    collectors: cleanCollectors(input.collectors),
    shelfLocation: (input.shelfLocation || '').trim() || undefined,
    fulfillment: input.fulfillment,
    runAddress: (input.runAddress || '').trim() || undefined,
    runLandmark: (input.runLandmark || '').trim() || undefined,
    // A collection is outstanding the moment it is booked; a delivery only
    // becomes a run once the washing is done, so it starts with no status.
    runStatus: input.fulfillment === 'pickup' ? 'awaiting_pickup' : undefined,
    deliveryFee: Math.max(0, Number(input.deliveryFee) || 0) || undefined,
    promisedFor: input.promisedFor && Number.isFinite(new Date(input.promisedFor).getTime()) ? new Date(input.promisedFor).toISOString() : undefined,
    washMethodId: input.washMethodId || undefined,
    washMethodName: input.washMethodName || undefined,
    dryMethodId: input.dryMethodId || undefined,
    dryMethodName: input.dryMethodName || undefined,
    serviceId: String(input.serviceId || ''),
    serviceName: input.serviceName.trim(),
    pricing: input.pricing || 'fixed',
    billingQuantity: Math.max(0, Number(input.billingQuantity) || 0),
    total: Math.max(0, Number(input.total) || 0),
    notes: (input.notes || '').trim(),
    garments,
    pieceCount: garments.reduce((sum, item) => sum + item.quantity, 0),
    garmentSummary: summarizeLaundryGarments(garments),
    createdAt: now,
    workflowStage: 'received',
    stageUpdatedAt: now,
    syncStatus: 'pending',
    recordedByName: input.recordedByName,
    recordedByRole: input.recordedByRole,
    ...(Number(input.listPrice) > Math.max(0, Number(input.total) || 0) ? { listPrice: Number(input.listPrice) } : {}),
    ...(Number(input.emergencyFee) > 0 ? { emergencyFee: Number(input.emergencyFee) } : {}),
  };

  if (persist) writeLocalLaundryRecords(accessCode, [record, ...existing]);
  return record;
}

function updateLocalRecord(accessCode: string, clientRef: string, updates: Partial<LocalLaundryRecord>, announce = true): LocalLaundryRecord | null {
  const records = getLocalLaundryRecords(accessCode);
  let changed: LocalLaundryRecord | null = null;
  const next = records.map(record => {
    if (record.clientRef !== clientRef) return record;
    changed = { ...record, ...updates };
    return changed;
  });
  if (changed) {
    writeLocalLaundryRecords(accessCode, next, announce);
    emit(LAUNDRY_SYNC_CHANGED_EVENT, changed);
  }
  return changed;
}

/**
 * Points old bundles at the customer they belong to.
 *
 * Everything taken in before records carried a customer id is filed under a
 * name, which is not a person - two customers may answer to it. This is how
 * that history gets attached to real customer records, once, on load.
 *
 * The caller decides which records to link; this only writes them. A link the
 * counter chose is protected there, where the reason lives - see
 * customer-backfill.
 *
 * Returns how many were linked, and writes nothing when that is none.
 */
export function setLocalLaundryCustomerIds(accessCode: string, links: Record<string, string>): number {
  if (typeof localStorage === 'undefined') return 0;
  const records = getLocalLaundryRecords(accessCode);
  let linked = 0;
  const next = records.map(record => {
    const id = links[record.clientRef];
    if (!id || record.customerId === id) return record;
    linked += 1;
    return { ...record, customerId: id };
  });
  if (linked > 0) writeLocalLaundryRecords(accessCode, next);
  return linked;
}

/**
 * A number given after the bundle was taken in.
 *
 * A walk-in who would not give one at the counter, and then does when the shop
 * says it will message them when the clothes are ready. The bundle keeps it,
 * so every reminder about these clothes can reach them.
 */
export function setLocalLaundryPhone(accessCode: string, clientRef: string, phone: string): LocalLaundryRecord | null {
  if (typeof localStorage === 'undefined') return null;
  const number = String(phone || '').trim();
  if (!number) return null;
  const records = getLocalLaundryRecords(accessCode);
  const found = records.find(record => record.clientRef === clientRef);
  if (!found) return null;
  const updated = { ...found, customerPhone: number, syncStatus: 'pending' as LaundrySyncStatus };
  writeLocalLaundryRecords(accessCode, records.map(record => record.clientRef === clientRef ? updated : record));
  return updated;
}

/** Who else may collect a bundle, set or changed after it was taken in. Null when it is not on this phone. */
export function setLocalLaundryCollectors(accessCode: string, clientRef: string, collectors: LaundryCollector[]): LocalLaundryRecord | null {
  if (typeof localStorage === 'undefined') return null;
  const changed = updateLocalRecord(normalizeAccessCode(accessCode), clientRef, { collectors: cleanCollectors(collectors) });
  if (changed) emit(LAUNDRY_LOCAL_CHANGED_EVENT, changed);
  return changed;
}

/** Who the clothes were handed to. Empty means the customer came for them. */
export function setLocalLaundryCollectedBy(accessCode: string, clientRef: string, name: string): LocalLaundryRecord | null {
  if (typeof localStorage === 'undefined') return null;
  const changed = updateLocalRecord(normalizeAccessCode(accessCode), clientRef, { collectedBy: String(name || '').trim() || undefined });
  if (changed) emit(LAUNDRY_LOCAL_CHANGED_EVENT, changed);
  return changed;
}

export function getLocalLaundryRecord(accessCode: string, clientRef: string): LocalLaundryRecord | null {
  return getLocalLaundryRecords(accessCode).find(record => record.clientRef === clientRef) || null;
}

function localLaundryStageUpdate(existing: LocalLaundryRecord, stage: LaundryWorkflowStage): Partial<LocalLaundryRecord> {
  const at = new Date().toISOString();
  // Who moved it, kept on the bundle so the timeline can name them even
  // before the cloud has it. Setting the stage it already has adds nothing.
  const actor = currentActor();
  const history = existing?.stageHistory || [];
  const stageHistory = existing && existing.workflowStage === stage
    ? history
    : [...history, { stage, at, by: actor.name, role: actor.role }].slice(-30);
  return { workflowStage: stage, stageUpdatedAt: at, stageHistory, syncStatus: 'pending', lastSyncError: undefined };
}

export function setLocalLaundryStage(accessCode: string, clientRef: string, stage: LaundryWorkflowStage): LocalLaundryRecord | null {
  const existing = getLocalLaundryRecord(accessCode, clientRef);
  if (!existing || !isLaundryWorkflowStage(stage)) return null;
  return updateLocalRecord(accessCode, clientRef, localLaundryStageUpdate(existing, stage));
}

/**
 * Move a bundle along its run.
 *
 * Separate from setLocalLaundryStage because the two are separate journeys:
 * this must not touch workflowStage, or a bundle going out for delivery would
 * stop counting as ready and the counter's totals would drift.
 */
export async function setLocalLaundryRunStatus(
  accessCode: string,
  clientRef: string,
  runStatus: LaundryRunStatus,
  by?: string,
  shared?: LocalLaundryRecord,
): Promise<LocalLaundryRecord | null> {
  const records = getLocalLaundryRecords(accessCode);
  const existing = records.find(record => record.clientRef === clientRef);
  const source = existing || shared;
  if (!source || source.clientRef !== clientRef || normalizeAccessCode(source.accessCode) !== normalizeAccessCode(accessCode)) return null;
  const updated: LocalLaundryRecord = {
    ...source,
    runStatus,
    runEvents: appendRunEvent(source.runEvents, runStatus, by),
    runSynced: false,
    // Run metadata is separate from laundry processing. There is no processing
    // stage change to send merely because a synced bundle joined this phone's runs.
    syncStatus: source.syncStatus,
  };
  const next = existing ? records.map(record => record.clientRef === clientRef ? updated : record) : [updated, ...records];
  try {
    await shopStorage.setItemDurably(laundryLocalStorageKey(accessCode), serializeLaundryRecords(next));
  } catch {
    return null;
  }
  emit(LAUNDRY_LOCAL_CHANGED_EVENT, updated);
  return updated;
}

export function isWalkInLaundryOrder(order: any): boolean {
  const meta = order?.service_metadata && typeof order.service_metadata === 'object'
    ? order.service_metadata
    : (() => {
        try { return JSON.parse(order?.notes || '{}'); } catch { return {}; }
      })();
  return meta?.source === 'walk_in_laundry' || meta?.intake_type === 'physical_store';
}

function statusForStage(stage: LaundryWorkflowStage): string {
  if (stage === 'ready') return 'Ready';
  if (stage === 'collected') return 'Completed';
  if (stage === 'received') return 'Accepted';
  return 'Preparing';
}

export function localLaundryRecordToOrder(record: LocalLaundryRecord): any {
  const workflowStage = record.workflowStage || 'received';
  const serviceMetadata = {
    source: 'walk_in_laundry',
    intake_type: 'physical_store',
    client_ref: record.clientRef,
    service_id: record.serviceId,
    service_name: record.serviceName,
    pricing: record.pricing,
    billing_quantity: record.billingQuantity,
    garment_count: record.pieceCount,
    garment_summary: record.garmentSummary,
    garment_lines: record.garments,
    // Carried into the order shape too, or the workspace - which rebuilds
    // every row from an order - loses who took the bundle in.
    shelf_location: record.shelfLocation,
    fulfillment: record.fulfillment,
    run_address: record.runAddress,
    run_landmark: record.runLandmark,
    run_status: record.runStatus,
    run_events: record.runEvents,
    delivery_fee: record.deliveryFee,
    recorded_by_name: record.recordedByName,
    recorded_by_role: record.recordedByRole,
    list_price: record.listPrice,
    emergency_fee: record.emergencyFee,
    service_changes: writeServiceChanges(record.serviceChanges),
    stage_history: record.stageHistory,
    stage_updated_at: record.stageUpdatedAt,
    packing: record.packing,
    pickups: record.pickups,
    receipt_number: record.tagCode,
    tag_code: record.tagCode,
    instructions: record.notes,
    customer_address: record.customerAddress || '',
    // Read by the Records list. Never part of what is sent to the cloud.
    collectors: record.collectors,
    collected_by: record.collectedBy,
    promised_for: record.promisedFor || '',
    wash_method_id: record.washMethodId || '',
    wash_method_name: record.washMethodName || '',
    dry_method_id: record.dryMethodId || '',
    dry_method_name: record.dryMethodName || '',
  };

  const pricedGarments = record.garments.map(item => {
    const unitPrice = Math.max(0, Number(item.unitPrice) || 0);
    const subtotal = Number.isFinite(Number(item.subtotal)) ? Math.max(0, Number(item.subtotal)) : unitPrice * item.quantity;
    return {
      item_name: item.garmentType,
      quantity: item.quantity,
      price: unitPrice,
      subtotal,
      metadata: { source: 'walk_in_laundry', garment_price_snapshot: true, modifiers: item.modifiers },
    };
  });

  return {
    id: `local:${record.clientRef}`,
    client_ref: record.clientRef,
    order_number: record.tagCode,
    customer_name: record.customerName,
    customer_phone: record.customerPhone,
    customer_address: record.customerAddress,
    status: statusForStage(workflowStage),
    workflow_stage: workflowStage,
    business_type: 'laundry',
    order_kind: 'service',
    total: record.total,
    subtotal: record.total,
    created_at: record.createdAt,
    updated_at: record.stageUpdatedAt || record.createdAt,
    service_metadata: serviceMetadata,
    notes: JSON.stringify(serviceMetadata),
    _laundrySyncStatus: record.syncStatus,
    _pickupSyncError: pickupConflict(record),
    _localClientRef: record.clientRef,
    order_items: pricedGarments,
  };
}

function pickupConflict(record: LocalLaundryRecord): string | undefined {
  if (!record.pendingPickupIds?.length || !record.lastSyncError) return;
  if (/^(Another phone has already recorded|This order has already closed)/.test(record.lastSyncError)) {
    return record.lastSyncError;
  }
}

export function mergeLaundryRecords(cloudOrders: any[], localRecords: LocalLaundryRecord[]): any[] {
  const localByClient = new Map(localRecords.map(record => [record.clientRef, record]));
  const localByTag = new Map(localRecords.map(record => [record.tagCode.toUpperCase(), record]));
  const matched = new Set<string>();

  const cloud = (cloudOrders || [])
    .filter(isWalkInLaundryOrder)
    .map(order => {
      const meta = order?.service_metadata && typeof order.service_metadata === 'object' ? order.service_metadata : {};
      const clientRef = String(order?.client_ref || meta?.client_ref || '');
      const tag = String(order?.order_number || meta?.tag_code || '').toUpperCase();
      const local = (clientRef && localByClient.get(clientRef)) || (tag && localByTag.get(tag));
      if (local) matched.add(local.clientRef);
      const pickups = mergeLaundryPickups(local?.pickups || [], readLaundryPickups(meta.pickups));
      // If the local copy has a newer unsynced stage, show it immediately rather
      // than letting the older cloud stage overwrite what staff just selected.
      if (local && local.syncStatus !== 'synced') {
        const localOrder = localLaundryRecordToOrder(local);
        if (local.cloudStageOnly) {
          return {
            ...order,
            workflow_stage: local.workflowStage,
            status: localOrder.status,
            service_metadata: {
              ...meta,
              workflow_stage: local.workflowStage,
              stage_history: local.stageHistory,
              stage_updated_at: local.stageUpdatedAt,
              packing: readLaundryPacking(meta.packing) ?? local.packing,
              pickups,
            },
            _localClientRef: local.clientRef,
            _laundrySyncStatus: 'pending',
            _pickupSyncError: pickupConflict(local),
          };
        }
        return { ...order, ...localOrder, id: order.id,
          service_metadata: { ...localOrder.service_metadata, pickups }, _laundrySyncStatus: 'pending' };
      }
      // Who may collect lives only on this phone, so it is carried across from
      // the local copy, or the Records list would lose it once the bundle syncs.
      const carried = local && (local.collectors?.length || local.collectedBy)
        ? { collectors: local.collectors, collected_by: local.collectedBy }
        : {};
      return {
        ...order,
        ...(pickups.length || Object.keys(carried).length
          ? { service_metadata: { ...meta, ...carried, ...(pickups.length ? { pickups } : {}) } }
          : {}),
        _laundrySyncStatus: 'synced',
        _localClientRef: local?.clientRef || clientRef || undefined,
      };
    });

  const localOnly = localRecords
    .filter(record => !matched.has(record.clientRef))
    .map(localLaundryRecordToOrder);

  return [...cloud, ...localOnly].sort(
    (a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime(),
  );
}

async function syncLaundryStage(accessCode: string, record: LocalLaundryRecord): Promise<{ order_id?: string; packing?: unknown; workflow_stage?: string; updated_at?: string } | null> {
  const stage = record.workflowStage || 'received';
  // The person who moved it to this stage, as this phone recorded at the time.
  const step = [...(record.stageHistory || [])].reverse().find(entry => entry.stage === stage);
  const who = step ? { name: step.by, role: step.role } : undefined;
  let { data, error } = await laundryDoor(accessCode, record.packing ? 'packing' : 'stage', {
    p_client_ref: record.clientRef,
    p_stage: stage,
    ...(record.packing ? { p_packing: record.packing } : {}),
  }, who);
  // The cloud has not got the packing door yet: the stage still goes up the
  // old way, and the packing stays on this phone until it has.
  if (record.packing && error?.code === 'PGRST202') {
    ({ data, error } = await laundryDoor(accessCode, 'stage', { p_client_ref: record.clientRef, p_stage: stage }, who));
  }
  if (error) throw error;
  return data || null;
}

/*
 * Sending bundles to the cloud, without hammering it.
 *
 * On 23 September 2026 one laptop sent the cloud 184,000 requests in 35
 * minutes - about a hundred a second, every one refused. A failed send was
 * written onto the bundle through the same path as a real edit, which
 * announced "a bundle changed", and LaundrySyncAgent sends on every change. A
 * single waiting bundle was caught by the in-flight guard; two or more set
 * each other off forever, with nothing in between to slow them down. It had
 * been that way since August, whenever the cloud said no.
 *
 * So now:
 *  - how a send went is written down without announcing it. Only a real edit -
 *    a new bundle, a stage moved - wakes the sync.
 *  - a run stops at the first failure that is about the shop or the line,
 *    because every other bundle would get the same answer.
 *  - after one, the background waits 30 seconds, then 1, 2, 5 and at most 10
 *    minutes. A send that works, or the phone coming back online, clears it.
 *  - one run per shop at a time. Edits made during it fold into one more run.
 *  - a shop the cloud has never heard of - most laundries run on the phone
 *    alone - is asked again in an hour, or when the app is next opened, rather
 *    than every half minute for as long as the app is open.
 *  - a bundle the cloud refuses on its own account (a tag another phone has
 *    already used, say) is set aside, so it neither stops the bundles behind it nor
 *    gets sent again until somebody changes it or the app is next opened.
 *
 * All of this lives in memory on purpose: opening the app again is always one
 * fresh try, never a lockout that outlives the problem.
 */

/** Answers about the shop, not the bundle. Every other bundle would get the same one. */
const OWNER_SIGN_IN = /^owner sign-in required$/i;
const SHOP_REFUSALS = /^(store not found|this store is not a laundry business|store is not active|store access code is required|owner sign-in required|worker pass: .+)$/i;

/*
 * Which door a bundle goes through.
 *
 * The counter opens the cloud's laundry doors with the shop's access code. A
 * worker's own phone never holds that code - it is also the password for
 * deleting the shop's records - so it opens its own doors with the 24-hour
 * pass from signing in (supabase/migrations/20261012115143_staff_laundry_doors).
 * Those doors check the pass, the phone and the worker's role every time and
 * then do exactly what the counter's door does.
 *
 * Their "no" comes back as an answer, not an error, so it is turned into the
 * shop-level refusal it is: a pass that has run out, a phone the owner has
 * revoked, a role that does not take laundry in. Bundles then wait on the
 * phone - for an hour, or until the worker signs in again - rather than each
 * one being set aside as if it were wrong.
 */
async function laundryDoor(
  code: string,
  kind: 'walkin' | 'stage' | 'run' | 'packing' | 'pickup',
  args: Record<string, unknown>,
  by?: { name?: string; role?: string },
): Promise<{ data: any; error: any }> {
  const normalized = normalizeAccessCode(code);
  const sharedRpc = kind === 'run' ? 'sync_laundry_run_details'
    : kind === 'packing' ? 'sync_laundry_packing_stage' : kind === 'pickup' ? 'sync_laundry_pickup' : null;
  if (!isWorkerCode(normalized)) {
    // Who moved it, from the shop's own phone. A worker's door takes the name
    // from the worker's pass instead, so nothing is sent from here for it.
    const who = (kind === 'stage' || kind === 'packing' || kind === 'pickup') && by?.name ? { p_by_name: by.name, p_by_role: by.role || null } : {};
    // The access code alone no longer opens these doors: the cloud also checks
    // that this phone is signed in as the owner (or a member the owner added).
    const rpc = sharedRpc || (kind === 'walkin' ? 'laundry_walkin_from_counter' : 'laundry_stage_from_counter');
    return (supabase as any).rpc(rpc, { p_access_code: normalized, ...args, ...who });
  }
  const session = readWorkerSession();
  if (!session) return { data: null, error: { code: 'P0001', message: 'Worker pass: expired' } };
  const rpc = sharedRpc || (kind === 'walkin' ? 'staff_laundry_walkin' : 'staff_laundry_stage');
  const { data, error } = await (supabase as any).rpc(rpc, {
    p_token: session.token, p_device_key: deviceKey(), ...args,
  });
  if (error) return { data, error };
  if (data && data.ok === false && data.error === 'expired') noteWorkerPassExpired(session.token);
  if (data && data.ok === false) return { data: null, error: { code: 'P0001', message: `Worker pass: ${data.error}` } };
  return { data, error: null };
}
const RETRY_WAITS_MS = [30_000, 60_000, 120_000, 300_000, 600_000];
const UNKNOWN_SHOP_WAIT_MS = 60 * 60_000;

interface SyncWait { until: number; failures: number; unknownShop: boolean }
/** Per shop: how long the background leaves the cloud alone. */
const waits = new Map<string, SyncWait>();
/** Per bundle: the version of it the cloud refused. */
const setAside = new Map<string, string>();
/** Per shop: the run in progress, and whether an edit arrived during it. */
const runs = new Map<string, Promise<void>>();
const runAgain = new Set<string>();

/** 'overtaken': it reached the cloud, but the bundle changed on the way and needs one more send. */
type SendOutcome = 'sent' | 'overtaken' | 'nothing-to-send' | 'busy' | 'offline' | 'set-aside' | 'failed';

function isWaiting(code: string): boolean {
  return (waits.get(code)?.until || 0) > Date.now();
}

/** The bundle as the counter last left it: everything except how its sends went. */
function bundleVersion(record: LocalLaundryRecord): string {
  const { syncStatus: _status, syncedAt: _at, cloudOrderId: _cloud, lastSyncError: _error, runSynced: _run, ...content } = record;
  return JSON.stringify(content);
}

/** Writes down how a send went, without waking the sync - and without writing at all when nothing changed. */
function noteSend(code: string, clientRef: string, updates: Partial<LocalLaundryRecord>): LocalLaundryRecord | null {
  const current = getLocalLaundryRecord(code, clientRef);
  if (!current) return null;
  if (Object.entries(updates).every(([field, value]) => (current as any)[field] === value)) return current;
  return updateLocalRecord(code, clientRef, updates, false);
}

function noteFailure(code: string, clientRef: string, sent: LocalLaundryRecord, error: any): SendOutcome {
  const message = String(error?.message || '').trim() || 'Sync failed';
  const answeredByCloud = error?.code === 'P0001';
  if (answeredByCloud && !SHOP_REFUSALS.test(message)) {
    setAside.set(`${code}:${clientRef}`, bundleVersion(sent));
    noteSend(code, clientRef, { lastSyncError: message });
    return 'set-aside';
  }
  const failures = (waits.get(code)?.failures || 0) + 1;
  // "Owner sign-in required" is the cloud knowing the shop but not this phone's
  // sign-in. It ends as soon as the owner signs in, so it waits like a network
  // failure rather than the hour a shop the cloud has never heard of waits.
  const unknownShop = answeredByCloud && !OWNER_SIGN_IN.test(message);
  waits.set(code, {
    failures,
    unknownShop,
    until: Date.now() + (unknownShop ? UNKNOWN_SHOP_WAIT_MS : RETRY_WAITS_MS[Math.min(failures, RETRY_WAITS_MS.length) - 1]),
  });
  noteSend(code, clientRef, { lastSyncError: message });
  return 'failed';
}

/**
 * Back online: whatever stood between the phone and the cloud may be gone. What
 * the cloud itself answered about the shop has not changed, so that wait stays.
 */
export function clearLaundrySyncWait(accessCode: string): void {
  const code = normalizeAccessCode(accessCode);
  if (!waits.get(code)?.unknownShop) waits.delete(code);
}

/**
 * A worker has just signed in: the pass their bundles were waiting for is
 * here, so the wait is over and the bundles can go.
 */
export function resumeWorkerLaundry(accessCode: string): Promise<void> {
  const code = normalizeAccessCode(accessCode);
  waits.delete(code);
  return syncPendingLaundryRecords(code);
}

/**
 * One bundle, because somebody just did something to it at the counter.
 *
 * It gets its own try even while the background is waiting out a failure -
 * the cloud may be back, and it costs one request per thing a person did. Not
 * for a shop the cloud has said it does not know: recording a bundle does not
 * change that.
 */
export async function syncLaundryRecord(accessCode: string, clientRef: string): Promise<boolean> {
  const code = normalizeAccessCode(accessCode);
  const wait = waits.get(code);
  if (wait?.unknownShop && wait.until > Date.now()) return false;
  const outcome = await sendLaundryRecord(code, clientRef);
  // It works again, so what was waiting behind the failure can go too - and a
  // bundle that changed on its way goes again with the change.
  if ((outcome === 'sent' && wait) || outcome === 'overtaken') void syncPendingLaundryRecords(code).catch(() => {});
  return outcome === 'sent' || outcome === 'overtaken' || outcome === 'nothing-to-send';
}

function needsRunSync(record: LocalLaundryRecord): boolean {
  return (record.fulfillment === 'pickup' || record.fulfillment === 'delivery') && !record.runSynced;
}

async function syncRunDetails(code: string, record: LocalLaundryRecord): Promise<boolean> {
  if (!needsRunSync(record)) return !!record.runSynced;
  const last = record.runEvents?.[record.runEvents.length - 1];
  const { error, data } = await laundryDoor(code, 'run', {
    p_client_ref: record.clientRef,
    p_run: {
      fulfillment: record.fulfillment,
      run_status: record.runStatus,
      run_address: record.runAddress,
      run_landmark: record.runLandmark,
      delivery_fee: record.deliveryFee,
      run_at: last?.at,
      run_by: last?.by,
    },
  });
  if (error?.code === 'PGRST202') return false; // The server is still on the older release.
  if (error || !data?.ok) throw error || new Error('Could not save delivery details.');
  return true;
}

/** What the cloud is sent for a new job, the same from the page and from the background. */
function walkinArgs(record: LocalLaundryRecord): Record<string, unknown> {
  return {
    p_client_ref: record.clientRef,
    p_tag_code: record.tagCode,
    p_customer_name: record.customerName,
    p_customer_phone: record.customerPhone,
    p_service_id: record.serviceId,
    p_service_name: record.serviceName,
    p_pricing: record.pricing,
    p_billing_quantity: record.billingQuantity,
    p_total: record.total,
    p_notes: JSON.stringify({
      instructions: record.notes,
      customer_address: record.customerAddress || '',
      promised_for: record.promisedFor || '',
      wash_method_id: record.washMethodId || '',
      wash_method_name: record.washMethodName || '',
      dry_method_id: record.dryMethodId || '',
      dry_method_name: record.dryMethodName || '',
      ...(record.listPrice ? { list_price: record.listPrice } : {}),
      ...(record.emergencyFee ? { emergency_fee: record.emergencyFee } : {}),
      ...(record.recordedByName ? { recorded_by_name: record.recordedByName, recorded_by_role: record.recordedByRole || '' } : {}),
    }),
    p_garments: record.garments.map(item => ({
      garment_type: item.garmentType,
      quantity: item.quantity,
      unit_price: Math.max(0, Number(item.unitPrice) || 0),
      subtotal: Number.isFinite(Number(item.subtotal)) ? Math.max(0, Number(item.subtotal)) : Math.max(0, Number(item.unitPrice) || 0) * item.quantity,
    })),
  };
}

/**
 * A worker's new job, also handed to the service worker, so it still goes if
 * the app is closed or frozen before the page's own send does. Asked to wake
 * only when this page cannot send it now; while the app is open the page
 * sends it, and LaundrySyncAgent asks again when the app is put away.
 */
function keepForBackground(code: string, record: LocalLaundryRecord, offline: boolean): void {
  if (!isWorkerCode(code) || record.syncStatus === 'synced' || record.cloudStageOnly) return;
  const session = readWorkerSession();
  if (!session) return;
  void keepInOutbox(outboxKey(code, record.clientRef), {
    rpc: 'staff_laundry_walkin',
    args: { p_token: session.token, p_device_key: deviceKey(), ...walkinArgs(record) },
    at: new Date().toISOString(),
  }).then(() => { if (offline) return askForBackgroundSend(); });
}

async function sendLaundryRecord(normalized: string, clientRef: string): Promise<SendOutcome> {
  const key = `${normalized}:${clientRef}`;
  if (inflight.has(key)) return 'busy';

  const record = getLocalLaundryRecord(normalized, clientRef);
  if (!record || (record.syncStatus === 'synced' && !needsRunSync(record))) return 'nothing-to-send';
  const offline = typeof navigator !== 'undefined' && !navigator.onLine;
  keepForBackground(normalized, record, offline);
  if (offline) return 'offline';

  inflight.add(key);
  try {
    if (record.syncStatus === 'synced') {
      const runSynced = await syncRunDetails(normalized, record);
      const current = getLocalLaundryRecord(normalized, clientRef);
      if (current && bundleVersion(current) !== bundleVersion(record)) return 'overtaken';
      if (!runSynced) {
        setAside.set(key, bundleVersion(record));
        return 'set-aside';
      }
      noteSend(normalized, clientRef, { runSynced });
      return 'sent';
    }
    const { data, error } = record.cloudStageOnly ? { data: null, error: null } : await laundryDoor(normalized, 'walkin', walkinArgs(record));
    // The cloud answered for this job - yes or no - so the background has nothing to send.
    if (!record.cloudStageOnly && (!error || error.code)) void dropFromOutbox(outboxKey(normalized, clientRef));

    if (error) return noteFailure(normalized, clientRef, record, error);

    const pendingPickups = (record.pickups || []).filter(pickup => record.pendingPickupIds?.includes(pickup.id));
    let pickupData: { order_id?: string; pickups?: unknown; workflow_stage?: string; updated_at?: string } | undefined;
    // The pickup can advance a waiting order to Ready. Send any local
    // packing decision with that stage before registering the first visit.
    const readyData = pendingPickups.length && !record.pickupOnly && record.packing
      ? await syncLaundryStage(normalized, { ...record, workflowStage: 'ready' }) : null;
    for (const pickup of pendingPickups) {
      const { data: reply, error: failed } = await laundryDoor(normalized, 'pickup', {
        p_client_ref: clientRef, p_pickup: pickup,
      }, { name: pickup.by });
      if (failed || !reply?.ok) throw failed || new Error('Could not sync pickup');
      pickupData = reply;
    }
    const stageData = pickupData && record.workflowStage === 'ready'
      ? { ...readyData, ...pickupData }
      : await syncLaundryStage(normalized, record);
    const runSynced = await syncRunDetails(normalized, record);
    const cloudOrderId = String(stageData?.order_id || pickupData?.order_id || data?.order_id || record.cloudOrderId || '');
    /*
     * Somebody moved the bundle on while this was on its way - a stage tapped,
     * a run started, a number added. The cloud has the older copy. Marking it
     * done here would have left the cloud on the old stage for good while the
     * phone showed the new one, so it stays waiting for one more send.
     */
    const current = getLocalLaundryRecord(normalized, clientRef);
    const overtaken = Boolean(current && bundleVersion(current) !== bundleVersion(record));
    const packing = readLaundryPacking(stageData?.packing);
    const cloudStage = stageData?.workflow_stage;
    const updated = noteSend(normalized, clientRef, {
      ...(overtaken ? {} : { syncStatus: 'synced' as LaundrySyncStatus, syncedAt: new Date().toISOString(), ...(runSynced ? { runSynced } : {}) }),
      cloudOrderId,
      ...(!overtaken && packing ? { packing } : {}),
      ...(!overtaken && pickupData ? { pickups: mergeLaundryPickups(record.pickups || [], readLaundryPickups(pickupData.pickups)), pendingPickupIds: [], pickupOnly: false } : {}),
      ...(!overtaken && (packing || pickupData) && cloudStage && isLaundryWorkflowStage(cloudStage)
        ? { workflowStage: cloudStage, stageUpdatedAt: stageData?.updated_at || record.stageUpdatedAt } : {}),
      lastSyncError: undefined,
    });
    waits.delete(normalized);
    setAside.delete(key);

    if (typeof window !== 'undefined' && cloudOrderId) {
      window.dispatchEvent(new CustomEvent('storeflow:order-created', { detail: { orderId: cloudOrderId } }));
    }
    emit(LAUNDRY_SYNC_CHANGED_EVENT, updated || record);
    return overtaken ? 'overtaken' : 'sent';
  } catch (error: any) {
    return noteFailure(normalized, clientRef, record, error);
  } finally {
    inflight.delete(key);
  }
}

export interface ServiceChangeInput {
  serviceId: string;
  serviceName: string;
  pricing: string;
  billingQuantity: number;
  total: number;
  garments: LaundryGarmentSelection[];
  reason: string;
}

/**
 * Moves a bundle to another service, with the reason.
 *
 * A bundle still waiting on this phone just changes here and goes up as it
 * now is. One the cloud already has is changed there - one call, and only
 * online, so two phones never hold different prices for the same clothes.
 * Returns the bundle as the cloud now has it, for the screen to show.
 */
export async function changeLaundryService(
  accessCode: string,
  clientRef: string,
  input: ServiceChangeInput,
): Promise<{ order?: any; error?: string }> {
  const code = normalizeAccessCode(accessCode);
  const reason = input.reason.trim().slice(0, 200);
  if (!reason) return { error: 'Say why the service is changing.' };
  const actor = currentActor();
  const local = getLocalLaundryRecord(code, clientRef);
  const garments = input.garments.map(item => ({ ...item }));
  const change: ServiceChange = {
    at: new Date().toISOString(),
    from: local?.serviceName,
    to: input.serviceName,
    fromTotal: local?.total ?? 0,
    toTotal: Math.max(0, input.total),
    reason,
    by: actor.name || undefined,
    role: actor.role || undefined,
  };
  const keepHere = () => local && updateLocalRecord(code, clientRef, {
    serviceId: input.serviceId,
    serviceName: input.serviceName,
    pricing: input.pricing,
    billingQuantity: input.billingQuantity,
    total: Math.max(0, input.total),
    garments,
    listPrice: undefined,
    serviceChanges: [...(local.serviceChanges || []), change].slice(-10),
  });

  if (local && local.syncStatus !== 'synced' && !local.cloudOrderId) {
    keepHere();
    return {};
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) return { error: 'Connect to the internet to change this bundle.' };

  const args = {
    p_client_ref: clientRef,
    p_service_id: input.serviceId,
    p_service_name: input.serviceName,
    p_pricing: input.pricing,
    p_billing_quantity: input.billingQuantity,
    p_total: Math.max(0, input.total),
    p_garments: garments.map(item => ({
      garment_type: item.garmentType,
      quantity: item.quantity,
      unit_price: Math.max(0, Number(item.unitPrice) || 0),
      subtotal: Math.max(0, Number(item.subtotal) || 0),
    })),
    p_reason: reason,
  };
  let order: any = null;
  if (isWorkerCode(code)) {
    const session = readWorkerSession();
    if (!session) return { error: 'Sign in again with your PIN.' };
    const { data, error } = await (supabase as any).rpc('staff_change_laundry_service', { p_token: session.token, p_device_key: deviceKey(), ...args });
    if (error) return { error: String(error.message || 'Could not change it. Try again.') };
    if (data?.ok === false && data.error === 'expired') noteWorkerPassExpired(session.token);
    if (!data?.ok) return { error: data?.error === 'not_allowed' ? 'Your role cannot change bundles.' : 'Sign in again with your PIN.' };
    order = data.order;
  } else {
    const { data, error } = await (supabase as any).rpc('laundry_service_from_counter', {
      p_access_code: code, ...args, p_by_name: actor.name || null, p_by_role: actor.role || null,
    });
    if (error) return { error: String(error.message || 'Could not change it. Try again.') };
    order = data;
  }
  keepHere();
  return { order };
}

export interface CustomerChangeInput {
  customerName: string;
  customerPhone: string;
  /** The customer it now belongs to, when picked from the list. */
  customerId?: string;
}

/**
 * Moves a bundle to the right customer - taken in under the wrong name.
 *
 * Like changing the service: a bundle still waiting on this phone just
 * changes here and goes up as it now is; one the cloud already has is
 * changed there, online, so every phone shows the same person.
 */
export async function changeLaundryCustomer(
  accessCode: string,
  clientRef: string,
  input: CustomerChangeInput,
): Promise<{ order?: any; error?: string }> {
  const code = normalizeAccessCode(accessCode);
  const name = String(input.customerName || '').trim().slice(0, 120);
  const phone = String(input.customerPhone || '').trim().slice(0, 40);
  if (!name) return { error: "Type the right customer's name." };
  const local = getLocalLaundryRecord(code, clientRef);
  const keepHere = (pending: boolean) => local && updateLocalRecord(code, clientRef, {
    customerName: name,
    customerPhone: phone,
    customerId: input.customerId || undefined,
    ...(pending ? { syncStatus: 'pending' as LaundrySyncStatus } : {}),
  });

  if (local && local.syncStatus !== 'synced' && !local.cloudOrderId) {
    keepHere(true);
    return {};
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) return { error: 'Connect to the internet to change this bundle.' };
  // A worker's phone goes through its own door; the cloud keeps who moved it.
  if (isWorkerCode(code)) {
    const session = readWorkerSession();
    if (!session) return { error: 'Sign in again with your PIN.' };
    const { data, error } = await (supabase as any).rpc('staff_change_laundry_customer', {
      p_token: session.token, p_device_key: deviceKey(), p_client_ref: clientRef,
      p_customer_name: name, p_customer_phone: phone, p_customer_id: input.customerId || null,
    });
    if (error) return { error: String(error.message || 'Could not change it. Try again.') };
    if (data?.ok === false && data.error === 'expired') noteWorkerPassExpired(session.token);
    if (!data?.ok) return { error: data?.error === 'not_allowed' ? 'Your role cannot change bundles.' : 'Sign in again with your PIN.' };
    keepHere(false);
    return { order: data.order };
  }

  const actor = currentActor();
  const { data, error } = await (supabase as any).rpc('laundry_customer_from_counter', {
    p_access_code: code,
    p_client_ref: clientRef,
    p_customer_name: name,
    p_customer_phone: phone,
    p_customer_id: input.customerId || null,
    p_by_name: actor.name || null,
    p_by_role: actor.role || null,
  });
  if (error) return { error: String(error.message || 'Could not change it. Try again.') };
  keepHere(false);
  return { order: data };
}

export async function savePartialLaundryPickup(
  accessCode: string,
  observed: LocalLaundryRecord,
  pickup: LaundryPickup,
  saveWithPayment?: (write: readonly [string, string]) => Promise<void>,
): Promise<boolean> {
  const current = getLocalLaundryRecords(accessCode);
  const clientRef = observed.clientRef;
  const local = current.find(order => order.clientRef === clientRef);
  const stage = local?.syncStatus === 'pending' ? local.workflowStage : observed.workflowStage;
  const pickups = mergeLaundryPickups(local?.pickups || [], observed.pickups || []);
  if (stage !== 'ready' || !canHandOverSome(observed.garments.map(item => ({
    garment: item.garmentType, quantity: item.quantity,
  })), pickups, pickup.lines)) return false;

  const updated: LocalLaundryRecord = {
    ...(local || observed),
    workflowStage: 'ready',
    ...(local ? {} : { cloudStageOnly: true }),
    pickups: mergeLaundryPickups(pickups, [pickup]),
    pendingPickupIds: [...(local?.pendingPickupIds || []), pickup.id],
    pickupOnly: local?.syncStatus === 'pending' ? local.pickupOnly : Boolean(observed.cloudOrderId || local?.cloudOrderId),
    syncStatus: 'pending',
    lastSyncError: undefined,
  };
  const records = local ? current.map(order => order.clientRef === clientRef ? updated : order) : [updated, ...current];
  const write = [laundryLocalStorageKey(accessCode), serializeLaundryRecords(records)] as const;
  if (saveWithPayment) await saveWithPayment(write);
  else await shopStorage.setItemDurably(...write);
  emit(LAUNDRY_LOCAL_CHANGED_EVENT, updated);
  emit(LAUNDRY_SYNC_CHANGED_EVENT, updated);
  void syncLaundryRecord(accessCode, clientRef).catch(() => {});
  return true;
}

export async function updateLaundryOrderStage(
  accessCode: string,
  order: any,
  stage: LaundryWorkflowStage,
  options?: { packing?: LaundryPacking; cloudRecord: LocalLaundryRecord },
): Promise<boolean> {
  const clientRef = String(order?._localClientRef || order?.client_ref || order?.service_metadata?.client_ref || '');
  if (!clientRef || !isLaundryWorkflowStage(stage)) return false;

  const local = getLocalLaundryRecord(accessCode, clientRef);
  const cloudRecord = options?.cloudRecord;
  const base = local || (cloudRecord?.cloudOrderId
    && ((stage === 'ready' && options?.packing) || (stage === 'collected' && cloudRecord.pickups?.length))
    ? { ...cloudRecord, clientRef, cloudStageOnly: true } : null);
  if (base) {
    const priorPacking = readLaundryPacking(order?.service_metadata?.packing) ?? base.packing;
    const packing = priorPacking ?? (stage === 'ready' && base.workflowStage !== 'ready' && base.workflowStage !== 'collected'
      ? readLaundryPacking(options?.packing) : undefined);
    const updated = { ...base, ...localLaundryStageUpdate(base, stage), pickupOnly: false, ...(packing ? { packing } : {}) };
    const current = getLocalLaundryRecords(accessCode);
    const records = local ? current.map(record => record.clientRef === clientRef ? updated : record) : [...current, updated];
    try {
      await shopStorage.setItemDurably(laundryLocalStorageKey(accessCode), serializeLaundryRecords(records));
    } catch {
      return false;
    }
    emit(LAUNDRY_LOCAL_CHANGED_EVENT, updated);
    emit(LAUNDRY_SYNC_CHANGED_EVENT, updated);
    syncLaundryRecord(accessCode, clientRef).catch(() => {});
    return true;
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) return false;
  const actor = currentActor();
  const { data, error } = await laundryDoor(accessCode, 'stage', {
    p_client_ref: clientRef,
    p_stage: stage,
  }, { name: actor.name, role: actor.role });
  if (error) return false;
  if (typeof window !== 'undefined' && data?.order_id) {
    window.dispatchEvent(new CustomEvent('storeflow:order-created', { detail: { orderId: data.order_id } }));
  }
  // Show the new step at once. A worker's phone only fetches bundles every few
  // minutes, so the card kept its old step and looked untapped (Dec 31).
  if (typeof window !== 'undefined' && order?.id) {
    const status = stage === 'collected' ? 'Completed' : stage === 'ready' ? 'Ready' : order.status;
    window.dispatchEvent(new CustomEvent(BUNDLE_REPLACED_EVENT, {
      detail: { order: { id: order.id, workflow_stage: data?.workflow_stage || stage, status, updated_at: data?.updated_at || new Date().toISOString() } },
    }));
  }
  return true;
}

/**
 * Everything waiting to go, in the background. One run per shop at a time: a
 * call made while one is going joins it, and asks for one more pass once it
 * ends, so an edit made mid-run is not missed.
 */
export function syncPendingLaundryRecords(accessCode: string): Promise<void> {
  const code = normalizeAccessCode(accessCode);
  const running = runs.get(code);
  if (running) {
    runAgain.add(code);
    return running;
  }
  const run = (async () => {
    try {
      do {
        runAgain.delete(code);
        await sendWaitingBundles(code);
      } while (runAgain.has(code));
    } finally {
      runs.delete(code);
    }
  })();
  runs.set(code, run);
  return run;
}

async function sendWaitingBundles(code: string): Promise<void> {
  if (isWaiting(code)) return;
  for (const record of getLocalLaundryRecords(code)) {
    if (record.syncStatus === 'synced' && !needsRunSync(record)) continue;
    if (setAside.get(`${code}:${record.clientRef}`) === bundleVersion(record)) continue;
    const outcome = await sendLaundryRecord(code, record.clientRef);
    // Changed on its way: one more pass sends the newer copy.
    if (outcome === 'overtaken') runAgain.add(code);
    // Stop at the first answer about the shop or the line: the rest would get it too.
    if (outcome === 'failed' || outcome === 'offline' || isWaiting(code)) return;
  }
}
