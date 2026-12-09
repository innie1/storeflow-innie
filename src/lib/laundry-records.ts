/**
 * One laundry bundle, read the same way everywhere.
 *
 * This lived inside LaundryWorkspace, which meant the workspace was the only
 * screen that knew what "late" or "ready" or "still owed" meant. Anything else
 * wanting those counts - the home screen, most obviously - would have had to
 * work them out again, and two answers to one question is how a shop stops
 * trusting the number.
 *
 * Nothing here is new. It is the workspace's own logic, moved to where more
 * than one screen can reach it.
 */

import type { StoreData } from '@/types/store';
import { getLaundryRecordSearchText, parseLaundryRecordMetadata } from '@/lib/laundry-workspace';
import { describeDue, type DueLabel } from '@/lib/laundry-due';
import { cloudBundleBalance, laundryBalance, laundryPaymentLines, laundryTenderSummary, type LaundryPaymentLine } from '@/lib/laundry-money';
import { LAUNDRY_SETTLED_STAGES, LAUNDRY_WORKFLOW_STAGES, type LaundryStageStep, type LaundryWorkflowStage } from '@/lib/laundry-offline';
import { buildLaundryWhatsAppPayload } from '@/lib/laundry-whatsapp';
import type { LaundryFulfillment, LaundryRunStatus } from '@/lib/laundry-runs';
import { bundleModifiers } from '@/lib/laundry-modifiers';
import { getPromisedTime } from '@/lib/business-insights';
import { pickupPieces, readLaundryPickups, type LaundryPickup } from '@/lib/laundry-pickup';

export interface DecoratedRecord {
  order: any;
  key: string;
  tagCode: string;
  customerName: string;
  customerPhone: string;
  serviceName: string;
  garmentSummary: string;
  pieceCount: number;
  pickups: LaundryPickup[];
  pickupPieces: ReturnType<typeof pickupPieces>;
  stage: LaundryWorkflowStage;
  statusLabel: string;
  due: DueLabel | null;
  /** Still owed on this bundle, 0 when settled. */
  balance: number;
  /** Each lot of money received on it, and who received it. */
  payments: LaundryPaymentLine[];
  clientRef: string;
  /** Free-text shelf or rack, as the attendant wrote it at drop-off. */
  shelfLocation?: string;
  recordedByName?: string;
  recordedByRole?: string;
  /** Every move along the wash after it was taken in, with who made it. */
  steps: LaundryStageStep[];
  /** Walk-in, collected from the customer, or delivered back. */
  fulfillment?: LaundryFulfillment;
  /** The journey, which is not the wash stage. */
  runStatus?: LaundryRunStatus;
  /** Every instruction in the bundle, said once. */
  modifiers: string[];
  /** Other people allowed to collect, as kept on this phone. */
  collectors?: { name: string; phone?: string }[];
  /** Who it was handed to, when it was not the customer. */
  collectedBy?: string;
  synced: boolean;
  whatsapp: ReturnType<typeof buildLaundryWhatsAppPayload>;
  total: number;
  createdAt: number;
  promisedAt: number | null;
  overdue: boolean;
  address: string;
  washMethod: string;
  dryMethod: string;
  searchText: string;
}

/**
 * The bundle's moves, as the cloud or this phone kept them, oldest first.
 * Anything malformed is dropped rather than shown half-read.
 */
export function readStageSteps(raw: unknown, statusHistory?: unknown): LaundryStageStep[] {
  const named = (Array.isArray(raw) ? raw : [])
    .filter((step: any) => step && LAUNDRY_WORKFLOW_STAGES.some(item => item.id === step.stage) && Number.isFinite(Date.parse(String(step.at))))
    .map((step: any) => ({
      stage: step.stage,
      at: String(step.at),
      by: step.by ? String(step.by) : undefined,
      role: step.role ? String(step.role) : undefined,
    }))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  /*
   * Moves from before names were kept. The cloud has recorded the time of each
   * status change on every order all along (orders.status_history), so an old
   * bundle still shows when it moved - not who moved it, which was never kept.
   * "Preparing" covered washing, drying and ironing alike, so it says only
   * that the work was under way.
   */
  const firstNamed = named.length ? Date.parse(named[0].at) : Infinity;
  const stageFor: Record<string, { stage: LaundryWorkflowStage; label?: string }> = {
    Preparing: { stage: 'washing', label: 'In progress' },
    Ready: { stage: 'ready' },
    Completed: { stage: 'collected' },
  };
  const earlier: LaundryStageStep[] = (Array.isArray(statusHistory) ? statusHistory : [])
    .filter((step: any) => step && stageFor[String(step.status)] && Number.isFinite(Date.parse(String(step.at))) && Date.parse(String(step.at)) < firstNamed - 1000)
    .map((step: any) => ({ ...stageFor[String(step.status)], at: String(step.at) }));
  return [...earlier.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)), ...named];
}

/**
 * Who did what to this bundle, start to finish: taken in, then every move.
 * A step from before names were kept simply has no name.
 */
export function bundleTimeline(record: Pick<DecoratedRecord, 'createdAt' | 'recordedByName' | 'steps'> & { payments?: LaundryPaymentLine[]; pickups?: LaundryPickup[] }): { label: string; at: number; by?: string }[] {
  const label = (stage: string) => stage === 'collected'
    ? 'Handed over'
    : (LAUNDRY_WORKFLOW_STAGES.find(item => item.id === stage)?.label || stage);
  const taken = record.createdAt ? [{ label: 'Taken in', at: record.createdAt, by: record.recordedByName }] : [];
  return [
    ...taken,
    ...record.steps.filter(step => step.stage !== 'received').map(step => ({ label: step.label || label(step.stage), at: Date.parse(step.at), by: step.by })),
    ...(record.pickups || []).map(pickup => ({
      label: 'Handed back ' + pickup.lines.map(line => [line.quantity, line.garment].join(' ')).join(', '),
      at: Date.parse(pickup.at),
      by: pickup.by,
    })),
    ...(record.payments || []).map(payment => ({ label: `Received ₦${payment.amount.toLocaleString()}`, at: Date.parse(payment.at), by: payment.by })),
  ].sort((a, b) => (a.at || 0) - (b.at || 0));
}

export function decorateRecord(order: any, store: StoreData): DecoratedRecord {
  const meta = parseLaundryRecordMetadata(order);
  const items = order.order_items || [];
  const garments = items.filter((item: any) => !item?.metadata?.charge_line);
  const stageRaw = String(order.workflow_stage || 'received').toLowerCase() as LaundryWorkflowStage;
  const clientRef = String(order._localClientRef || order.client_ref || order?.service_metadata?.client_ref || '');
  const stage = LAUNDRY_WORKFLOW_STAGES.some(item => item.id === stageRaw) ? stageRaw : 'received';
  const promisedValue = getPromisedTime(order);
  const promisedDate = promisedValue ? new Date(promisedValue) : null;
  const promisedAt = promisedDate && Number.isFinite(promisedDate.getTime()) ? promisedDate.getTime() : null;
  const pickups = readLaundryPickups(meta.pickups);
  const pieces = pickupPieces(garments.map((item: any) => ({ garment: String(item.item_name || ''), quantity: Number(item.quantity) })), pickups);
  const createdDate = order.created_at ? new Date(order.created_at) : null;
  const baseServiceName = meta.service_name || items.find((item: any) => item?.metadata?.charge_line)?.item_name || 'Laundry service';
  const tender = laundryTenderSummary(store, clientRef || String(meta.tag_code || meta.receipt_number || order.order_number || ''));
  const serviceName = tender?.change
    ? `${baseServiceName} · Gave ₦${tender.tendered.toLocaleString()} · Change ₦${tender.change.toLocaleString()}`
    : baseServiceName;

  return {
    order,
    key: String(order._localClientRef || order.client_ref || order.id || ''),
    tagCode: String(meta.tag_code || meta.receipt_number || order.order_number || '—').toUpperCase(),
    customerName: order.customer_name || 'Walk-in Customer',
    shelfLocation: meta.shelf_location || undefined,
    fulfillment: meta.fulfillment || undefined,
    runStatus: meta.run_status || undefined,
    modifiers: bundleModifiers(garments.map((item: any) => item?.metadata || {})),
    collectors: Array.isArray(meta.collectors)
      ? meta.collectors.filter((entry: any) => entry && String(entry.name || '').trim())
      : [],
    collectedBy: meta.collected_by || undefined,
    recordedByName: meta.recorded_by_name || undefined,
    recordedByRole: meta.recorded_by_role || undefined,
    steps: readStageSteps(meta.stage_history, order.status_history),
    customerPhone: order.customer_phone || '',
    serviceName,
    garmentSummary: meta.garment_summary
      || garments.map((item: any) => `${Number(item.quantity || 0)} ${item.item_name || 'item'}`).join(', '),
    pieceCount: Number(meta.garment_count || 0)
      || garments.reduce((sum: number, item: any) => sum + Number(item.quantity || 0), 0),
    stage,
    pickups,
    pickupPieces: pieces,
    statusLabel: stage === 'ready' && pickups.length ? 'Partly collected' : String(order.workflow_stage || order.status || 'Received').replace(/_/g, ' '),
    synced: order._laundrySyncStatus === 'synced',
    whatsapp: buildLaundryWhatsAppPayload(store, order),
    total: Number(order.total || 0),
    createdAt: createdDate && Number.isFinite(createdDate.getTime()) ? createdDate.getTime() : 0,
    promisedAt,
    overdue: promisedAt !== null && promisedAt < Date.now() && !LAUNDRY_SETTLED_STAGES.includes(stage),
    clientRef,
    // A worker's phone only has what it took itself; the cloud knows the rest.
    balance: cloudBundleBalance(store, clientRef, order) ?? laundryBalance(store, clientRef),
    payments: laundryPaymentLines(store, clientRef, order),
    // Ready or collected, nothing is due. Measuring it from the promised time
    // made every finished bundle read "Due in 1m".
    due: LAUNDRY_SETTLED_STAGES.includes(stage) ? null : describeDue(promisedAt),
    address: meta.customer_address || '',
    washMethod: meta.wash_method_name || '',
    dryMethod: meta.dry_method_name || '',
    searchText: getLaundryRecordSearchText(order),
  };
}
