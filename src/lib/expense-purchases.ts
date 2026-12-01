import type { ExpenseCategory, StoreData } from '@/types/store';

const purchasePattern = /^(.+?)\s+×\s+([0-9]+(?:\.[0-9]+)?)(?:\s+([^×]+))?$/u;
export const expenseItemKey = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();

export function readExpensePurchase(note: string | undefined) {
  const match = purchasePattern.exec((note || '').trim());
  if (!match) return null;
  const quantity = Number(match[2]);
  if (!Number.isFinite(quantity) || quantity <= 0) return null;
  return { name: match[1].trim(), quantity, unit: match[3]?.trim() || (quantity === 1 ? 'pack' : 'packs'), explicitUnit: !!match[3] };
}

export function expensePurchaseNote(name: string, quantity: string, unit: string): string | null {
  const label = name.trim();
  if (!quantity.trim()) return label;
  const measure = unit.trim();
  if (!label || !measure || !/^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)$/.test(quantity.trim()) || !(Number(quantity) > 0) || !Number.isFinite(Number(quantity)) || /[×\r\n]/.test(measure)) return null;
  const count = quantity.trim().replace(/^\./, '0.');
  const note = `${label} × ${count} ${measure}`;
  return note.length <= 200 ? note : null;
}

export interface PreviousExpenseItem {
  name: string;
  category: ExpenseCategory;
  quantity?: number;
  unit?: string;
  at: number;
}

export function previousExpenseItems(store: Pick<StoreData, 'expenses' | 'staffExpenseRequests' | 'supplies'>): PreviousExpenseItem[] {
  const entries = [
    ...(store.expenses || []).filter(expense => expense.source !== 'restock'),
    ...(store.staffExpenseRequests || []).filter(request => request.status !== 'rejected'),
  ].sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  const items = new Map<string, PreviousExpenseItem>();
  for (const entry of entries) {
    const parsed = readExpensePurchase(entry.note);
    const name = parsed?.name || ('supply' in entry && entry.supply ? entry.note?.split(/ — | \(/)[0] || entry.supply : entry.note?.trim());
    if (!name || entry.category === 'Restock') continue;
    const key = expenseItemKey(name);
    if (!items.has(key)) items.set(key, { name, category: entry.category, quantity: parsed?.quantity, unit: parsed?.unit, at: Date.parse(entry.date) });
  }
  for (const supply of store.supplies || []) {
    const key = expenseItemKey(supply.name);
    if (key && !items.has(key)) items.set(key, { name: supply.name, category: 'Consumables', unit: supply.unit, at: 0 });
  }
  return [...items.values()];
}
