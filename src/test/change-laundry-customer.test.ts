import { beforeEach, describe, expect, it } from 'vitest';
import type { StoreData } from '@/types/store';
import { changeLaundryCustomer, getLocalLaundryRecord, laundryLocalStorageKey } from '@/lib/laundry-offline';
import { recordLaundryPayment } from '@/lib/laundry-money';
import { findCustomers, moveLaundryDebt } from '@/lib/laundry-customer-change';
import { readSource } from './helpers/source';

const CODE = 'MOVE01';

const shop = (): StoreData => ({
  storeName: 'Washlie', accessCode: CODE, storeType: 'laundry', createdAt: '2026-10-01T00:00:00Z',
  products: [], sales: [], restocks: [], expenses: [], investments: [], pendingPayments: [],
  customers: [
    { id: 'c1', name: 'Joyce Ade', phone: '08125550101', totalPurchases: 0, outstandingDebt: 0, purchaseHistory: [], loyaltyPoints: 0, visitsCount: 0 },
    { id: 'c2', name: 'Joy Okafor', phone: '07062220303', totalPurchases: 0, outstandingDebt: 0, purchaseHistory: [], loyaltyPoints: 0, visitsCount: 0 },
    { id: 'c3', name: 'Musa Bello', phone: '08030000099', totalPurchases: 0, outstandingDebt: 0, purchaseHistory: [], loyaltyPoints: 0, visitsCount: 0 },
  ],
} as unknown as StoreData);

const bundle = { clientRef: 'ref-1', tagCode: '8MWWMG', customerName: 'Joy', customerPhone: '08030000012', serviceId: 'full', serviceName: 'Full Service', total: 5000 };

beforeEach(() => localStorage.clear());

describe('finding the right customer', () => {
  it('by the start of a name, any part of a name, or the number', () => {
    expect(findCustomers(shop(), 'joy').map(c => c.name)).toEqual(['Joy Okafor', 'Joyce Ade']);
    expect(findCustomers(shop(), 'bello').map(c => c.name)).toEqual(['Musa Bello']);
    expect(findCustomers(shop(), '0812').map(c => c.name)).toEqual(['Joyce Ade']);
    expect(findCustomers(shop(), '  ')).toEqual([]);
  });
});

describe('what was paid and what is owed move with the bundle', () => {
  it("puts the debt and its payments under the right person, and leaves other bundles alone", () => {
    let store = recordLaundryPayment(shop(), { ...bundle, amountPaid: 2500, method: 'cash' });
    store = recordLaundryPayment(store, { ...bundle, clientRef: 'other', tagCode: 'K2PL9X', amountPaid: 1000, method: 'cash' });
    const moved = moveLaundryDebt(store, 'ref-1', { customerName: 'Joyce Ade', customerPhone: '08125550101', customerId: 'c1' });

    const owed = moved.pendingPayments.find(p => p.id === 'laundry-ref-1')!;
    expect(owed).toMatchObject({ customerName: 'Joyce Ade', customerPhone: '08125550101', customerId: 'c1', paid: 2500, balance: 2500 });
    expect(moved.sales.filter(s => s.pendingPaymentId === 'laundry-ref-1').every(s => s.customerId === 'c1')).toBe(true);
    expect(moved.pendingPayments.find(p => p.id === 'laundry-other')!.customerName).toBe('Joy');
  });

  it('a new customer typed in has no id from the old one', () => {
    let store = recordLaundryPayment(shop(), { ...bundle, amountPaid: 2500, method: 'cash' });
    store = { ...store, pendingPayments: store.pendingPayments.map(p => ({ ...p, customerId: 'old' })) };
    const owed = moveLaundryDebt(store, 'ref-1', { customerName: 'Ngozi', customerPhone: '' }).pendingPayments[0];
    expect(owed.customerName).toBe('Ngozi');
    expect(owed.customerId).toBeUndefined();
    expect(owed.customerPhone).toBeUndefined();
  });

  it('changes nothing for a bundle with no money recorded', () => {
    const store = shop();
    expect(moveLaundryDebt(store, 'ref-1', { customerName: 'Joyce', customerPhone: '' })).toBe(store);
  });
});

describe('the bundle itself', () => {
  it('still on this phone and not yet sent: changed here, and sent as it now is', async () => {
    localStorage.setItem(laundryLocalStorageKey(CODE), JSON.stringify([{
      clientRef: 'ref-1', accessCode: CODE, tagCode: '8MWWMG', customerName: 'Joy', customerPhone: '08030000012',
      serviceId: 'full', serviceName: 'Full Service', garments: [{ garmentType: 'Shirt', quantity: 8 }], pieceCount: 8,
      total: 5000, createdAt: '2026-11-26T10:00:00Z', workflowStage: 'received', syncStatus: 'pending',
    }]));
    // Offline, so the send that follows cannot reach anything.
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    try {
      const result = await changeLaundryCustomer(CODE, 'ref-1', { customerName: 'Joyce Ade', customerPhone: '08125550101', customerId: 'c1' });
      expect(result).toEqual({});
      expect(getLocalLaundryRecord(CODE, 'ref-1')).toMatchObject({ customerName: 'Joyce Ade', customerPhone: '08125550101', customerId: 'c1', syncStatus: 'pending' });
    } finally {
      Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    }
  });

  it('needs a name, and the internet once the cloud has the bundle', async () => {
    expect(await changeLaundryCustomer(CODE, 'ref-1', { customerName: '  ', customerPhone: '' })).toEqual({ error: "Type the right customer's name." });
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    try {
      expect((await changeLaundryCustomer(CODE, 'ref-9', { customerName: 'Joyce', customerPhone: '' })).error).toMatch(/Connect to the internet/);
    } finally {
      Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    }
  });
});

describe('the screen and the cloud', () => {
  it('Orders: a Change customer button on every phone, staff included', () => {
    const source = readSource('src/components/laundry/LaundryWorkspace.tsx');
    expect(source).toContain('<ChangeCustomerSheet');
    // It sits in the card's Change menu, beside Change service.
    expect(source).toMatch(/<button type="button" onClick=\{\(\) => \{ close\(\); setCustomerChange\(record\); \}\}/);
    expect(source).not.toMatch(/\{!store\.staffDevice && \(\s*<button type="button" onClick=\{\(\) => \{ close\(\); setCustomerChange/);
  });

  it('the cloud changes the name, the number and keeps the last ten changes', () => {
    const sql = readSource('supabase/migrations/20261129181347_change_laundry_customer.sql');
    expect(sql).toContain('create or replace function public.change_laundry_customer(');
    expect(sql).toContain("'customer_changes'");
    expect(sql).toContain('limit 10');
    expect(sql).toContain("raise exception 'Customer name is required'");
  });
});
