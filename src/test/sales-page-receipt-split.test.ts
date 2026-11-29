import { describe, expect, it } from 'vitest';
import type { StoreData } from '@/types/store';
import { checkSplit, laundryPaymentsTakenHere, recordLaundryPayment, recordSplitLaundryPayment } from '@/lib/laundry-money';
import { findBundleBits, laundryRefOf, laundrySaleDetail, saleCode, splitLaundryName } from '@/lib/laundry-sale';
import { readSource } from './helpers/source';

const shop = (): StoreData => ({
  storeName: 'Washlie', accessCode: 'TEST01', createdAt: '2026-10-01T00:00:00Z',
  products: [], sales: [], restocks: [], expenses: [], investments: [], pendingPayments: [],
} as unknown as StoreData);

const bundle = {
  clientRef: 'ref-abc-123', tagCode: '8MWWMG', customerName: 'Joy', customerPhone: '08030000012',
  serviceId: 'full', serviceName: 'Full Service', total: 5000,
};

describe('a laundry payment, read as its bundle', () => {
  it('is known by the bundle code, never "LAUNDRY-"', () => {
    const store = recordLaundryPayment(shop(), { ...bundle, amountPaid: 2500, method: 'cash', at: '2026-11-26T16:48:30.000Z' });
    const sale = store.sales[0];
    expect(sale.id.slice(0, 8).toUpperCase()).toBe('LAUNDRY-');
    expect(saleCode(sale)).toBe('8MWWMG');
    expect(laundryRefOf(sale)).toBe('ref-abc-123');
    expect(splitLaundryName(sale.productName)).toEqual({ serviceName: 'Full Service', code: '8MWWMG' });
    expect(saleCode({ id: 'abcdef123456', productName: 'Bread' })).toBe('ABCDEF12');
  });

  it('says the bundle total, what was paid and what is still to pay', () => {
    let store = recordLaundryPayment(shop(), { ...bundle, amountPaid: 2500, method: 'cash', takenBy: 'Destiny', at: '2026-11-26T16:48:30.000Z' });
    const first = store.sales[0];
    expect(laundrySaleDetail(store, first)).toMatchObject({
      code: '8MWWMG', customerName: 'Joy', customerPhone: '08030000012', amount: 2500, method: 'cash', takenBy: 'Destiny',
      total: 5000, paidBefore: 0, paidAfter: 2500, owedAfter: 2500, owedNow: 2500,
    });
    // Paid off later: the first payment's receipt still says what was left then.
    store = recordLaundryPayment(store, { ...bundle, amountPaid: 2500, method: 'transfer', at: '2026-11-27T10:00:00.000Z' });
    expect(laundrySaleDetail(store, first)).toMatchObject({ owedAfter: 2500, owedNow: 0 });
    expect(laundrySaleDetail(store, store.sales[1])).toMatchObject({ paidBefore: 2500, paidAfter: 5000, owedAfter: 0, method: 'transfer' });
  });

  it('is null for a shop sale', () => {
    expect(laundrySaleDetail(shop(), { id: 's1', productId: 'p', productName: 'Bread', quantity: 1, unitPrice: 500, total: 500, profit: 100, date: '2026-11-26T10:00:00Z' })).toBeNull();
  });

  it("finds the bundle's pieces and ready time by reference or code", () => {
    const records = [{ clientRef: 'other', tagCode: '8MWWMG', pieceCount: 8, promisedFor: '2026-11-27T15:00:00.000Z' }];
    expect(findBundleBits(records, 'ref-abc-123', '8mwwmg')).toMatchObject({ pieceCount: 8, promisedFor: '2026-11-27T15:00:00.000Z' });
    expect(findBundleBits(records, 'nothing', 'NOPE')).toBeNull();
  });
});

describe('cash and transfer in one payment', () => {
  it('puts each part under its own method, so cash and bank each get theirs', () => {
    const store = recordSplitLaundryPayment(shop(), { ...bundle, cash: 2000, transfer: 3000, at: '2026-11-26T16:48:30.000Z' });
    expect(store.sales.map(s => [s.paymentMethod, s.total, s.paymentAllocation])).toEqual([
      ['transfer', 3000, { cash: 0, bank: 3000 }],
      ['cash', 2000, { cash: 2000, bank: 0 }],
    ]);
    expect(store.pendingPayments[0]).toMatchObject({ paid: 5000, balance: 0, status: 'paid' });
    // Two payments a moment apart: the worker's phone sends both, the first as the taking-in.
    const sent = laundryPaymentsTakenHere(store);
    expect(sent.map(p => [p.kind, p.amount, p.method])).toEqual([['intake', 3000, 'transfer'], ['payment', 2000, 'cash']]);
    expect(new Set(sent.map(p => p.id)).size).toBe(2);
  });

  it('gives change from the cash, never from the transfer', () => {
    const store = recordSplitLaundryPayment(shop(), { ...bundle, cash: 2500, transfer: 3000 });
    expect(store.sales.map(s => [s.paymentMethod, s.total])).toEqual([['transfer', 3000], ['cash', 2000]]);
    expect(store.pendingPayments[0].events[1].note).toMatch(/₦2,500 tendered, ₦500 change/);
  });

  it('works on a bundle already part paid', () => {
    let store = recordLaundryPayment(shop(), { ...bundle, amountPaid: 1000, method: 'cash' });
    store = recordSplitLaundryPayment(store, { ...bundle, laterPayment: true, cash: 1500, transfer: 2500 });
    expect(store.pendingPayments[0]).toMatchObject({ paid: 5000, balance: 0 });
  });

  it('checks the parts add up before anything is saved', () => {
    expect(checkSplit(5000, 5000, 2000)).toEqual({ transfer: 3000, error: null });
    expect(checkSplit(5000, 6000, 500).error).toMatch(/Transfer can't be more than ₦5,000/);
    expect(checkSplit(5000, 5000, 6000).error).toMatch(/more than was paid/);
    expect(checkSplit(5000, 5500, 2500)).toEqual({ transfer: 3000, error: null });
  });
});

describe('the screens use them', () => {
  it('Sales page: came in, spent and left, real codes, a pop-up, Clear at the bottom', () => {
    const source = readSource('src/components/SalesHistory.tsx');
    expect(source).toContain('Came in');
    expect(source).toContain('data-money-table');
    expect(source).toContain('HistoryEntrySheet');
    expect(source).toContain('Clear all sales');
    expect(source).not.toContain('#{entry.id.substring(0, 8)');
  });

  it('receipt: the bundle, what is still to pay, and the laundry logo', () => {
    const source = readSource('src/components/SaleReceipt.tsx');
    expect(source).toContain('data-laundry-receipt');
    expect(source).toContain('Still to pay');
    expect(source).toContain('businessType={store.storeType}');
    expect(source).toContain("useState(laundry?.customerPhone || '')");
  });

  it('both payment screens offer Cash + transfer', () => {
    expect(readSource('src/components/laundry/LaundryWalkInIntakeV3.tsx')).toContain('recordSplitLaundryPayment');
    expect(readSource('src/components/laundry/LaundryWorkspace.tsx')).toContain('recordSplitLaundryPayment');
  });
});
