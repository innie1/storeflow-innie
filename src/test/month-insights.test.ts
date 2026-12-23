import { beforeEach, describe, expect, it } from 'vitest';
import type { StoreData } from '@/types/store';
import { createLocalLaundryRecord, getLocalLaundryRecords, laundryLocalStorageKey } from '@/lib/laundry-offline';
import { shopStorage } from '@/lib/shop-storage';
import { change, monthInsights, recordGaps, verdict } from '@/lib/month-insights';

const CODE = 'INSIGHT';
// Tuesday 22 December 2026, 3 PM: the report is read in the middle of a month.
const NOW = new Date(2026, 11, 22, 15).getTime();
const at = (month: number, day: number, hour = 10) => new Date(2026, month, day, hour).toISOString();

const shop = (over: Partial<StoreData> = {}): StoreData => ({
  id: 's', storeId: 'SF-I', storeName: 'Shine', accessCode: CODE,
  storeType: 'laundry', businessType: 'laundry',
  products: [], sales: [], customers: [], expenses: [], recurringBills: [],
  createdAt: new Date(0).toISOString(),
  ...over,
} as unknown as StoreData);

function bundle(name: string, phone: string, createdAt: string, pieces: number, total: number, service = 'Full Service') {
  const record = createLocalLaundryRecord({
    accessCode: CODE, customerName: name, customerPhone: phone,
    serviceId: service, serviceName: service, pricing: 'per_piece', billingQuantity: 1, total,
    garments: [{ garmentType: 'Shirt', quantity: pieces, unitPrice: total / pieces, subtotal: total }],
  });
  const records = getLocalLaundryRecords(CODE).map(row => row.clientRef === record.clientRef ? { ...row, createdAt } : row);
  shopStorage.setItem(laundryLocalStorageKey(CODE), JSON.stringify(records));
}

describe('the monthly report', () => {
  beforeEach(() => localStorage.clear());

  it('compares this month so far with the same days of last month', () => {
    bundle('Ada', '08010000001', at(10, 3), 4, 2000);    // Nov 3: inside Nov 1-22
    bundle('Ada', '08010000001', at(10, 28), 4, 2000);   // Nov 28: after the same days
    bundle('Ada', '08010000001', at(11, 1), 6, 3000);
    bundle('Bayo', '08010000002', at(11, 8), 2, 600, 'Ironing');
    const r = monthInsights(shop(), new Date(NOW), NOW);
    expect(r.sameDays).toBe(true);
    expect(r.workTakenIn).toEqual({ now: 3600, before: 2000 });
    expect(r.units.now).toBe(8);
    expect(change(r.workTakenIn)).toBe(80);
    expect(r.customers.total).toBe(2);
    expect(r.customers.returning).toBe(1);
    expect(r.lines.map(line => [line.name, line.price])).toEqual([['Full Service', 500], ['Ironing', 300]]);
    expect(verdict(r)).toMatch(/^Work taken in is up 80% on the same days of November\./);
  });

  it('splits payments by how they came in', () => {
    const r = monthInsights(shop({
      sales: [
        { id: '1', total: 1000, date: at(11, 2), paymentMethod: 'cash' },
        { id: '2', total: 3000, date: at(11, 5), paymentMethod: 'transfer' },
        { id: '3', total: 500, date: at(11, 6) },
        { id: '4', total: 9999, date: at(10, 6), paymentMethod: 'cash' },
      ] as any,
    }), new Date(NOW), NOW);
    expect(r.byMethod).toEqual({ cash: 1000, transfer: 3000, other: 500 });
    expect(r.received.now).toBe(4500);
  });

  it('finds the busiest day and the regular who stopped coming', () => {
    for (const day of [1, 8, 15]) bundle('Bayo', '08010000002', at(11, day, 9), 2, 1000); // Tuesdays
    bundle('Ada', '08010000001', at(11, 3, 9), 2, 1000);
    for (const [month, day] of [[8, 1], [8, 20], [9, 10]]) bundle('Vivian', '08010000003', at(month, day), 3, 1500);
    const r = monthInsights(shop(), new Date(NOW), NOW);
    const top = [...r.days].sort((a, b) => b.visits - a.visits)[0];
    expect(top.day).toBe('Tuesday');
    expect(r.topHours).toMatch(/8/);
    expect(r.customers.quiet.map(person => person.name)).toEqual(['Vivian']);
    expect(r.customers.everOnce).toBe(1);
  });

  it('lists spending by type, with the monthly share of the rent', () => {
    const r = monthInsights(shop({
      profile: { rent: { isRented: true, amount: 300000, frequency: 'yearly' } } as any,
      expenses: [
        { id: 'a', amount: 5000, category: 'Utilities', note: 'Light bill', date: at(11, 8) },
        { id: 'b', amount: 3000, category: 'Consumables', note: 'Fuel × 2 Litres', date: at(11, 21) },
        { id: 'c', amount: 8800, category: 'Consumables', note: 'Nylon × 100', date: at(11, 8) },
      ] as any,
    }), new Date(NOW), NOW);
    expect(r.spending).toEqual([
      { label: 'Rent', amount: 25000, note: 'Monthly share of the rent in your profile' },
      { label: 'Supplies', amount: 8800 },
      { label: 'Light and utilities', amount: 5000 },
      { label: 'Fuel', amount: 3000 },
    ]);
  });

  it('points out wages not recorded, tiny amounts and supplies not bought for a while', () => {
    const store = shop({
      staffMembers: [
        { id: 'w1', name: 'Destiny', role: 'manager', monthlySalary: 50000, payType: 'salary_piece' },
        { id: 'w2', name: 'Profit', role: 'manager', monthlySalary: 10000, payType: 'monthly' },
      ] as any,
      expenses: [
        { id: 'a', amount: 50000, category: 'Salaries', note: 'Salary for Destiny, December', date: at(11, 14) },
        { id: 'b', amount: 3, category: 'Consumables', note: 'Fuel × 2 Litres', date: at(11, 21) },
        { id: 'c', amount: 17000, category: 'Consumables', note: 'Big packs × 7', date: at(10, 3) },
      ] as any,
    });
    const start = new Date(2026, 11, 1).getTime();
    const gaps = recordGaps(store, start, new Date(2027, 0, 1).getTime(), NOW);
    expect(gaps).toHaveLength(3);
    expect(gaps[0]).toBe("Profit's ₦10,000 wage isn't recorded as paid yet.");
    expect(gaps[1]).toMatch(/Fuel × 2 Litres.*₦3\. It may be a typo/);
    expect(gaps[2]).toMatch(/^Big packs was last recorded on/);
  });

  it('reads a past month whole and against the whole month before it', () => {
    bundle('Ada', '08010000001', at(9, 5), 4, 2000);
    bundle('Ada', '08010000001', at(10, 25), 4, 2400);
    const r = monthInsights(shop(), new Date(2026, 10, 15), NOW);
    expect(r.isCurrent).toBe(false);
    expect(r.sameDays).toBe(false);
    expect(r.uncollected).toBeNull();
    expect(r.workTakenIn).toEqual({ now: 2400, before: 2000 });
  });
});
