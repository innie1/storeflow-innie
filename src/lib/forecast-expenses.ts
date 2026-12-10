import type { StoreData, Expense } from '@/types/store';
import { isStockPurchase } from '@/lib/store-data';
import { monthlyRent, rentFrequency } from '@/lib/rent';
import { hasMonthlySalary } from '@/lib/piece-work';
import { FORECAST_DAY, forecastDay } from './forecast-calendar';

const amount = (n: unknown) => Number.isFinite(Number(n)) ? Math.max(0, Number(n)) : 0;
const name = (s: string | undefined) => (s || '').replace(/\s*\(recurring bill\)\s*$/i, '').trim().toLowerCase();
/** Monthly occurrences retain the original day after February/short months. */
function occurrences(anchor: number, months: number, weekly: boolean, from: number, to: number) {
  if (!Number.isFinite(anchor)) return 0;
  if (weekly) {
    const first = anchor + Math.max(0, Math.ceil((from - anchor) / (7 * FORECAST_DAY))) * 7 * FORECAST_DAY;
    return Math.max(0, Math.ceil((to - first) / (7 * FORECAST_DAY)));
  }
  const base = new Date(anchor + 3_600_000);
  const start = new Date(from + 3_600_000);
  let step = Math.max(0, Math.floor(((start.getUTCFullYear() - base.getUTCFullYear()) * 12 + start.getUTCMonth() - base.getUTCMonth()) / months));
  let count = 0;
  for (; step < 12000; step++) {
    const month = base.getUTCMonth() + step * months;
    const last = new Date(Date.UTC(base.getUTCFullYear(), month + 1, 0)).getUTCDate();
    const at = Date.UTC(base.getUTCFullYear(), month, Math.min(base.getUTCDate(), last)) - 3_600_000;
    if (at >= to) break;
    if (at >= from) count++;
  }
  return count;
}
/** Known commitments replace matching historical costs, never both. */
export function forecastExpenses(store: StoreData, from: number, to: number, historyFrom: number, historyTo: number): number {
  const matches: ((e: Expense) => boolean)[] = [];
  let known = 0;
  const days = (to - from) / FORECAST_DAY;
  const add = (value: number, date: string | undefined, months: number, weekly: boolean) => {
    const due = forecastDay(date || '');
    known += Number.isFinite(due)
      ? value * occurrences(due, months, weekly, from, to)
      : value * days / (weekly ? 7 : months * 365.25 / 12);
  };
  const rent = store.profile?.rent;
  if (monthlyRent(rent) > 0) {
    add(amount(rent?.amount), rent?.dueDate, rentFrequency(rent) === 'yearly' ? 12 : rentFrequency(rent) === 'quarterly' ? 3 : 1, false);
    matches.push(e => e.category === 'Rent');
  }
  const staff = (store.staffMembers || []).filter(s => hasMonthlySalary(s) && amount(s.monthlySalary) > 0);
  for (const member of staff) {
    // Salary is an earned cost even when no payday has been configured.
    known += amount(member.monthlySalary) * 12 / 365.25 * days;
    matches.push(e => e.category === 'Salaries' && e.paidTo === member.id);
  }
  for (const bill of store.recurringBills || []) {
    if (!bill.active || amount(bill.amount) === 0) continue;
    if (bill.category === 'Rent' && monthlyRent(rent) > 0) continue;
    if (bill.category === 'Salaries' && staff.length) continue;
    add(amount(bill.amount), bill.nextDueDate, 1, bill.frequency === 'weekly');
    matches.push(e => e.category === bill.category && (name(e.note) === name(bill.label) || (bill.category === 'Rent')));
  }
  const historyDays = Math.max(1, (historyTo - historyFrom) / FORECAST_DAY);
  const historical = (store.expenses || []).filter(e => {
    const date = forecastDay(e.date);
    return date >= historyFrom && date < historyTo && !isStockPurchase(e) && !matches.some(match => match(e));
  }).reduce((sum, e) => sum + amount(e.amount), 0);
  return known + historical / historyDays * days;
}
