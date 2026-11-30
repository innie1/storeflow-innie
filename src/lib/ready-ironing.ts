import type { ExpensePaidFrom, PieceWorkEntry, StaffMember, StoreData } from '@/types/store';
import type { LocalLaundryRecord } from '@/lib/laundry-offline';
import { isPerPieceWorker, payWorker, pieceRate, recordPieceWork, remainingForTask } from '@/lib/piece-work';

export type IroningBundle = Pick<LocalLaundryRecord, 'clientRef' | 'tagCode' | 'customerName' | 'serviceId' | 'serviceName' | 'garments' | 'workflowStage' | 'stageHistory'>;

const normalize = (name: string) => name.trim().toLowerCase();
const money = (amount: number) => Math.round(amount * 100) / 100;

type IroningWork = Pick<IroningBundle, 'clientRef' | 'tagCode' | 'customerName' | 'garments'> & { serviceId?: string; serviceName?: string };

export function includesIroning(bundle: Pick<IroningWork, 'serviceId' | 'serviceName'>): boolean {
  const id = normalize(bundle.serviceId || '').replace(/_/g, '-');
  const name = normalize(bundle.serviceName || '').replace(/[-_]/g, ' ');
  if (id === 'wash-only' || /^(wash(?:ing)?\s+only|only\s+wash(?:ing)?|wash\s+and\s+fold)\b/.test(name)) return false;
  return ['wash-iron', 'iron-only', 'full-service'].includes(id) || /\b(full\s+service|iron(?:ing)?|press(?:ing)?)\b/.test(name);
}

export function ironingRemaining(store: Pick<StoreData, 'pieceWork' | 'ironingClaims'>, bundle: IroningWork) {
  if (!includesIroning(bundle)) return [];
  const shared = new Map<string, number>();
  for (const claim of store.ironingClaims || []) {
    if (claim.clientRef !== bundle.clientRef) continue;
    const key = normalize(claim.garmentType);
    shared.set(key, (shared.get(key) || 0) + (Number(claim.quantity) || 0));
  }
  return remainingForTask(store, bundle, 'ironing')
    .map(item => ({ garmentType: item.garmentType, quantity: item.remaining - (shared.get(normalize(item.garmentType)) || 0) }))
    .filter(item => item.quantity > 0);
}

export function confirmIroning(store: StoreData, worker: StaffMember, bundle: IroningWork, items: { garmentType: string; quantity: number }[]) {
  if (!isPerPieceWorker(worker)) return store;
  const remaining = new Map(ironingRemaining(store, bundle).map(item => [normalize(item.garmentType), item]));
  const requested = new Map<string, number>();
  for (const item of items) {
    const key = normalize(item.garmentType);
    if (item.quantity > 0 && Number.isInteger(item.quantity)) requested.set(key, (requested.get(key) || 0) + item.quantity);
  }
  if (!requested.size || [...requested].some(([key, quantity]) => quantity > (remaining.get(key)?.quantity || 0))) return store;
  return recordPieceWork(store, {
    worker, task: 'ironing',
    record: { ...bundle, garments: bundle.garments || [] },
    items: [...requested].map(([key, quantity]) => ({ garmentType: remaining.get(key)!.garmentType, quantity })),
  });
}

export function firstReadyAt(bundle: IroningBundle): number | null {
  if (bundle.workflowStage !== 'ready' && bundle.workflowStage !== 'collected') return null;
  const times = (bundle.stageHistory || []).filter(step => step.stage === 'ready').map(step => Date.parse(step.at)).filter(Number.isFinite);
  if (times.length) return Math.min(...times);
  return null;
}

export function readyIroning(store: StoreData, worker: StaffMember, bundles: IroningBundle[], from: number, to: number) {
  const orders = new Map(bundles.filter(includesIroning).map(bundle => [bundle.clientRef, bundle]));
  const paid = new Set((store.workerPayments || []).filter(payment => payment.workerId === worker.id).flatMap(payment => payment.pieceWorkIds || []));
  const claims = (store.pieceWork || []).filter(entry => entry.task === 'ironing');
  const overbooked = new Set<string>();
  const counts = new Map<string, Map<string, number>>();
  for (const entry of [...claims, ...(store.ironingClaims || [])]) {
    if (!orders.has(entry.clientRef)) continue;
    const orderCounts = counts.get(entry.clientRef) || new Map();
    const key = normalize(entry.garmentType);
    orderCounts.set(key, (orderCounts.get(key) || 0) + Number(entry.quantity));
    counts.set(entry.clientRef, orderCounts);
  }
  for (const [ref, orderCounts] of counts) {
    const capacity = new Map<string, number>();
    for (const item of orders.get(ref)!.garments || []) {
      const key = normalize(item.garmentType);
      capacity.set(key, (capacity.get(key) || 0) + Number(item.quantity));
    }
    if ([...orderCounts].some(([key, quantity]) => !Number.isFinite(quantity) || quantity > (capacity.get(key) || 0))) overbooked.add(ref);
  }

  const rows = claims.filter(entry => entry.workerId === worker.id && (!entry.approved || paid.has(entry.id))).flatMap(entry => {
    const bundle = orders.get(entry.clientRef);
    const at = bundle ? firstReadyAt(bundle) : null;
    const verifiedAt = paid.has(entry.id) || entry.readyAt ? Date.parse(entry.readyAt || '') : at;
    if (verifiedAt === null || !Number.isFinite(verifiedAt) || verifiedAt < from || verifiedAt >= to) return [];
    const rate = entry.rate > 0 ? entry.rate : pieceRate(worker, 'ironing', entry.garmentType);
    const status = paid.has(entry.id) ? 'paid' : overbooked.has(entry.clientRef) ? 'conflict' : rate > 0 ? 'owed' : 'missing-rate';
    return [{ entry, at: verifiedAt, rate, amount: money(rate * entry.quantity), status } as const];
  }).sort((a, b) => a.at - b.at);

  const unassigned = [...orders.values()].flatMap(bundle => {
    const at = firstReadyAt(bundle);
    if (at === null || at < from || at >= to) return [];
    const remaining = ironingRemaining(store, bundle);
    return remaining.length ? [{ bundle, at, remaining }] : [];
  }).sort((a, b) => a.at - b.at);

  const waiting = claims.filter(entry => {
    const bundle = orders.get(entry.clientRef);
    return entry.workerId === worker.id && !entry.approved && (!bundle || firstReadyAt(bundle) === null);
  });
  const undated = [...orders.values()].filter(bundle => {
    if (!['ready', 'collected'].includes(bundle.workflowStage || '') || firstReadyAt(bundle) !== null) return false;
    return ironingRemaining(store, bundle).length > 0 || waiting.some(entry => entry.clientRef === bundle.clientRef);
  });
  return { rows, unassigned, waiting, undated };
}

export function settleReadyIroning(store: StoreData, worker: StaffMember, bundles: IroningBundle[], ids: string[], from: number, to: number, paidFrom: ExpensePaidFrom, at = new Date()) {
  const wanted = new Set(ids);
  const rows = readyIroning(store, worker, bundles, from, to).rows.filter(row => wanted.has(row.entry.id) && row.status === 'owed');
  if (!wanted.size || rows.length !== wanted.size) return store;
  const byId = new Map(rows.map(row => [row.entry.id, row]));
  const pieceWork = (store.pieceWork || []).map((entry): PieceWorkEntry => {
    const row = byId.get(entry.id);
    return row ? { ...entry, rate: row.rate, amount: row.amount, approved: true, approvedAt: at.toISOString(), readyAt: new Date(row.at).toISOString() } : entry;
  });
  return payWorker({ ...store, pieceWork }, worker, money(rows.reduce((sum, row) => sum + row.amount, 0)), 'Ready ironing', at, paidFrom, { pieceWorkIds: [...wanted].sort(), deferSave: true });
}
