/**
 * A worker who leaves, is let go, or comes back.
 *
 * Deleting a worker used to be the only way, and it lost what the shop still
 * owed them: part of a month's salary, pieces done and not yet paid for.
 * Now the owner picks the last day, sees what is owed, pays it, and the person
 * moves to Past workers. Out of staffMembers they cannot sign in (every cloud
 * check reads that list) and no reminder asks about them again. Their PIN is
 * not kept: someone brought back is given a new one.
 */
import type { ExpensePaidFrom, StaffMember, StoreData } from '@/types/store';
import { addExpense, saveStore } from '@/lib/store-data';
import { recordActivityLog } from '@/lib/activity-log';
import { hasMonthlySalary, payWorker, workerEarnings } from '@/lib/piece-work';
import { paydayIn } from '@/lib/payday';
import { readyIroning, settleReadyIroning } from '@/lib/ready-ironing';
import { shopLaundryRecords } from '@/lib/shop-laundry';
import { resolveBusinessType } from '@/lib/business-runtime';

const DAY = 86_400_000;
const money = (value: number) => Math.round(value * 100) / 100;

function startOfDay(at: number): number {
  const date = new Date(at);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

const payDayChosen = (member: Pick<StaffMember, 'payDay'>) => Number(member.payDay) >= 1 && Number(member.payDay) <= 31;

export interface LeavingPay {
  /** Salary from the day after the last pay day to the last day of work. Null: no pay day picked, so it is not worked out. */
  salary: number | null;
  /** First day that salary covers. */
  salaryFrom: number | null;
  /** Whether this person is on a monthly salary at all. */
  onSalary: boolean;
  /** Approved pieces not yet paid for. */
  pieces: number;
  readyIroningAmount: number;
  /** Pieces still waiting for the owner's OK: not counted. */
  piecesWaiting: number;
  total: number;
}

function lastDayEnd(lastDay: number): number {
  const end = new Date(startOfDay(lastDay));
  end.setDate(end.getDate() + 1);
  return end.getTime();
}

function ironingForLeaving(store: StoreData, member: StaffMember, lastDay: number) {
  const bundles = resolveBusinessType(store) === 'laundry' ? shopLaundryRecords(store.accessCode) : [];
  const to = lastDayEnd(lastDay);
  const rows = readyIroning(store, member, bundles, 0, to).rows.filter(row => row.status === 'owed');
  return { bundles, to, rows, amount: money(rows.reduce((sum, row) => sum + row.amount, 0)) };
}

/** What the shop still owes someone whose last day of work is `lastDay`. */
export function leavingPay(store: StoreData, member: StaffMember, lastDay: number): LeavingPay {
  const last = startOfDay(lastDay);
  const ready = ironingForLeaving(store, member, lastDay);
  const readyIds = new Set(ready.rows.map(row => row.entry.id));
  const payments = store.workerPayments || [];
  const linked = new Set(payments.flatMap(payment => payment.pieceWorkIds || []));
  const legacyStore = {
    ...store,
    pieceWork: (store.pieceWork || []).filter(entry => !linked.has(entry.id) && !readyIds.has(entry.id) && Date.parse(entry.readyAt || entry.at) < ready.to),
    workerPayments: payments.filter(payment => !payment.pieceWorkIds?.length),
  };
  const earnings = workerEarnings(legacyStore, member.id, ready.to - 1);
  const pieces = money(earnings.balance + ready.amount);
  const piecesWaiting = money(earnings.awaitingApproval);
  const monthly = Math.max(0, Number(member.monthlySalary) || 0);
  const onSalary = hasMonthlySalary(member) && monthly > 0;

  let salary: number | null = 0;
  let salaryFrom: number | null = null;
  if (onSalary && !payDayChosen(member)) {
    salary = null;
  } else if (onSalary) {
    // The last pay day before the last day of work. On a pay day itself the
    // whole month up to it is still owed, so it is strictly before.
    const date = new Date(last);
    let previous = paydayIn(member, date.getFullYear(), date.getMonth());
    if (previous >= last) {
      const back = new Date(date.getFullYear(), date.getMonth() - 1, 1);
      previous = paydayIn(member, back.getFullYear(), back.getMonth());
    }
    const after = new Date(previous);
    const forward = new Date(after.getFullYear(), after.getMonth() + 1, 1);
    const next = paydayIn(member, forward.getFullYear(), forward.getMonth());
    const monthDays = Math.max(1, Math.round((next - previous) / DAY));
    // Somebody who started after that pay day is owed from their first day.
    const joined = member.addedAt ? startOfDay(new Date(member.addedAt).getTime()) : NaN;
    const from = Number.isFinite(joined) && joined > previous ? joined : previous + DAY;
    const days = Math.max(0, Math.round((last - from) / DAY) + 1);
    salary = Math.min(monthly, Math.round((monthly * days) / monthDays));
    salaryFrom = from;
  }

  return { salary, salaryFrom, onSalary, pieces, readyIroningAmount: ready.amount, piecesWaiting, total: money((salary ?? 0) + pieces) };
}

/**
 * They have left. What is paid goes to their pieces first (so the pieces read
 * as paid), the rest is salary. Then they move to Past workers.
 */
export function workerLeaves(
  store: StoreData,
  memberId: string,
  options: { lastDay: number; amount: number; paidFrom: ExpensePaidFrom; now?: number },
): StoreData {
  const member = (store.staffMembers || []).find(person => person.id === memberId);
  if (!member) return store;
  const now = options.now ?? Date.now();
  const at = new Date(now);
  const amount = money(Math.max(0, Number(options.amount) || 0));
  const first = String(member.name || '').trim().split(/\s+/)[0] || 'staff';

  let next = store;
  if (amount > 0) {
    const owed = leavingPay(store, member, options.lastDay);
    const ready = ironingForLeaving(store, member, options.lastDay);
    if (amount < ready.amount) return store;
    if (ready.rows.length) {
      next = settleReadyIroning(next, member, ready.bundles, ready.rows.map(row => row.entry.id), 0, ready.to, options.paidFrom, at);
      if (next === store) return store;
    }
    const forPieces = money(Math.min(amount - ready.amount, owed.pieces - ready.amount));
    const forSalary = money(amount - ready.amount - forPieces);
    if (forPieces > 0) next = payWorker(next, member, forPieces, 'last pay', at, options.paidFrom, { deferSave: true });
    if (forSalary > 0) {
      next = addExpense(next, {
        amount: forSalary,
        category: 'Salaries',
        date: at.toISOString(),
        note: `Salary for ${first}, last pay`,
        paidFrom: options.paidFrom,
        paidTo: member.id,
      }, undefined, undefined, undefined, { deferSave: true });
    }
  }

  const { pin: _pin, pinHash: _pinHash, ...kept } = member;
  const past: StaffMember = {
    ...kept,
    pin: '',
    leftAt: new Date(startOfDay(options.lastDay)).toISOString(),
    ...(amount > 0 ? { lastPay: { amount, paidFrom: options.paidFrom, at: at.toISOString() } } : {}),
  };
  next = {
    ...next,
    staffMembers: (next.staffMembers || []).filter(person => person.id !== member.id),
    pastStaff: [past, ...(next.pastStaff || []).filter(person => person.id !== member.id)],
  };
  next = recordActivityLog(next, 'Owner', 'owner', `${member.name} left the team${amount > 0 ? `, paid ₦${amount.toLocaleString()} on leaving` : ''}`);
  saveStore(next);
  return next;
}

/** Back on the team, with the details (and new PIN) the owner just saved. */
export function bringBackWorker(store: StoreData, memberId: string, updates: Partial<StaffMember>, now: number = Date.now()): StoreData {
  const past = (store.pastStaff || []).find(person => person.id === memberId);
  if (!past) return store;
  const { leftAt: _leftAt, lastPay: _lastPay, ...kept } = past;
  // Started again today: no pay day is asked about from the time they were away.
  const back: StaffMember = { ...kept, ...updates, id: past.id, addedAt: new Date(now).toISOString() };
  let next: StoreData = {
    ...store,
    staffMembers: [back, ...(store.staffMembers || []).filter(person => person.id !== memberId)],
    pastStaff: (store.pastStaff || []).filter(person => person.id !== memberId),
  };
  next = recordActivityLog(next, 'Owner', 'owner', `${back.name} is back on the team`);
  saveStore(next);
  return next;
}
