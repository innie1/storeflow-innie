import { beforeEach, describe, expect, it } from 'vitest';
import type { StoreData } from '@/types/store';
import { laundryBalance, lastLaundryPayment, recordLaundryPayment, undoLaundryPayment } from '@/lib/laundry-money';
import { readSource } from './helpers/source';

/**
 * Part payment after the clothes were dropped off.
 *
 * Asked by the owner: tap an order, type what the customer paid, and the rest
 * stays owed. Orders could only take the whole balance; Money owed had
 * "+ Partial" but that is not where the counter is.
 */

const shop = (): StoreData => ({
  storeName: 'Washlie', accessCode: 'PART01', storeType: 'laundry', createdAt: '2026-10-01T00:00:00Z',
  products: [], sales: [], restocks: [], expenses: [], investments: [], pendingPayments: [], customers: [],
} as unknown as StoreData);

const bundle = {
  clientRef: 'ref-1', tagCode: '5PC56V', customerName: 'Joyce', customerPhone: '08030000012',
  serviceId: 'full', serviceName: 'Wash and iron', total: 7_500,
};

beforeEach(() => localStorage.clear());

describe('the money', () => {
  it('a part payment leaves the rest owed, in Money owed too', () => {
    let store = recordLaundryPayment(shop(), { ...bundle, amountPaid: 2_500, method: 'cash' });
    expect(laundryBalance(store, 'ref-1')).toBe(5_000);
    store = recordLaundryPayment(store, { ...bundle, amountPaid: 2_000, method: 'transfer', laterPayment: true });
    expect(laundryBalance(store, 'ref-1')).toBe(3_000);
    expect(lastLaundryPayment(store, 'ref-1')).toMatchObject({ amount: 2_000, method: 'transfer' });
    expect(store.pendingPayments.find(p => p.id === 'laundry-ref-1')).toMatchObject({ balance: 3_000, paid: 4_500 });
  });

  it('a part payment tapped by mistake comes off with Undo', () => {
    let store = recordLaundryPayment(shop(), { ...bundle, amountPaid: 2_500, method: 'cash' });
    store = recordLaundryPayment(store, { ...bundle, amountPaid: 2_000, method: 'cash', laterPayment: true });
    store = undoLaundryPayment(store, 'ref-1');
    expect(laundryBalance(store, 'ref-1')).toBe(5_000);
  });
});

describe('the Orders screen', () => {
  const source = readSource('src/components/laundry/LaundryWorkspace.tsx');

  it('has a Part payment button on every order that still owes', () => {
    // One Take button on every order that owes; Part payment sits on its How did they pay sheet.
    expect(source).toMatch(/record\.balance > 0 && \(\s*<button onClick=\{\(\) => setPayAsk\(record\)\}/);
    expect(source).toContain("setPartAmount(''); setPartCash(''); setPartMethod('cash'); setPartAsk(record); }}");
  });

  it('the box takes the typed amount, never more than is owed, and says what is left', () => {
    expect(source).toContain('aria-label="Amount paid now"');
    expect(source).toContain('await collectPayment(record, partMethod, cash, typed)');
    expect(source).toContain('if (tooMuch)');
    expect(source).toContain('Left to pay after this:');
    // The payment itself is the typed amount, capped at the balance.
    expect(source).toContain('paying > record.balance');
    expect(source).toContain('amountPaid: paying, method');
  });

  it('after a part payment, the order says how much is in', () => {
    // The card's money boxes: Total, Paid, To pay.
    expect(source).toContain('₦{(record.total - record.balance).toLocaleString()}');
    expect(source).toContain('<div className="px-3 py-2 min-w-0" data-paid-so-far>');
  });
});
