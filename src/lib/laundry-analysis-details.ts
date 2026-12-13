import type { PendingPayment, StoreData } from '@/types/store';
import { finishedAt, type ServiceBundle } from './manager-intel/service-figures';
import { splitOwed } from './owed';
import { estimateUnitCost } from './cost-estimator';
import { monthWindow, monthlyFixedCosts } from './service-breakeven';

type Bundle = Omit<ServiceBundle, 'stageHistory'> & { tagCode?: string; stageHistory?: { stage: string; at: string; by?: string }[] };
const reference = (b: Bundle) => b.tagCode || b.clientRef;
type LateOrder = { id: string; name: string; due: number; end: number; stage?: string; by?: string };

export function lateOrders(bundles: Bundle[], from: number, now: number) {
  const overdue: LateOrder[] = [];
  const finished: LateOrder[] = [];
  for (const b of bundles) {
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

const calendarDay = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
type Debt = { payment: PendingPayment; code: string; due: Date | null };
export function debtAges(store: StoreData, bundles: Bundle[], now: number) {
  const split = splitOwed(store);
  const codes = new Map(bundles.map(b => ['laundry-' + b.clientRef, reference(b)]));
  const today = calendarDay(new Date(now));
  const groups = ['1–7 days overdue', '8–30 days overdue', 'Over 30 days overdue', 'Not yet overdue', 'No due date']
    .map(label => ({ label, total: 0, rows: [] as Debt[] }));
  for (const payment of split.debts) {
    if (!(payment.balance > 0)) continue;
    // Laundry dueDate is a service promise, not a promise to pay.
    const raw = payment.payBy || (payment.id.startsWith('laundry-') ? undefined : payment.dueDate);
    const due = new Date(raw?.length === 10 ? raw + 'T00:00:00' : raw || '');
    const days = today - calendarDay(due);
    const group = groups[isNaN(days) ? 4 : days <= 0 ? 3 : days <= 7 ? 0 : days <= 30 ? 1 : 2];
    group.total += Number(payment.balance);
    group.rows.push({ payment, code: codes.get(payment.id) || payment.id, due: isNaN(days) ? null : due });
  }
  return { groups, total: split.debtTotal, held: split.onCollectionTotal };
}

export function monthlyPieceProfit(store: StoreData, bundles: Bundle[], now: number) {
  const month = monthWindow(new Date(now));
  const work = bundles.filter(b => +new Date(b.createdAt) >= month.start && +new Date(b.createdAt) <= now);
  const value = work.reduce((sum, b) => sum + Number(b.total), 0);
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
  return { value, pieces, fixed: Math.round(fixed), variable, total, profit, perPiece: profit / pieces,
    guessed: costs.guessedSpend > 0, missing: costs.waitingOn };
}
