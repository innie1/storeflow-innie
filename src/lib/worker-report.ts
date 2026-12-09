/**
 * A worker's own report: everything one person did over a stretch of days.
 *
 * At the end of the week a worker used to type out from memory what she took
 * in, what she was paid and what she spent, and send it on WhatsApp. The app
 * already knows all of it, each piece with her name on it: the bundles she
 * recorded, every move along the wash she made, the money she took and how,
 * the expenses she put in and the piece work she claimed. This gathers it for
 * one person and one stretch, and writes it as a message.
 *
 * Two ways to send it, from the same figures: a summary with the totals, or
 * the full breakdown with every line, its date and time. The totals at the
 * top of the full breakdown are the summary, word for word, so the two can
 * never disagree.
 *
 * Only what was recorded under that person's own sign-in is theirs. Anything
 * put in on somebody else's phone carries that person's name instead.
 */

import type { StoreData } from '@/types/store';
import type { LocalLaundryRecord } from '@/lib/laundry-offline';

const DAY = 86400000;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export type ReportRange = 'this-week' | 'last-week' | 'this-month' | 'custom';
export type ReportDetail = 'summary' | 'full';

export interface ReportWindow {
  from: number;
  /** Exclusive. */
  to: number;
  /** "Mon 16 Nov – Wed 18 Nov". */
  label: string;
}

export interface ReportPerson {
  id?: string;
  name: string;
  role?: string;
}

export interface ReportBundle {
  at: number;
  clientRef: string;
  tagCode: string;
  customerName: string;
  service: string;
  pieces: number;
  total: number;
}

export interface ReportPayment {
  id: string;
  clientRef: string;
  intakeAt: number;
  at: number;
  tagCode: string;
  customerName: string;
  amount: number;
  cash: number;
  transfer: number;
  /** Neither cash nor transfer was said. */
  notRecorded: number;
}

export interface ReportMove {
  clientRef: string;
  intakeAt: number;
  at: number;
  stage: string;
  tagCode: string;
  customerName: string;
}

export interface ReportExpense {
  at: number;
  what: string;
  amount: number;
  status: 'approved' | 'waiting' | 'rejected';
}

export interface WorkerReport {
  person: ReportPerson;
  window: ReportWindow;
  takenIn: ReportBundle[];
  takenInValue: number;
  takenInPieces: number;
  payments: ReportPayment[];
  money: { total: number; cash: number; transfer: number; hybrid: number; notRecorded: number };
  moves: ReportMove[];
  /** How many distinct bundles reached each stage under this worker. */
  moveCounts: { stage: string; label: string; count: number }[];
  expenses: ReportExpense[];
  /** Approved and waiting; a rejected one was not spent from the shop. */
  expensesTotal: number;
  pieceWork: { pieces: number; approved: number; waiting: number; entries: number } | null;
  /** Nothing at all in the stretch. */
  empty: boolean;
}

// ─── The stretch ──────────────────────────────────────────────────────────────

const startOfDay = (at: number) => { const d = new Date(at); d.setHours(0, 0, 0, 0); return d.getTime(); };
const addDays = (at: number, days: number) => { const d = new Date(at); d.setDate(d.getDate() + days); return d.getTime(); };
const mondayOf = (at: number) => addDays(startOfDay(at), -((new Date(at).getDay() + 6) % 7));

export function shortDay(at: number): string {
  const d = new Date(at);
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

export function clockTime(at: number): string {
  const d = new Date(at);
  const hours = d.getHours();
  const minutes = d.getMinutes();
  const h12 = hours % 12 || 12;
  return `${h12}:${String(minutes).padStart(2, '0')}${hours < 12 ? 'am' : 'pm'}`;
}

/** "2026-11-16" as midnight that day, here. */
function dayFromKey(key: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
  if (!match) return null;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime();
}

/**
 * This week is Monday up to now; last week is Monday to Sunday; this month is
 * the 1st up to now. Picked dates run from the first day's morning to the end
 * of the last day, either way round.
 */
export function reportWindow(range: ReportRange, now: number = Date.now(), custom?: { from: string; to: string }): ReportWindow {
  let from: number;
  let to: number;
  if (range === 'last-week') {
    to = mondayOf(now);
    from = addDays(to, -7);
  } else if (range === 'this-month') {
    const d = new Date(now);
    from = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    to = now + 1;
  } else if (range === 'custom') {
    const a = dayFromKey(custom?.from || '') ?? startOfDay(now);
    const b = dayFromKey(custom?.to || '') ?? a;
    from = Math.min(a, b);
    to = addDays(Math.max(a, b), 1);
  } else {
    from = mondayOf(now);
    to = now + 1;
  }
  const lastDay = Math.min(to - 1, now);
  const label = startOfDay(from) === startOfDay(lastDay) ? shortDay(from) : `${shortDay(from)} – ${shortDay(lastDay)}`;
  return { from, to, label };
}

// ─── Gathering it ─────────────────────────────────────────────────────────────

const sameName = (a: unknown, b: unknown) => {
  const x = String(a || '').trim().toLowerCase();
  return !!x && x === String(b || '').trim().toLowerCase();
};
const timeOf = (value: unknown) => {
  const at = new Date(String(value || '')).getTime();
  return Number.isFinite(at) ? at : 0;
};
const round = (value: number) => Math.round((Number(value) || 0) * 100) / 100;

const STAGE_LABELS: Record<string, string> = {
  washing: 'Started washing',
  drying: 'Put to dry',
  ironing: 'Ironing',
  folding: 'Folding',
  ready: 'Made ready',
  collected: 'Handed back',
};
const STAGE_ORDER = ['washing', 'drying', 'ironing', 'folding', 'ready', 'collected'];

export function workerReport(
  store: StoreData,
  bundles: Pick<LocalLaundryRecord, 'clientRef' | 'tagCode' | 'customerName' | 'serviceName' | 'pieceCount' | 'total' | 'createdAt' | 'recordedByName' | 'stageHistory'>[],
  person: ReportPerson,
  window: ReportWindow,
): WorkerReport {
  const inWindow = (at: number) => at >= window.from && at < window.to;
  const byRef = new Map(bundles.map(bundle => [bundle.clientRef, bundle]));

  // The clothes this person took in.
  const takenIn: ReportBundle[] = bundles
    .filter(bundle => sameName(bundle.recordedByName, person.name) && inWindow(timeOf(bundle.createdAt)))
    .map(bundle => ({
      at: timeOf(bundle.createdAt),
      clientRef: bundle.clientRef,
      tagCode: String(bundle.tagCode || '').toUpperCase(),
      customerName: String(bundle.customerName || 'Walk-in customer'),
      service: String(bundle.serviceName || ''),
      pieces: Number(bundle.pieceCount) || 0,
      total: Math.max(0, Number(bundle.total) || 0),
    }))
    .sort((a, b) => a.at - b.at);

  // Each move along the wash this person made.
  const moves: ReportMove[] = [];
  for (const bundle of bundles) {
    for (const step of bundle.stageHistory || []) {
      if (!STAGE_LABELS[step.stage] || !sameName(step.by, person.name)) continue;
      const at = timeOf(step.at);
      if (!inWindow(at)) continue;
      moves.push({ clientRef: bundle.clientRef, intakeAt: timeOf(bundle.createdAt), at, stage: step.stage, tagCode: String(bundle.tagCode || '').toUpperCase(), customerName: String(bundle.customerName || 'Walk-in customer') });
    }
  }
  moves.sort((a, b) => a.at - b.at);
  const moveCounts = STAGE_ORDER
    .map(stage => ({ stage, label: STAGE_LABELS[stage], count: new Set(moves.filter(move => move.stage === stage).map(move => move.clientRef)).size }))
    .filter(row => row.count > 0);

  // The money this person took, and how.
  const debts = new Map((store.pendingPayments || []).map(entry => [entry.id, entry]));
  const paymentRows: ReportPayment[] = [];
  const laundrySplitRows = new Set<string>();
  for (const sale of store.sales || []) {
    if (sale.recordedById && person.id ? sale.recordedById !== person.id : !sameName(sale.recordedByName, person.name)) continue;
    const at = timeOf(sale.date);
    const amount = round(Math.max(0, Number(sale.total) || 0));
    if (!inWindow(at) || amount <= 0) continue;
    const ref = sale.pendingPaymentId?.startsWith('laundry-') ? sale.pendingPaymentId.slice('laundry-'.length) : '';
    const bundle = byRef.get(ref);
    const debt = sale.pendingPaymentId ? debts.get(sale.pendingPaymentId) : undefined;
    const fromName = String(sale.productName || '').split(' · ');
    let cash = 0, transfer = 0, notRecorded = 0;
    if (sale.paymentMethod === 'cash') cash = amount;
    else if (sale.paymentMethod === 'transfer' || sale.paymentMethod === 'pos') transfer = amount;
    else if (sale.paymentMethod === 'mixed' && sale.paymentAllocation) {
      cash = round(Math.max(0, Math.min(amount, Number(sale.paymentAllocation.cash) || 0)));
      transfer = round(amount - cash);
    } else notRecorded = amount;
    if (ref && sale.id === `laundry-${ref}-${sale.date}`) laundrySplitRows.add(sale.id);
    paymentRows.push({
      id: sale.id, clientRef: ref, intakeAt: timeOf(bundle?.createdAt), at,
      tagCode: String(bundle?.tagCode || fromName[1] || '').toUpperCase(),
      customerName: String(bundle?.customerName || debt?.customerName || (sale as { customerName?: string }).customerName || fromName[0] || 'Customer'),
      amount, cash, transfer, notRecorded,
    });
  }
  paymentRows.sort((a, b) => a.at - b.at);
  const payments: ReportPayment[] = [];
  const transferByBundle = new Map<string, ReportPayment>();
  for (const payment of paymentRows) {
    const transfer = transferByBundle.get(payment.clientRef);
    // Laundry split checkout records transfer first and cash exactly 1 ms later.
    if (transfer && payment.at === transfer.at + 1 && payment.cash === payment.amount && laundrySplitRows.has(payment.id)) {
      transfer.cash = payment.cash;
      transfer.amount = round(transfer.amount + payment.amount);
      transferByBundle.delete(payment.clientRef);
      continue;
    }
    payments.push(payment);
    if (payment.transfer === payment.amount && laundrySplitRows.has(payment.id)) {
      transferByBundle.set(payment.clientRef, payment);
    }
  }
  const money = payments.reduce((sum, payment) => ({
    total: round(sum.total + payment.amount),
    cash: round(sum.cash + payment.cash),
    transfer: round(sum.transfer + payment.transfer),
    hybrid: round(sum.hybrid + (payment.cash > 0 && payment.transfer > 0 ? payment.amount : 0)),
    notRecorded: round(sum.notRecorded + payment.notRecorded),
  }), { total: 0, cash: 0, transfer: 0, hybrid: 0, notRecorded: 0 });

  // The spending this person put in. A request and the book entry it became are one expense.
  const mine = (recorder?: { staffId?: string; name?: string }) =>
    !!recorder && ((person.id && recorder.staffId === person.id) || sameName(recorder.name, person.name));
  const spending: ReportExpense[] = [];
  const counted = new Set<string>();
  for (const request of store.staffExpenseRequests || []) {
    if (!mine(request.recordedBy)) continue;
    const at = timeOf(request.date) || timeOf(request.recordedAt);
    if (!inWindow(at)) continue;
    if (request.expenseId) counted.add(request.expenseId);
    spending.push({
      at,
      what: String(request.note || request.category),
      amount: Math.max(0, Number(request.amount) || 0),
      status: request.status === 'approved' ? 'approved' : request.status === 'rejected' ? 'rejected' : 'waiting',
    });
  }
  for (const expense of store.expenses || []) {
    if (counted.has(expense.id) || !mine(expense.recordedBy) || expense.recordedBy?.role === 'owner') continue;
    const at = timeOf(expense.date);
    if (!inWindow(at)) continue;
    spending.push({ at, what: String(expense.note || expense.category), amount: Math.max(0, Number(expense.amount) || 0), status: 'approved' });
  }
  spending.sort((a, b) => a.at - b.at);
  const expensesTotal = spending.filter(item => item.status !== 'rejected').reduce((sum, item) => sum + item.amount, 0);

  // Piece work claimed, and how much of it the owner has approved.
  const claims = (store.pieceWork || []).filter(entry =>
    ((person.id && entry.workerId === person.id) || sameName(entry.workerName, person.name)) && inWindow(timeOf(entry.at)));
  const pieceWork = claims.length
    ? {
        pieces: claims.reduce((sum, entry) => sum + (Number(entry.quantity) || 0), 0),
        approved: claims.filter(entry => entry.approved).reduce((sum, entry) => sum + (Number(entry.amount) || 0), 0),
        waiting: claims.filter(entry => !entry.approved).reduce((sum, entry) => sum + (Number(entry.amount) || 0), 0),
        entries: claims.length,
      }
    : null;

  return {
    person,
    window,
    takenIn,
    takenInValue: takenIn.reduce((sum, bundle) => sum + bundle.total, 0),
    takenInPieces: takenIn.reduce((sum, bundle) => sum + bundle.pieces, 0),
    payments,
    money,
    moves,
    moveCounts,
    expenses: spending,
    expensesTotal,
    pieceWork,
    empty: !takenIn.length && !payments.length && !moves.length && !spending.length && !pieceWork,
  };
}

// ─── The message ──────────────────────────────────────────────────────────────

const naira = (value: number) => `₦${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
const when = (at: number) => `${shortDay(at)}, ${clockTime(at)}`;

const percent = (value: number, total: number) => `${((total > 0 ? value / total : 0) * 100).toFixed(1).replace(/\.0$/, '')}%`;

function methodLine(money: WorkerReport['money']): string {
  const share = (label: string, amount: number) => `${label} ${naira(amount)} (${percent(amount, money.total)})`;
  return [
    share('Cash', money.cash),
    share('Transfer', money.transfer),
    money.notRecorded > 0 ? share('Method not recorded', money.notRecorded) : '',
  ].filter(Boolean).join(' · ');
}

export function reportTotals(report: WorkerReport): { key: string; heading: string; line: string; extra?: string[] }[] {
  const rows: { key: string; heading: string; line: string; extra?: string[] }[] = [];
  if (report.payments.length) {
    const extra = [methodLine(report.money)];
    if (report.money.hybrid > 0) {
      extra.push(`Hybrid payments ${naira(report.money.hybrid)} (${percent(report.money.hybrid, report.money.total)} of money collected, included above)`);
    }
    const earlier = report.payments.filter(p => p.intakeAt > 0 && p.intakeAt < report.window.from).reduce((sum, p) => sum + p.amount, 0);
    const current = report.payments.filter(p => p.intakeAt >= report.window.from && p.intakeAt < report.window.to).reduce((sum, p) => sum + p.amount, 0);
    const unknown = round(report.money.total - earlier - current);
    extra.push([
      `${naira(current)} from orders taken in during this period`,
      `${naira(earlier)} from earlier orders`,
      unknown > 0 ? `${naira(unknown)} with intake date unavailable` : '',
    ].filter(Boolean).join(' · '));
    rows.push({ key: 'money', heading: 'Money collected', line: `${naira(report.money.total)} across ${plural(report.payments.length, 'payment')}`, extra });
  }
  if (report.takenIn.length) {
    rows.push({
      key: 'in', heading: 'New laundry', line: `${plural(report.takenIn.length, 'bundle')} · ${plural(report.takenInPieces, 'piece')}`,
      extra: [`Total order value ${naira(report.takenInValue)}`],
    });
  }
  if (report.moveCounts.length) {
    const work = report.moveCounts.map(({ label, count }) => `${label} ${plural(count, 'bundle')}`);
    rows.push({ key: 'work', heading: 'Work completed', line: work.join(' · ') });
  }
  if (report.expenses.length) {
    const waiting = report.expenses.filter(item => item.status === 'waiting').length;
    rows.push({ key: 'spent', heading: 'Expenses', line: `${naira(report.expensesTotal)} from ${plural(report.expenses.length, 'expense')}${waiting ? ` · ${waiting} waiting for approval` : ''}` });
  }
  if (report.pieceWork) {
    rows.push({ key: 'pieces', heading: 'Piece work', line: `${plural(report.pieceWork.pieces, 'piece')} · ${naira(report.pieceWork.approved)} approved${report.pieceWork.waiting > 0 ? ` · ${naira(report.pieceWork.waiting)} waiting` : ''}` });
  }
  return rows;
}

interface OrderDetail {
  tagCode: string;
  customerName: string;
  intakeAt: number;
  intake?: ReportBundle;
  payments: ReportPayment[];
  moves: Map<string, ReportMove>;
}

function orderDetails(report: WorkerReport): string[] {
  const orders = new Map<string, OrderDetail>();
  function orderFor(key: string, record: Pick<OrderDetail, 'tagCode' | 'customerName' | 'intakeAt'>): OrderDetail {
    let order = orders.get(key);
    if (!order) {
      order = { tagCode: record.tagCode, customerName: record.customerName, intakeAt: record.intakeAt, payments: [], moves: new Map() };
      orders.set(key, order);
    }
    return order;
  }

  for (const intake of report.takenIn) orderFor(`order:${intake.clientRef}`, { ...intake, intakeAt: intake.at }).intake = intake;
  for (const payment of report.payments) {
    const key = payment.clientRef ? `order:${payment.clientRef}` : `payment:${payment.id}`;
    orderFor(key, payment).payments.push(payment);
  }
  for (const move of report.moves) orderFor(`order:${move.clientRef}`, move).moves.set(move.stage, move);

  const groups: Record<'intake' | 'earlier' | 'other', string[]> = { intake: [], earlier: [], other: [] };
  for (const order of orders.values()) {
    const fields = [order.tagCode || 'No code', order.customerName];
    if (order.intake) fields.push(`${plural(order.intake.pieces, 'piece')} taken in ${when(order.intake.at)}`, `order value ${naira(order.intake.total)}`);
    for (const p of order.payments) {
      const how = p.cash && p.transfer ? `hybrid, cash ${naira(p.cash)} + transfer ${naira(p.transfer)}` : p.cash ? 'cash' : p.transfer ? 'transfer' : 'method not recorded';
      fields.push(`${naira(p.amount)} received ${when(p.at)} (${how})`);
    }
    if (order.intake && !order.payments.length) fields.push('no payment recorded by this worker in this period');
    for (const move of [...order.moves.values()].sort((a, b) => a.at - b.at)) {
      fields.push(`${STAGE_LABELS[move.stage].toLowerCase()} ${when(move.at)}`);
    }
    const group = order.intake ? 'intake' : order.intakeAt > 0 && order.intakeAt < report.window.from ? 'earlier' : 'other';
    groups[group].push(`• ${fields.join(' · ')}`);
  }
  return [
    ...(groups.intake.length ? ['', '*Orders taken in*', ...groups.intake] : []),
    ...(groups.earlier.length ? ['', '*Earlier orders*', ...groups.earlier] : []),
    ...(groups.other.length ? ['', '*Other payments and work*', ...groups.other] : []),
  ];
}

export function workerReportMessage(store: Pick<StoreData, 'storeName'>, report: WorkerReport, detail: ReportDetail): string {
  const lines: string[] = [
    `*${detail === 'full' ? 'Work report' : 'Work summary'}: ${report.person.name}*`,
    [String(store.storeName || '').trim(), report.window.label].filter(Boolean).join(' · '),
  ];
  if (report.empty) {
    lines.push('', 'Nothing recorded under my name in this time.');
    return lines.join('\n');
  }

  for (const total of reportTotals(report)) {
    lines.push('', `*${total.heading}:* ${total.line}`, ...(total.extra ?? []));
  }
  if (detail === 'full') {
    lines.push(...orderDetails(report));
    if (report.expenses.length) {
      lines.push('', '*Expense details*');
      for (const e of report.expenses) lines.push(`• ${shortDay(e.at)} · ${e.what} · ${naira(e.amount)} · ${e.status === 'waiting' ? 'waiting for approval' : e.status}`);
    }
  }
  lines.push('', '_From StoreFlow_');
  return lines.join('\n');
}

/** Days in the stretch, for "over 3 days". */
export function windowDays(window: ReportWindow): number {
  return Math.max(1, Math.round((startOfDay(window.to - 1) - startOfDay(window.from)) / DAY) + 1);
}
