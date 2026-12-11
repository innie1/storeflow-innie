import { StoreData, Expense, RecurringBill } from '@/types/store';
import { generateId } from './ids';
import { loadStore, saveStore } from './load-save';
import { addExpense } from './expenses';

export function addRecurringBill(
  store: StoreData,
  bill: { label: string; amount: number; category: Expense['category']; frequency: 'weekly' | 'monthly'; nextDueDate: string }
): StoreData {
  const newBill: RecurringBill = {
    id: generateId(),
    label: bill.label,
    amount: bill.amount,
    category: bill.category,
    frequency: bill.frequency,
    firstDueDate: bill.nextDueDate,
    nextDueDate: bill.nextDueDate,
    active: true,
  };
  const updated = { ...store, recurringBills: [newBill, ...(store.recurringBills || [])] };
  saveStore(updated);
  return updated;
}

export function deleteRecurringBill(store: StoreData, id: string): StoreData {
  const updated = { ...store, recurringBills: (store.recurringBills || []).filter(b => b.id !== id) };
  saveStore(updated);
  return updated;
}

export function toggleRecurringBill(store: StoreData, id: string): StoreData {
  const updated = {
    ...store,
    recurringBills: (store.recurringBills || []).map(b => b.id === id ? { ...b, active: !b.active } : b),
  };
  saveStore(updated);
  return updated;
}

// Marks a bill as paid right now: logs it as a real Expense and advances
// nextDueDate to the following cycle (7 days for weekly, same day next
// month for monthly), so the reminder clock resets automatically instead
// of nagging about a bill that was just paid.
export function markRecurringBillPaid(store: StoreData, id: string, expectedDueDate: string): StoreData {
  const saved = loadStore(store.accessCode);
  if (saved) store = saved;
  const bill = (store.recurringBills || []).find(b => b.id === id);
  if (!bill || bill.nextDueDate !== expectedDueDate) return store;

  const current = new Date(bill.nextDueDate);
  const next = new Date(current);
  if (bill.frequency === 'weekly') {
    next.setDate(next.getDate() + 7);
  } else {
    const anchor = new Date(bill.firstDueDate || bill.nextDueDate);
    const lastDay = new Date(current.getFullYear(), current.getMonth() + 2, 0).getDate();
    next.setMonth(current.getMonth() + 1, Math.min(anchor.getDate(), lastDay));
  }

  const alreadyPaid = store.expenses.some(e => e.recurringBillId === id && e.billDueDate === expectedDueDate);
  const withExpense = alreadyPaid ? store : addExpense(store, {
    recurringBillId: bill.id,
    billDueDate: bill.nextDueDate,
    amount: bill.amount,
    category: bill.category,
    date: new Date().toISOString(),
    note: `${bill.label} (recurring bill)`,
  }, undefined, undefined, undefined, { deferSave: true, expenseId: `bill:${id}:${expectedDueDate}` });

  const updated = {
    ...withExpense,
    recurringBills: (withExpense.recurringBills || []).map(b =>
      b.id === id ? { ...b, firstDueDate: b.firstDueDate || bill.nextDueDate, nextDueDate: next.toISOString(), lastReminderDate: undefined } : b
    ),
  };
  saveStore(updated);
  return updated;
}
