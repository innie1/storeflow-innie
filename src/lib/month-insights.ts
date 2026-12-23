/**
 * A month read the way an accountant would read it, for the Report tab.
 *
 * Most figures already exist somewhere in the app, each on its own card. This
 * puts them on one page for one month, next to the month before, and adds
 * what no card shows: who keeps coming back, who stopped, which days are busy,
 * what each service earns a piece, and which records look missing or wrong.
 *
 * Profit is the month report's own figure (monthReport), so the Report tab and
 * the Overview card can never disagree.
 */

import type { StoreData } from '@/types/store';
import { shopLaundryRecords } from '@/lib/shop-laundry';
import { monthReport, type MonthReport } from '@/lib/service-month-report';
import { monthWindow, monthlyFixedCosts } from '@/lib/service-breakeven';
import { isServiceShop } from '@/lib/flow-service-brain';
import { isStockPurchase } from '@/lib/store-data';
import { monthlyRent } from '@/lib/rent';
import { isSalaried, workedDuring } from '@/lib/payday';
import { receivedBetween, saleReceived, creditRepayments } from '@/lib/money-figures';
import { isVariableCost } from '@/lib/cost-estimator';
import { localNumber } from '@/lib/customer-key';
import { quietAfterDays } from '@/lib/customer-rhythm';
import { uncollectedBundles } from '@/lib/uncollected';

const DAY = 86400000;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const naira = (value: number) => `₦${Math.round(value).toLocaleString()}`;
const shortDate = (time: number) => new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const timeOf = (value: unknown) => new Date(String(value || '')).getTime();

/** One drop-off or one checkout: the unit customers, days and hours are counted in. */
interface Visit {
  at: number;
  customer: string | null;
  name: string;
  value: number;
  lines: { name: string; units: number; value: number; profit?: number }[];
}

export interface Compared { now: number; before: number }

export interface MonthInsights {
  key: string;
  label: string;
  previousLabel: string;
  isCurrent: boolean;
  /** True when "before" is the same days of last month, not the whole month. */
  sameDays: boolean;
  laundry: boolean;
  report: MonthReport;
  profit: number;
  workTakenIn: Compared;
  received: Compared;
  visits: Compared;
  units: Compared;
  byMethod: { cash: number; transfer: number; other: number };
  spending: { label: string; amount: number; note?: string }[];
  /** Services (laundry) or products (till), most money first. */
  lines: { name: string; units: number; value: number; price: number; margin: number | null }[];
  runningPerUnit: number | null;
  /** Pieces a month needed to cover rent, wages and other fixed costs. */
  breakEvenUnits: number | null;
  customers: {
    total: number; returning: number; spendEach: number; spendEachBefore: number;
    everTotal: number; everOnce: number;
    quiet: { name: string; visits: number; lastAt: number }[];
  };
  days: { day: string; visits: number; value: number }[];
  topHours: string | null;
  uncollected: { count: number; pieces: number; value: number; unpaid: number; over14: number; over30: number } | null;
  gaps: string[];
}

function laundryVisits(store: StoreData): Visit[] {
  const code = String(store.accessCode || '');
  if (!code) return [];
  return shopLaundryRecords(code).map(record => {
    const phone = localNumber(record.customerPhone || '');
    const name = String(record.customerName || '').trim();
    const walkIn = !phone && (!name || /^walk-?in/i.test(name));
    return {
      at: timeOf(record.createdAt),
      customer: walkIn ? null : String(record.customerId || phone || name.toLowerCase()),
      name: name || 'Walk-in',
      value: Number(record.total) || 0,
      lines: [{ name: record.serviceName || 'Laundry', units: Number(record.pieceCount) || 0, value: Number(record.total) || 0 }],
    };
  }).filter(visit => Number.isFinite(visit.at));
}

function tillVisits(store: StoreData): Visit[] {
  const names = new Map((store.customers || []).map(customer => [customer.id, customer.name]));
  const byCheckout = new Map<string, Visit>();
  for (const sale of store.sales || []) {
    const at = timeOf(sale.date);
    if (!Number.isFinite(at)) continue;
    const id = String(sale.transactionId || sale.id);
    const visit = byCheckout.get(id) || {
      at, customer: sale.customerId ? String(sale.customerId) : null,
      name: names.get(String(sale.customerId)) || 'Customer', value: 0, lines: [],
    };
    visit.value += Number(sale.total) || 0;
    visit.lines.push({ name: sale.productName || 'Item', units: Number(sale.quantity) || 0, value: Number(sale.total) || 0, profit: Number(sale.profit) || 0 });
    byCheckout.set(id, visit);
  }
  return [...byCheckout.values()];
}

const sum = <T>(items: T[], pick: (item: T) => number) => items.reduce((total, item) => total + pick(item), 0);
const received = receivedBetween;

export function monthInsights(store: StoreData, at: Date = new Date(), now: number = Date.now()): MonthInsights {
  const window = monthWindow(at);
  const isCurrent = now >= window.start && now < window.end;
  const until = isCurrent ? now : window.end;
  const prevStart = new Date(new Date(window.start).getFullYear(), new Date(window.start).getMonth() - 1, 1).getTime();
  // This month so far is compared with the same days of last month, so a
  // part month is never set against a whole one.
  const prevEnd = isCurrent ? Math.min(window.start, prevStart + (until - window.start)) : window.start;

  const laundry = isServiceShop(store);
  const all = laundry ? laundryVisits(store) : tillVisits(store);
  const inside = (from: number, to: number) => all.filter(visit => visit.at >= from && visit.at < to);
  const month = inside(window.start, window.end);
  const before = inside(prevStart, prevEnd);
  const units = (list: Visit[]) => sum(list, visit => sum(visit.lines, line => line.units));

  const report = monthReport(store, at);
  const fixed = laundry ? report.fixedCosts : monthlyFixedCosts(store, window, until);
  // A product shop's supplies (bags, receipts) are not in its fixed costs, so they come off here.
  const supplies = laundry ? 0 : sum((store.expenses || []).filter(e => { const at = timeOf(e.date); return at >= window.start && at < until && isVariableCost(store, e); }), e => Number(e.amount) || 0);
  const profit = laundry ? report.profit : sum(month, visit => sum(visit.lines, line => line.profit || 0)) - fixed - supplies;

  // Payments by how they came in.
  const byMethod = { cash: 0, transfer: 0, other: 0 };
  for (const sale of store.sales || []) {
    const time = timeOf(sale.date);
    if (time < window.start || time >= window.end) continue;
    const method = String(sale.paymentMethod || '');
    // A sale on credit brought in only what was paid at the till.
    const paid = saleReceived(sale);
    if (paid) { byMethod.cash += paid.cash; byMethod[method === 'transfer' || method === 'mixed' ? 'transfer' : 'other'] += paid.bank; continue; }
    const slot = method === 'cash' ? 'cash' : method === 'transfer' ? 'transfer' : 'other';
    byMethod[slot] += Number(sale.total) || 0;
  }
  for (const event of creditRepayments(store, window.start, window.end)) {
    const split = event.allocation || { cash: event.method === 'cash' ? event.amount : 0, bank: event.method === 'cash' ? 0 : event.amount };
    byMethod.cash += split.cash;
    byMethod[event.method === 'transfer' || event.method === 'mixed' ? 'transfer' : 'other'] += split.bank;
  }

  // Money spent, by type. Stock bought is not spending: the shop still owns it.
  const expenses = (store.expenses || []).filter(expense => {
    const time = timeOf(expense.date);
    return time >= window.start && time < window.end && !isStockPurchase(expense) && Number(expense.amount) > 0;
  });
  const groups = new Map<string, number>();
  for (const expense of expenses) {
    const note = String(expense.note || '');
    const label = /\b(fuel|diesel|petrol|gas)\b/i.test(note) ? 'Fuel'
      : expense.category === 'Salaries' ? 'Wages'
      : expense.category === 'Utilities' ? 'Light and utilities'
      : expense.category === 'Consumables' ? 'Supplies'
      : expense.category || 'Other';
    groups.set(label, (groups.get(label) || 0) + (Number(expense.amount) || 0));
  }
  const spending: MonthInsights['spending'] = [...groups.entries()].map(([label, amount]) => ({ label, amount }));
  const rentShare = monthlyRent(store.profile?.rent);
  if (rentShare > 0 && !groups.has('Rent')) spending.push({ label: 'Rent', amount: rentShare, note: 'Monthly share of the rent in your profile' });
  spending.sort((a, b) => b.amount - a.amount);

  // What each service or product brings in a piece, and keeps after supplies.
  const runningPerUnit = laundry && report.pieces > 0 && !report.costsLearning ? report.variableCosts / report.pieces : null;
  const lineMap = new Map<string, { units: number; value: number; profit: number }>();
  for (const line of month.flatMap(visit => visit.lines)) {
    const row = lineMap.get(line.name) || { units: 0, value: 0, profit: 0 };
    row.units += line.units; row.value += line.value; row.profit += line.profit || 0;
    lineMap.set(line.name, row);
  }
  const lines = [...lineMap.entries()].filter(([, row]) => row.units > 0).map(([name, row]) => {
    const price = row.value / row.units;
    const margin = laundry ? (runningPerUnit === null ? null : price - runningPerUnit) : row.profit / row.units;
    return { name, units: row.units, value: row.value, price, margin };
  }).sort((a, b) => b.value - a.value);

  const monthUnits = units(month);
  const marginEach = monthUnits > 0 && laundry && runningPerUnit !== null
    ? sum(month, visit => visit.value) / monthUnits - runningPerUnit
    : null;
  const breakEvenUnits = marginEach && marginEach > 0 && fixed > 0 ? Math.ceil(fixed / marginEach) : null;

  // Customers.
  const firstSeen = new Map<string, number>();
  const history = new Map<string, { name: string; dates: number[] }>();
  for (const visit of all) {
    if (!visit.customer) continue;
    firstSeen.set(visit.customer, Math.min(firstSeen.get(visit.customer) ?? Infinity, visit.at));
    const entry = history.get(visit.customer) || { name: visit.name, dates: [] };
    entry.dates.push(visit.at);
    history.set(visit.customer, entry);
  }
  const named = (list: Visit[]) => list.filter(visit => visit.customer);
  const people = new Set(named(month).map(visit => visit.customer!));
  const peopleBefore = new Set(named(before).map(visit => visit.customer!));
  const known = [...history.values()].filter(entry => entry.dates.some(date => date < until));
  const quiet = [...history.values()]
    .map(entry => ({ ...entry, dates: entry.dates.filter(date => date < until).sort((a, b) => a - b) }))
    .filter(entry => entry.dates.length >= 3)
    .filter(entry => {
      const last = entry.dates[entry.dates.length - 1];
      const habit = quietAfterDays({ purchaseHistory: entry.dates.map(date => ({ date: new Date(date).toISOString() })), lastPurchaseDate: new Date(last).toISOString() } as any);
      return until - last > habit * DAY;
    })
    .map(entry => ({ name: entry.name, visits: entry.dates.length, lastAt: entry.dates[entry.dates.length - 1] }))
    .sort((a, b) => b.visits - a.visits)
    .slice(0, 5);

  // Busy days and hours, by when the work came in.
  const days = [1, 2, 3, 4, 5, 6, 0].map(weekday => {
    const list = month.filter(visit => new Date(visit.at).getDay() === weekday);
    return { day: WEEKDAYS[weekday], visits: list.length, value: sum(list, visit => visit.value) };
  });
  const blocks = new Map<number, number>();
  for (const visit of month) {
    const block = Math.floor(new Date(visit.at).getHours() / 2) * 2;
    blocks.set(block, (blocks.get(block) || 0) + 1);
  }
  const topBlock = [...blocks.entries()].sort((a, b) => b[1] - a[1])[0];
  const hour = (h: number) => new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' });
  const topHours = topBlock ? `${hour(topBlock[0])} and ${hour(topBlock[0] + 2)}` : null;

  // Clothes ready and not collected: today's shelf, so only on this month.
  let uncollected: MonthInsights['uncollected'] = null;
  if (laundry && isCurrent) {
    const waiting = uncollectedBundles(store, now);
    uncollected = {
      count: waiting.count,
      pieces: sum(waiting.list, bundle => bundle.pieceCount || 0),
      value: waiting.value,
      unpaid: waiting.toPay,
      over14: waiting.list.filter(bundle => bundle.daysWaiting > 14).length,
      over30: waiting.list.filter(bundle => bundle.daysWaiting > 30).length,
    };
  }

  return {
    key: report.key,
    label: report.label,
    previousLabel: new Date(prevStart).toLocaleDateString(undefined, { month: 'long' }),
    isCurrent,
    sameDays: isCurrent,
    laundry,
    report,
    profit,
    workTakenIn: { now: sum(month, visit => visit.value), before: sum(before, visit => visit.value) },
    received: { now: received(store, window.start, window.end), before: received(store, prevStart, prevEnd) },
    visits: { now: month.length, before: before.length },
    units: { now: monthUnits, before: units(before) },
    byMethod,
    spending,
    lines,
    runningPerUnit,
    breakEvenUnits,
    customers: {
      total: people.size,
      returning: [...people].filter(id => (firstSeen.get(id) ?? Infinity) < window.start).length,
      spendEach: people.size ? sum(named(month), visit => visit.value) / people.size : 0,
      spendEachBefore: peopleBefore.size ? sum(named(before), visit => visit.value) / peopleBefore.size : 0,
      everTotal: known.length,
      everOnce: known.filter(entry => entry.dates.filter(date => date < until).length === 1).length,
      quiet,
    },
    days,
    topHours,
    uncollected,
    gaps: recordGaps(store, window.start, window.end, until),
  };
}

/**
 * Records that look missing or wrong, said plainly. A report is only as true
 * as what was written down, and the owner can only fix what they can see.
 */
export function recordGaps(store: StoreData, start: number, end: number, until: number): string[] {
  const gaps: string[] = [];
  const expenses = store.expenses || [];
  const inMonth = expenses.filter(expense => { const at = timeOf(expense.date); return at >= start && at < end; });

  const at = new Date((start + end) / 2); // the month's middle, whatever the clock's time zone
  const month = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}`;
  // Only people who worked that month, including those who have since left.
  for (const worker of [...(store.staffMembers || []), ...(store.pastStaff || [])].filter(w => isSalaried(w) && workedDuring(w, start, end))) {
    const name = String(worker.name || '').trim();
    if (!name) continue;
    const named = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    // A payday record names the worker and the month; one typed by hand goes by its note and date.
    const paid = sum(expenses.filter(expense => expense.category === 'Salaries'
      && (expense.paidTo ? expense.paidTo === worker.id : named.test(String(expense.note || '')))
      && (expense.payMonth ? expense.payMonth === month : inMonth.includes(expense))), expense => Number(expense.amount) || 0);
    if (paid < Number(worker.monthlySalary)) gaps.push(`${name}'s ${naira(Number(worker.monthlySalary))} wage isn't recorded as paid yet.`);
  }

  for (const expense of inMonth) {
    const amount = Number(expense.amount);
    if (amount > 0 && amount < 100) {
      gaps.push(`"${String(expense.note || expense.category || 'An expense').trim()}" on ${shortDate(timeOf(expense.date))} is saved as ${naira(amount)}. It may be a typo.`);
    }
  }

  // Supplies bought in the last four months but not for over a month.
  const lastBought = new Map<string, number>();
  for (const expense of expenses) {
    if (expense.category !== 'Consumables') continue;
    const at = timeOf(expense.date);
    const name = String(expense.note || '').split('×')[0].trim();
    if (!name || /\b(fuel|diesel|petrol|gas)\b/i.test(name) || !Number.isFinite(at) || at >= until) continue;
    lastBought.set(name, Math.max(lastBought.get(name) || 0, at));
  }
  for (const [name, at] of lastBought) {
    if (until - at > 30 * DAY && until - at < 120 * DAY) gaps.push(`${name} was last recorded on ${shortDate(at)}.`);
  }
  return gaps;
}

/** "+35%", "−12%", or null when there is nothing to compare with. */
export function change({ now, before }: Compared): number | null {
  return before > 0 ? Math.round(((now - before) / before) * 100) : null;
}

/** The month in one sentence, said before any figure. */
export function verdict(insights: MonthInsights): string {
  const work = change(insights.workTakenIn);
  const against = insights.sameDays ? `the same days of ${insights.previousLabel}` : insights.previousLabel;
  const trend = work === null ? `There's no ${insights.previousLabel} to compare with yet.`
    : work >= 5 ? `Work taken in is up ${work}% on ${against}.`
    : work <= -5 ? `Work taken in is down ${Math.abs(work)}% on ${against}.`
    : `Work taken in is about level with ${against}.`;
  if (insights.report.costsLearning) return `${trend} Profit shows once your costs are recorded.`;
  const result = insights.profit >= 0
    ? `${insights.isCurrent ? 'So far it has' : 'It'} kept about ${naira(insights.profit)} after costs.`
    : `${insights.isCurrent ? 'So far it is' : 'It was'} ${naira(Math.abs(insights.profit))} short of its costs.`;
  return `${trend} ${result}`;
}
