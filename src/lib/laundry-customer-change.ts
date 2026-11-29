/**
 * A bundle taken in under the wrong name, moved to the right person.
 *
 * The bundle itself is changed by changeLaundryCustomer. What was paid and
 * what is still owed live in the shop's own books, under the bundle's Money
 * Owed line and its payments; they move with it here, so the debt is on the
 * right person's name and the reminders reach the right phone.
 */

import type { Customer, StoreData } from '@/types/store';

export interface CustomerPick {
  customerName: string;
  customerPhone: string;
  customerId?: string;
}

const digits = (value: unknown) => String(value || '').replace(/\D/g, '');

/** The customers whose name or number match what was typed, best first. */
export function findCustomers(store: Pick<StoreData, 'customers'>, typed: string, limit = 6): Customer[] {
  const text = typed.trim().toLowerCase();
  const number = digits(typed);
  if (!text) return [];
  return (store.customers || [])
    .map(customer => {
      const name = String(customer.name || '').toLowerCase();
      const phone = digits(customer.phone);
      const score = name.startsWith(text) ? 3
        : name.split(/\s+/).some(part => part.startsWith(text)) ? 2
          : name.includes(text) ? 1
            : number.length >= 3 && phone.includes(number) ? 2
              : 0;
      return { customer, score };
    })
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score || String(a.customer.name).localeCompare(String(b.customer.name)))
    .slice(0, limit)
    .map(entry => entry.customer);
}

/** The bundle's Money Owed line and its payments, now under the right customer. */
export function moveLaundryDebt(store: StoreData, clientRef: string, to: CustomerPick): StoreData {
  const owedId = `laundry-${clientRef}`;
  let changed = false;
  const pendingPayments = (store.pendingPayments || []).map(owed => {
    if (owed.id !== owedId) return owed;
    changed = true;
    const next = { ...owed, customerName: to.customerName, customerPhone: to.customerPhone || undefined };
    if (to.customerId) next.customerId = to.customerId;
    else delete next.customerId;
    return next;
  });
  const sales = (store.sales || []).map(sale => {
    if (sale.pendingPaymentId !== owedId) return sale;
    changed = true;
    const next = { ...sale };
    if (to.customerId) next.customerId = to.customerId;
    else delete next.customerId;
    return next;
  });
  return changed ? { ...store, pendingPayments, sales } : store;
}
