import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreData } from '@/types/store';
import { monthlyFixedCosts, monthWindow, breakEven } from '@/lib/service-breakeven';
import { monthReport } from '@/lib/service-month-report';

// A ₦60,000 payroll is counted a day at a time in profit so far; a real payment settles it.
const shop = (expenses: any[] = []): StoreData => ({
  id: 's', storeId: 'SF-W', storeName: 'Shine', accessCode: 'WAGES', storeType: 'laundry', businessType: 'laundry',
  products: [], sales: [], customers: [], expenses, recurringBills: [], createdAt: new Date(0).toISOString(),
  staffMembers: [{ id: 'a', name: 'Destiny', payType: 'salary_piece', monthlySalary: 50000 }, { id: 'b', name: 'Profit', payType: 'monthly', monthlySalary: 10000 }],
} as unknown as StoreData);
const dec = monthWindow(new Date(2026, 11, 15));
const at = (d: number, h = 12) => new Date(2026, 11, d, h).getTime();
afterEach(() => vi.useRealTimers());

describe('wages counted a day at a time', () => {
  it('counts half the wage half way through the month', () => {
    const mid = dec.start + (dec.end - dec.start) / 2;
    expect(Math.round(monthlyFixedCosts(shop(), dec, mid))).toBe(30000);
  });
  it('a wage paid settles it and is never counted twice', () => {
    const paid = shop([{ id: 'w', category: 'Salaries', amount: 50000, date: new Date(at(14)).toISOString(), payMonth: '2026-12' }]);
    expect(monthlyFixedCosts(paid, dec, at(14))).toBe(50000);
    expect(monthlyFixedCosts(paid, dec, dec.end)).toBe(60000);
  });
  it('the whole month once it has ended, and the target still holds the whole wage', () => {
    expect(monthlyFixedCosts(shop(), dec, dec.end + 99)).toBe(60000);
    expect(monthlyFixedCosts(shop(), dec)).toBe(60000);
    vi.useFakeTimers(); vi.setSystemTime(at(10));
    expect(breakEven(shop(), new Date(at(10))).fixedCosts ?? 60000).toBe(60000);
    expect(Math.round(monthReport(shop(), new Date(at(10))).fixedCosts)).toBe(Math.round(60000 * (at(10) - dec.start) / (dec.end - dec.start)));
  });
});
