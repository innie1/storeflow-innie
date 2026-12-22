import { splitOwed, paymentDeadline } from '@/lib/owed';
/**
 * Money to keep aside, and when each cost next comes round.
 *
 * The savings card only knew the rent. A shop that put the rent away every
 * week could still be caught out by the salary at the month's end, or by
 * soap running out on a busy Saturday with the day's money already spent.
 * Every cost that comes back is listed here with what a day of it comes to,
 * so the owner can see how much of today's money is already spoken for.
 *
 * Rent, salaries and the bills the owner set up are known: the amount and
 * the day come from the shop's own settings. Soap, light and fuel are
 * learned from the buys already recorded: how much was spent each time and
 * how long it lasted.
 *
 * A guess that turns out wrong corrects itself. Soap does not run out on a
 * date; it runs out after so many clothes. So once a lot has been finished
 * and the clothes it washed are known, the next buy is worked out from the
 * clothes washed since the last one and how many are coming in now. A slow
 * week pushes the day back, a busy one brings it forward, with a line saying
 * why it moved.
 */

import type { ExpenseCategory, ExpensePaidFrom, StaffMember, StoreData } from '@/types/store';
import { addExpense } from '@/lib/store-data';
import { monthlyRent, rentFrequency } from '@/lib/rent';
import { receivedBetween } from '@/lib/money-figures';
import { consumablePace, utilityKey, utilityPace, washesClothes, MIN_PIECES_TO_ESTIMATE, type SupplyPace } from '@/lib/cost-estimator';
import { isSalaried, paydayIn, salaryRecordedFor } from '@/lib/payday';
import { shopLaundryRecords } from '@/lib/shop-laundry';
import { shopStorage } from '@/lib/shop-storage';
import { powerUsed } from '@/lib/power-days';

const DAY = 86400000;
/** A pay day picked in Staff, not the last-day-of-the-month stand-in. */
const payDayChosen = (member: { payDay?: number }) => Number(member.payDay) >= 1 && Number(member.payDay) <= 31;
const YEAR_DAYS = 365;
const naira = (value: number) => `₦${Math.round(value).toLocaleString()}`;
const cap = (text: string) => (text ? `${text[0].toUpperCase()}${text.slice(1)}` : text);
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function startOfDay(at: number): number {
  const date = new Date(at);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function addMonths(at: number, months: number): number {
  const date = new Date(at);
  const day = date.getDate();
  date.setDate(1);
  date.setMonth(date.getMonth() + months);
  const last = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(day, last));
  return date.getTime();
}

/** Whole days from today to that day: 0 today, 1 tomorrow, -1 yesterday. */
export function daysAway(at: number, now: number = Date.now()): number {
  return Math.round((startOfDay(at) - startOfDay(now)) / DAY);
}

/** "Today", "Tomorrow", "Wed, in 2 days", "Sat 6 Dec". */
export function whenInWords(at: number, now: number = Date.now()): string {
  const away = daysAway(at, now);
  const date = new Date(at);
  if (away <= 0) return 'Today';
  if (away === 1) return 'Tomorrow';
  if (away < 7) return `${WEEKDAYS[date.getDay()].slice(0, 3)}, in ${away} days`;
  return `${WEEKDAYS[date.getDay()].slice(0, 3)} ${date.getDate()} ${SHORT_MONTHS[date.getMonth()]}`;
}

/** "Wednesday", or "Wednesday 10 Dec" past this week. */
export function dayName(at: number, now: number = Date.now()): string {
  const date = new Date(at);
  const away = daysAway(at, now);
  if (away <= 0) return 'today';
  if (away === 1) return 'tomorrow';
  return away < 7 ? WEEKDAYS[date.getDay()] : `${WEEKDAYS[date.getDay()]} ${date.getDate()} ${SHORT_MONTHS[date.getMonth()]}`;
}

export interface CostLine {
  key: string;
  /** "Rent", "Salary · Ada", "Soap", "Light". */
  label: string;
  kind: 'rent' | 'salary' | 'bill' | 'supply';
  /** What one payment or one buy comes to. */
  amount: number;
  /** "₦100,000 a month", "₦8,000 about every 10 days". */
  howOften: string;
  /** What to keep aside for it each day. */
  perDay: number;
  /** Midnight on the day it is next due; null when the shop has not said. */
  nextDue: number | null;
  /** What a day's keeping aside since it was last paid comes to, at most the amount. Null when not known. */
  readyByNow: number | null;
  /** Learned from the buys, not set in the settings. */
  learned: boolean;
  /** One payment round: a reminder answered for it is not asked again. */
  cycle: string;
  /** Why a learned date moved from the usual gap, when it did. */
  moved?: string;
  /** What a payment of it is saved under when the owner says it is paid. */
  category: ExpenseCategory;
  /** The supply it is, so a buy saved from the reminder teaches the next guess. */
  supply?: string;
}

export interface CostPlan {
  lines: CostLine[];
  /** All of it, a day. */
  perDay: number;
  receivedToday: number;
  /** Today's share: never more than came in. */
  keepToday: number;
  /** What came in today less a day's keeping aside. Negative: short. */
  freeToday: number;
}

function middle(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const half = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

function counted(store: StoreData, soap: boolean): { at: number; pieces: number }[] {
  const accessCode = String(store.accessCode || '');
  try {
    return (accessCode ? shopLaundryRecords(accessCode) : [])
      .filter(record => !soap || washesClothes(record))
      .map(record => ({ at: Date.parse(String(record.createdAt || '')), pieces: Number(record.pieceCount) || 0 }))
      .filter(record => Number.isFinite(record.at) && record.pieces > 0);
  } catch {
    return [];
  }
}

/** When a supply will next be bought: from the usual gap, then from the clothes washed. */
function supplyLine(pace: SupplyPace, label: string, key: string, records: { at: number; pieces: number }[], now: number, category: ExpenseCategory): CostLine | null {
  const trips = pace.lots;
  if (trips.length < 2) return null;
  const recentTrips = trips.slice(-4);
  const gaps = recentTrips.slice(1).map((trip, index) => (trip.boughtAt - recentTrips[index].boughtAt) / DAY);
  const gapDays = Math.max(1, Math.round(middle(gaps)));
  const latest = trips[trips.length - 1];
  // Stopped buying it: not a cost any more.
  if (now - latest.boughtAt > Math.max(60, gapDays * 3) * DAY) return null;
  const amount = Math.round(recentTrips.slice(-3).reduce((sum, trip) => sum + trip.amount, 0) / Math.min(3, recentTrips.length));
  const perDay = amount / gapDays;
  const today = startOfDay(now);

  const byDays = startOfDay(latest.boughtAt + gapDays * DAY);
  let due = byDays;
  let moved: string | undefined;

  // By the clothes: how many a lot usually washes, scaled to what was bought, and how fast they come now.
  const finished = trips.filter(lot => lot.finished).slice(-3);
  const usual = finished.length ? finished.reduce((sum, lot) => sum + lot.washed, 0) / finished.length : 0;
  const usualAmount = finished.length ? finished.reduce((sum, lot) => sum + lot.amount, 0) / finished.length : 0;
  if (usual >= MIN_PIECES_TO_ESTIMATE && usualAmount > 0) {
    const lasts = usual * (latest.amount / usualAmount);
    const left = lasts - latest.washed;
    const recent = records.filter(record => record.at >= now - 14 * DAY && record.at <= now).reduce((sum, record) => sum + record.pieces, 0) / 14;
    const rate = recent > 0 ? recent : usual / gapDays;
    const byClothes = left <= 0 ? today : startOfDay(now + (left / rate) * DAY);
    due = byClothes;
    const when = Math.max(byClothes, today);
    const shift = Math.round((byClothes - byDays) / DAY);
    if (shift >= 2) {
      moved = `Fewer clothes than usual were washed since the last buy (${Math.round(latest.washed)} so far; one usually lasts about ${Math.round(lasts)}). So it should last until ${dayName(when, now)}.`;
    } else if (shift <= -2) {
      moved = `More clothes than usual are coming in (${Math.round(latest.washed)} washed since the last buy), so it may run out sooner: ${dayName(when, now)}.`;
    }
  }

  // A date is only given once there is a pattern to go by: two gaps between
  // buys, not one. And a day already well past means the buy was not
  // recorded, or the shop stopped: saying "due today" again every morning
  // would be a guess, so it waits for the next buy instead.
  const knownDate = trips.length >= 3 && due >= today - DAY;
  const nextDue = knownDate ? Math.max(due, today) : null;
  if (!knownDate) moved = undefined;

  return {
    key,
    label,
    kind: 'supply',
    amount,
    howOften: `${naira(amount)} about every ${gapDays} ${gapDays === 1 ? 'day' : 'days'}`,
    perDay,
    nextDue,
    readyByNow: Math.min(amount, Math.max(0, ((now - latest.boughtAt) / DAY) * perDay)),
    learned: true,
    cycle: `${key}:${new Date(latest.boughtAt).toISOString().slice(0, 10)}`,
    moved,
    category,
    supply: pace.key,
  };
}

/** The next time a repeating date comes round, from a date it fell on. */
function rollForward(from: number, stepMonths: number, stepDays: number, today: number): number {
  let at = startOfDay(from);
  for (let guard = 0; at < today && guard < 600; guard += 1) {
    at = stepDays ? at + stepDays * DAY : startOfDay(addMonths(at, stepMonths));
  }
  return at;
}

export function costPlan(store: StoreData, now: number = Date.now()): CostPlan {
  const today = startOfDay(now);
  const lines: CostLine[] = [];
  const bills = (store.recurringBills || []).filter(bill => bill.active && Number(bill.amount) > 0);

  // Rent, from the shop profile.
  const rent = store.profile?.rent;
  const rentMonth = monthlyRent(rent);
  if (rentMonth > 0 && rent) {
    const frequency = rentFrequency(rent);
    const months = frequency === 'yearly' ? 12 : frequency === 'quarterly' ? 3 : 1;
    const amount = Math.max(0, Number(rent.amount) || 0);
    const perDay = (rentMonth * 12) / YEAR_DAYS;
    const due = Date.parse(String(rent.dueDate || ''));
    const nextDue = Number.isFinite(due) ? rollForward(due, months, 0, today) : null;
    const since = nextDue !== null ? addMonths(nextDue, -months) : null;
    lines.push({
      key: 'rent',
      label: 'Rent',
      kind: 'rent',
      amount,
      howOften: `${naira(amount)} ${frequency === 'yearly' ? 'a year' : frequency === 'quarterly' ? 'every 3 months' : 'a month'}`,
      perDay,
      nextDue,
      readyByNow: since !== null ? Math.min(amount, Math.max(0, ((now - since) / DAY) * perDay)) : null,
      learned: false,
      cycle: `rent:${nextDue ?? 'none'}`,
      category: 'Rent',
    });
  }

  // Salaries, from the staff settings: the next payday not yet paid.
  const salaried = (store.staffMembers || []).filter(isSalaried);
  for (const member of salaried) {
    const amount = Number(member.monthlySalary) || 0;
    const first = String(member.name || '').trim().split(/\s+/)[0] || 'staff';
    const perDay = (amount * 12) / YEAR_DAYS;
    // No pay day chosen in Staff: the date is not known, so none is guessed.
    // The salary still counts in what to keep aside.
    if (!payDayChosen(member)) {
      lines.push({
        key: `salary:${member.id}`,
        label: `Salary · ${first}`,
        kind: 'salary',
        amount,
        howOften: `${naira(amount)} a month`,
        perDay,
        nextDue: null,
        readyByNow: null,
        learned: false,
        cycle: `salary:${member.id}:none`,
        category: 'Salaries',
      });
      continue;
    }
    const date = new Date(now);
    let payday = paydayIn(member, date.getFullYear(), date.getMonth());
    const month = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    if (payday < today || salaryRecordedFor(store, member, month, payday) >= amount) {
      payday = paydayIn(member, date.getMonth() === 11 ? date.getFullYear() + 1 : date.getFullYear(), (date.getMonth() + 1) % 12);
    }
    const before = new Date(payday);
    const previous = paydayIn(member, before.getMonth() === 0 ? before.getFullYear() - 1 : before.getFullYear(), (before.getMonth() + 11) % 12);
    lines.push({
      key: `salary:${member.id}`,
      label: `Salary · ${first}`,
      kind: 'salary',
      amount,
      howOften: `${naira(amount)} a month`,
      perDay,
      nextDue: payday,
      readyByNow: Math.min(amount, Math.max(0, ((now - previous) / DAY) * perDay)),
      learned: false,
      cycle: `salary:${member.id}:${payday}`,
      category: 'Salaries',
    });
  }

  // The bills the owner set up. Rent and salaries already come from their own settings.
  for (const bill of bills) {
    if (bill.category === 'Rent' && rentMonth > 0) continue;
    if (bill.category === 'Salaries' && salaried.length) continue;
    const amount = Number(bill.amount) || 0;
    const weekly = bill.frequency === 'weekly';
    const perDay = weekly ? amount / 7 : (amount * 12) / YEAR_DAYS;
    const due = Date.parse(String(bill.nextDueDate || ''));
    const nextDue = Number.isFinite(due) ? rollForward(due, weekly ? 0 : 1, weekly ? 7 : 0, today) : null;
    const since = nextDue !== null ? (weekly ? nextDue - 7 * DAY : addMonths(nextDue, -1)) : null;
    lines.push({
      key: `bill:${bill.id}`,
      label: bill.label || String(bill.category),
      kind: 'bill',
      amount,
      howOften: `${naira(amount)} ${weekly ? 'a week' : 'a month'}`,
      perDay,
      nextDue,
      readyByNow: since !== null ? Math.min(amount, Math.max(0, ((now - since) / DAY) * perDay)) : null,
      learned: false,
      cycle: `bill:${bill.id}:${nextDue ?? 'none'}`,
      category: bill.category || 'Other',
    });
  }

  // Soap, light and fuel: learned from the buys. A bill the owner set up for the same thing wins.
  const billKeys = new Set(bills.filter(bill => bill.category === 'Utilities').map(bill => utilityKey({ note: bill.label })));
  const soapRecords = counted(store, true);
  const allRecords = counted(store, false);
  for (const pace of consumablePace(store)) {
    const label = cap(pace.key.replace(/\s+[x×]\s*\d+$/i, ''));
    const line = supplyLine(pace, label, `supply:${pace.key}`, soapRecords, now, 'Consumables');
    if (line) lines.push(line);
  }
  for (const pace of utilityPace(store)) {
    if (billKeys.has(pace.key)) continue;
    // Payments saved with no name: light, water and fuel mixed together
    // cannot say when any one of them is next due.
    if (pace.key === 'utilities') continue;
    const label = pace.key === 'electricity' ? 'Light' : cap(pace.key);
    // Light runs out only on light days, fuel only on generator days.
    const used = allRecords.filter(record => powerUsed(store.powerDays, record.at, pace.key));
    const line = supplyLine(pace, label, `utility:${pace.key}`, used, now, 'Utilities');
    if (line) lines.push(line);
  }

  lines.sort((a, b) => b.perDay - a.perDay);
  const perDay = lines.reduce((sum, line) => sum + line.perDay, 0);
  const receivedToday = receivedBetween(store, today, now + 1);
  const keepToday = Math.round(perDay);
  return {
    lines,
    perDay,
    receivedToday,
    keepToday,
    freeToday: receivedToday - keepToday,
  };
}

/** Soonest first; the ones with no date last. */
export function comingUp(plan: CostPlan, limit = 5): CostLine[] {
  return plan.lines
    .filter(line => line.nextDue !== null)
    .sort((a, b) => (a.nextDue as number) - (b.nextDue as number))
    .slice(0, limit);
}

/* ─── Reminders, two days before ───────────────────────────────────────── */

/** Asked this many days before, and on the day. */
export const REMIND_DAYS_BEFORE = 2;

interface ReminderAnswer {
  answer: 'seen' | 'later';
  until?: string;
}

function remindersKey(accessCode: string): string {
  return `storeflow_cost_reminders_${String(accessCode || '').toUpperCase()}`;
}

function reminderAnswers(accessCode: string): Record<string, ReminderAnswer> {
  try {
    const parsed = JSON.parse(shopStorage.getItem(remindersKey(accessCode)) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** "Got it" stops it for this round; "Remind me tomorrow" until tomorrow. */
export function answerCostReminder(accessCode: string, cycle: string, answer: 'seen' | 'later', now: number = Date.now()): void {
  const all = reminderAnswers(accessCode);
  all[cycle] = answer === 'later' ? { answer, until: new Date(startOfDay(now) + DAY).toISOString() } : { answer };
  // Only the last hundred: old rounds are never asked about again anyway.
  const keep = Object.fromEntries(Object.entries(all).slice(-100));
  try { shopStorage.setItem(remindersKey(accessCode), JSON.stringify(keep)); } catch { /* storage full: asked again, nothing lost */ }
}

/**
 * The costs due within two days that the owner has not yet answered.
 * A salary on its payday is left to the payday question.
 */
export function costRemindersDue(store: StoreData, now: number = Date.now(), plan: CostPlan = costPlan(store, now)): CostLine[] {
  const answers = reminderAnswers(String(store.accessCode || ''));
  return comingUp(plan, 50).filter(line => {
    const away = daysAway(line.nextDue as number, now);
    if (away < 0 || away > REMIND_DAYS_BEFORE) return false;
    if (line.kind === 'salary' && away === 0) return false;
    const answer = answers[line.cycle];
    if (!answer) return true;
    if (answer.answer === 'later') return Date.parse(String(answer.until || '')) <= now;
    return false;
  });
}

/* ─── Pay day, set once from the reminder ──────────────────────────────── */

/** Salaried people with no pay day chosen yet, unless "Later" was said today. */
export function paydaysToSet(store: StoreData, now: number = Date.now()): StaffMember[] {
  const later = readJson<Record<string, string>>(`storeflow_payday_set_later_${codeOf(store)}`);
  return (store.staffMembers || [])
    .filter(isSalaried)
    .filter(member => !payDayChosen(member))
    .filter(member => !(Date.parse(String(later[member.id] || '')) > now));
}

/** "Later": asked again tomorrow. */
export function paydaySetLater(store: StoreData, memberId: string, now: number = Date.now()): void {
  const key = `storeflow_payday_set_later_${codeOf(store)}`;
  const later = readJson<Record<string, string>>(key);
  later[memberId] = new Date(startOfDay(now) + DAY).toISOString();
  writeJson(key, later);
}

/* ─── "Have you paid?" and what was not paid yet ───────────────────────── */

/** A cost that came round and was answered "Not yet": asked again each day for a week. */
export interface UnpaidAsk {
  cycle: string;
  label: string;
  kind: CostLine['kind'];
  amount: number;
  category: ExpenseCategory;
  supply?: string;
  /** Midnight on the day it was due. */
  due: number;
}

const UNPAID_DAYS = 7;
const unpaidKey = (store: StoreData) => `storeflow_cost_unpaid_${codeOf(store)}`;

/** Costs answered "Not yet", due to be asked about again now. */
export function unpaidAsks(store: StoreData, now: number = Date.now()): UnpaidAsk[] {
  const all = readJson<Record<string, UnpaidAsk>>(unpaidKey(store));
  const answers = reminderAnswers(codeOf(store));
  const team = new Set((store.staffMembers || []).map(member => member.id));
  return Object.values(all)
    .filter(ask => ask && now - ask.due < UNPAID_DAYS * DAY)
    // Somebody who has left is not asked about again.
    .filter(ask => !String(ask.cycle).startsWith('salary:') || team.has(String(ask.cycle).split(':')[1]))
    .filter(ask => {
      const answer = answers[ask.cycle];
      return !(answer?.answer === 'later' && Date.parse(String(answer.until || '')) > now);
    })
    .sort((a, b) => a.due - b.due);
}

/** "Not yet": kept, and asked again tomorrow. */
export function notPaidYet(store: StoreData, line: CostLine | UnpaidAsk, now: number = Date.now()): void {
  const all = readJson<Record<string, UnpaidAsk>>(unpaidKey(store));
  all[line.cycle] = {
    cycle: line.cycle,
    label: line.label,
    kind: line.kind,
    amount: line.amount,
    category: line.category,
    supply: line.supply,
    due: 'due' in line ? line.due : startOfDay(line.nextDue ?? now),
  };
  writeJson(unpaidKey(store), all);
  answerCostReminder(codeOf(store), line.cycle, 'later', now);
}

/** Paid, or not being paid this time: not asked about again. */
export function closeCostAsk(store: StoreData, cycle: string, now: number = Date.now()): void {
  const all = readJson<Record<string, UnpaidAsk>>(unpaidKey(store));
  delete all[cycle];
  writeJson(unpaidKey(store), all);
  answerCostReminder(codeOf(store), cycle, 'seen', now);
}

/** "Yes, paid": saved as the expense it is, so the books and the next guess both know. */
export function recordCostPaid(
  store: StoreData,
  line: Pick<UnpaidAsk, 'cycle' | 'label' | 'category' | 'supply'>,
  options: { amount: number; paidFrom: ExpensePaidFrom; now?: number },
): StoreData {
  const amount = Math.max(0, Math.round(Number(options.amount) || 0));
  const now = options.now ?? Date.now();
  if (amount <= 0) return store;
  const next = addExpense(
    store,
    {
      amount,
      category: line.category,
      date: new Date(now).toISOString(),
      note: line.label,
      ...(line.supply ? { supply: line.supply } : {}),
      paidFrom: options.paidFrom,
    },
    'Owner',
    'owner',
    `Recorded ${line.label}, ${naira(amount)}, from the cost reminder`,
  );
  closeCostAsk(store, line.cycle, now);
  return next;
}

function codeOf(store: StoreData): string {
  return String(store.accessCode || '').toUpperCase();
}

function readJson<T extends object>(key: string): T {
  try {
    const parsed = JSON.parse(shopStorage.getItem(key) || '{}');
    return (parsed && typeof parsed === 'object' ? parsed : {}) as T;
  } catch {
    return {} as T;
  }
}

function writeJson(key: string, value: unknown): void {
  try { shopStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full: asked again, nothing lost */ }
}

/* ─── Money owed with a pay-by day ─────────────────────────────────────── */

/** A balance whose pay-by day has come, for the reminder on the owner's phone. */
export interface PayByDue {
  id: string;
  name: string;
  balance: number;
  /** Midnight on the pay-by day. */
  payBy: number;
  cycle: string;
}

/** Balances due today, or up to three days late, not yet answered. */
export function payByDue(store: StoreData, now: number = Date.now()): PayByDue[] {
  const answers = reminderAnswers(codeOf(store));
  return splitOwed(store).debts
    .filter(owed => owed.status === 'pending' && owed.payBy && Number(owed.balance) > 0)
    .map(owed => {
      const payBy = startOfDay(paymentDeadline(owed)?.getTime() ?? NaN);
      return { id: owed.id, name: owed.customerName, balance: Number(owed.balance) || 0, payBy, cycle: `payby:${owed.id}:${payBy}` };
    })
    .filter(item => Number.isFinite(item.payBy))
    .filter(item => { const away = daysAway(item.payBy, now); return away <= 0 && away >= -3; })
    .filter(item => {
      const answer = answers[item.cycle];
      if (!answer) return true;
      return answer.answer === 'later' && Date.parse(String(answer.until || '')) <= now;
    })
    .sort((a, b) => a.payBy - b.payBy);
}
