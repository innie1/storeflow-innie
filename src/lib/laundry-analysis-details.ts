import { sumCharges } from './laundry-charges';
import { mergeLaundryPickups, readLaundryPickups } from './laundry-pickup';
import { LAUNDRY_WORKFLOW_STAGES, type LocalLaundryRecord } from './laundry-offline';
import type { PendingPayment, StoreData } from '@/types/store';
import { finishedAt, type ServiceBundle } from './manager-intel/service-figures';
import { splitOwed, paymentDeadline, paymentDaysLate } from './owed';
import { allocateServiceCosts, estimateUnitCost } from './cost-estimator';
import { monthWindow, monthlyFixedCosts } from './service-breakeven';

type Bundle = Omit<ServiceBundle, 'stageHistory'> & { tagCode?: string; deliveryFee?: number; fulfillment?: string; stageHistory?: { stage: string; at: string; by?: string }[] };
const reference = (b: Bundle) => b.tagCode || b.clientRef;
type LateOrder = { id: string; name: string; due: number; end: number; stage?: string; by?: string };

export function lateOrders(bundles: Bundle[], from: number, now: number) {
  const overdue: LateOrder[] = [];
  const finished: LateOrder[] = [];
  for (const b of bundles) {
    if (b.runStatus === 'awaiting_pickup') continue;
    const due = Date.parse(b.promisedFor || '');
    if (!(due > 0 && due < now)) continue;
    const end = finishedAt(b);
    const row = { id: b.clientRef, name: reference(b) + ' · ' + (b.customerName || 'Customer'), due, end };
    if (end && end >= from && end <= now && end > due) {
      const ready = b.stageHistory?.find(step => step.stage === 'ready' && Date.parse(step.at) === end);
      finished.push({ ...row, stage: ready || b.workflowStage === 'ready' ? 'Ready' : 'Collected', by: ready?.by });
    } else if (!end && !['ready', 'collected'].includes(b.workflowStage || '') && +new Date(b.createdAt) <= now) {
      overdue.push({ ...row, end: now });
    }
  }
  return { overdue: overdue.sort((a,b) => a.due - b.due), finished: finished.sort((a,b) => b.end - a.end) };
}

type Debt = { payment: PendingPayment; code: string; due: Date | null };
export function debtAges(store: StoreData, bundles: Bundle[], now: number) {
  const split = splitOwed(store);
  const codes = new Map(bundles.map(b => ['laundry-' + b.clientRef, reference(b)]));
  const groups = ['1–7 days overdue', '8–30 days overdue', 'Over 30 days overdue', 'Not yet overdue', 'No due date']
    .map(label => ({ label, total: 0, rows: [] as Debt[] }));
  for (const payment of split.debts) {
    if (!(payment.balance > 0)) continue;
    const due = paymentDeadline(payment);
    const days = paymentDaysLate(payment, now);
    const group = groups[days === null ? 4 : days <= 0 ? 3 : days <= 7 ? 0 : days <= 30 ? 1 : 2];
    group.total += Number(payment.balance);
    group.rows.push({ payment, code: codes.get(payment.id) || payment.id, due });
  }
  return { groups, total: split.debtTotal, held: split.onCollectionTotal };
}

export function monthlyPieceProfit(store: StoreData, bundles: Bundle[], now: number) {
  const month = monthWindow(new Date(now));
  const work = bundles.filter(b => +new Date(b.createdAt) >= month.start && +new Date(b.createdAt) <= now);
  const { laundry: value, invalid } = sumCharges(work);
  if (invalid) return { reason: 'Check pickup or delivery fees on this month’s orders.' };
  const pieces = work.reduce((sum, b) => sum + Number(b.pieceCount), 0);
  if (work.some(b => b.total == null || !(Number(b.total) >= 0) || !(Number(b.pieceCount) > 0))) {
    return { reason: 'Check missing prices or piece counts on this month’s orders.' };
  }
  const costs = estimateUnitCost(store, month.daysInMonth, now + 1, month.start);
  if (pieces < costs.needed) return { reason: 'Needs at least ' + costs.needed + ' pieces this month.' };
  if (costs.pieces !== pieces || costs.learning || costs.spend <= costs.guessedSpend) {
    return { reason: 'Record running costs before estimating profit.' };
  }
  const fixed = monthlyFixedCosts(store, month);
  const variable = Math.round(costs.spend);
  const total = Math.round(fixed) + variable;
  const profit = value - total;
  const { services } = allocateServiceCosts(store, bundles, costs, month.start, now + 1);
  // Round cumulative shares, so the displayed rows add back to the exact monthly totals.
  let running = 0;
  let counted = 0;
  const byService = services.map(service => {
    const before = running;
    running += (service.perPiece ?? 0) * service.pieces;
    const shared = Math.round(Math.round(fixed) * (counted + service.pieces) / pieces)
      - Math.round(Math.round(fixed) * counted / pieces);
    counted += service.pieces;
    const direct = Math.round(running) - Math.round(before);
    const cost = direct + shared;
    return { ...service, shared, direct, cost, profit: service.value - cost };
  });
  const reconciled = counted === pieces && Math.round(running) === variable;
  return { byService: reconciled ? byService : [], value, pieces, fixed: Math.round(fixed), variable, total, profit, perPiece: profit / pieces,
    guessed: costs.guessedSpend > 0, missing: costs.waitingOn };
}

type StageRow = { id: string; name: string; pieces: number; minutes: number | null };

export function workInProgress(records: LocalLaundryRecord[], now: number) {
  const groups = LAUNDRY_WORKFLOW_STAGES.filter(s => s.id !== 'ready' && s.id !== 'collected')
    .map(stage => ({ ...stage, pieces: 0, rows: [] as StageRow[] }));
  let total = 0;
  for (const b of records) {
    if (b.runStatus === 'awaiting_pickup') continue;
    const stage = b.workflowStage || 'received';
    const group = groups.find(g => g.id === stage);
    const created = Date.parse(b.createdAt);
    if (!group || created > now) continue;
    const pickups = mergeLaundryPickups(readLaundryPickups(b.pickups));
    const returned = pickups.reduce((sum, visit) => sum + visit.lines.reduce((n, line) => n + line.quantity, 0), 0);
    const pieces = (Number(b.pieceCount) || (b.garments || []).reduce((n, g) => n + Number(g.quantity), 0)) - returned;
    if (!(pieces > 0)) continue;
    const times = (b.stageHistory || []).filter(step => step.stage === stage).map(step => Date.parse(step.at));
    const last = Math.max(...times.filter(Number.isFinite));
    const stageTime = b.stageTimeFromOrderEdit ? NaN : Date.parse(b.stageUpdatedAt || '');
    const pickupTime = Date.parse(b.runEvents?.find(event => event.status === 'picked_up')?.at || '');
    const entered = stage === 'received' && b.fulfillment === 'pickup' ? pickupTime
      : Number.isFinite(last) ? last : Number.isFinite(stageTime) ? stageTime
      : stage === 'received' && created > 0 ? created : NaN;
    const minutes = entered <= now && !(entered < created) ? Math.floor((now - entered) / 60000) : null;
    group.rows.push({ id: b.clientRef, name: reference(b) + ' · ' + (b.customerName || 'Customer'), pieces, minutes });
    group.pieces += pieces;
    total += pieces;
  }
  for (const group of groups) group.rows.sort((a,b) => (b.minutes ?? -1) - (a.minutes ?? -1));
  return { total, groups: groups.filter(g => g.rows.length) };
}
