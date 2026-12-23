import { describe, expect, it, vi } from 'vitest';
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: () => ({ insert: vi.fn(), select: vi.fn(), upsert: vi.fn() }), rpc: vi.fn() } }));
import type { StoreData } from '@/types/store';
import { computeStockForecasts } from '@/lib/manager-intel/stock';
import { generateAdvice } from '@/lib/manager-intel/advice';
import { isBusinessTabAllowed } from '@/lib/business-runtime';
import { recordGameSession, deleteSession } from '@/lib/games-data';
import { receivedBetween } from '@/lib/money-figures';
import { canOpenTab } from '@/lib/permissions';

const base = (over: Partial<StoreData>): StoreData => ({ id: 's', storeId: 'SF', storeName: 'T', accessCode: 'FIX', products: [], sales: [], expenses: [], createdAt: new Date(0).toISOString(), ...over } as unknown as StoreData);

describe('restock advice counts pieces as part of a carton', () => {
  it('120 single noodles a day is 3 cartons a day, and the order is in cartons', () => {
    const p = { id: 'n', name: 'Noodles', quantity: 2, costPrice: 8000, sellingPrice: 9000, isCartonSingleEnabled: true, singlesPerCarton: 40 } as any;
    const sales = Array.from({ length: 14 }, (_, d) => ({ id: `s${d}`, productId: 'n', productName: 'Noodles (Single)', quantity: 120, unitPrice: 250, total: 30000, profit: 3000, date: new Date(Date.now() - d * 86400000).toISOString() }));
    const f = computeStockForecasts(base({ storeType: 'provision', businessType: 'provision', products: [p], sales } as any))[0];
    expect(f.perDay).toBeCloseTo(3, 5);
    expect(f.restockQty).toBe(51);
    const text = JSON.stringify(generateAdvice(base({ storeType: 'provision', businessType: 'provision', products: [p], sales } as any)));
    expect(text).toContain('51 cartons');
    expect(text).not.toContain('units');
  });
});

describe('service trades can take money at the counter', () => {
  it.each(['barber', 'salon', 'spa', 'tailoring', 'repair', 'printing', 'car_wash', 'photography', 'cleaning', 'cyber_cafe'])('%s has the Sell screen', type => {
    expect(isBusinessTabAllowed(base({ storeType: type, businessType: type } as any), 'sales')).toBe(true);
  });
});

describe('game sessions are money everywhere', () => {
  it('a session writes a sale, and deleting it takes the sale back out', () => {
    let s = base({ storeType: 'games', businessType: 'games', games: [{ id: 'snk', name: 'Snooker', price: 1500, enabled: true }] } as any);
    s = recordGameSession(s, 'snk', { players: 2, paymentMethod: 'cash' });
    expect(receivedBetween(s, 0, Number.MAX_SAFE_INTEGER)).toBe(3000);
    s = deleteSession(s, s.gameSessions![0].id);
    expect(receivedBetween(s, 0, Number.MAX_SAFE_INTEGER)).toBe(0);
  });
  it('cashiers, attendants and supervisors can open the games home and history', () => {
    for (const role of ['cashier', 'attendant', 'supervisor']) {
      expect(canOpenTab('games-dashboard', { role } as any)).toBe(true);
      expect(canOpenTab('games-history', { role } as any)).toBe(true);
      expect(canOpenTab('games-settings', { role } as any)).toBe(false);
    }
  });
});

import { addExpense, deleteExpense, recordCheckout, returnSaleItem, deletePendingPayment, getAvailableBalance } from '@/lib/store-data';
import { recordStockCountAudit } from '@/lib/store-data/stock-counts-transfers';
import { getDashboardStats } from '@/lib/store-data/dashboard-stats';

const shopWith = () => base({ storeType: 'provision', businessType: 'provision', cashBalance: 100000, bankBalance: 500000, walletBalance: 0,
  products: [{ id: 'r', name: 'Rice', quantity: 10, costPrice: 40000, sellingPrice: 45000 }, { id: 'o', name: 'Oil', quantity: 10, costPrice: 8000, sellingPrice: 9000 }] } as any);

describe('cash and bank add up', () => {
  it('a bill bigger than the drawer takes the rest from the bank, and delete gives back exactly that', () => {
    let s = addExpense(shopWith(), { amount: 300000, category: 'Rent', date: new Date().toISOString(), paidFrom: 'cash' } as any);
    expect([s.cashBalance, s.bankBalance]).toEqual([0, 300000]);
    s = deleteExpense(s, s.expenses![0].id);
    expect([s.cashBalance, s.bankBalance]).toEqual([100000, 500000]);
  });
  it('an expense against an empty wallet gives nothing back when deleted', () => {
    let s = addExpense(base({ cashBalance: 0, bankBalance: 0, walletBalance: 0 } as any), { amount: 12000, category: 'Utilities', date: new Date().toISOString(), paidFrom: 'wallet' } as any);
    s = deleteExpense(s, s.expenses![0].id);
    expect(s.walletBalance).toBe(0);
  });
});

describe('returns and paper sales', () => {
  it('taking back one item keeps the rest of the basket', () => {
    const sold = recordCheckout(shopWith(), [{ productId: 'r', quantity: 1 }, { productId: 'o', quantity: 2 }], { paid: 63000, method: 'cash' });
    const oil = sold.sales.find(x => x.productId === 'o')!;
    const back = returnSaleItem(sold.store, oil.id, 1, 'Spoilt', 'cash');
    expect(back.error).toBeUndefined();
    expect(back.store.sales.filter(x => !x.returnOf)).toHaveLength(2);
    expect(back.store.products.find(p => p.id === 'o')!.quantity).toBe(9);
    expect(receivedBetween(back.store, 0, Number.MAX_SAFE_INTEGER)).toBe(54000);
  });
  it('an owner can date a sale up to 30 days back, a worker cannot', () => {
    const at = new Date(Date.now() - 5 * 86400000).toISOString();
    const ok = recordCheckout(shopWith(), [{ productId: 'r', quantity: 1 }], { paid: 45000, method: 'cash', date: at, actorRole: 'owner' });
    expect(ok.sales[0].date).toBe(at);
    expect(recordCheckout(shopWith(), [{ productId: 'r', quantity: 1 }], { paid: 45000, method: 'cash', date: at, actorRole: 'cashier' }).error).toBeTruthy();
    expect(recordCheckout(shopWith(), [{ productId: 'r', quantity: 1 }], { paid: 45000, method: 'cash', date: new Date(Date.now() - 40 * 86400000).toISOString() }).error).toBeTruthy();
  });
});

describe('losses come off profit, not off the cash', () => {
  it('a short stock count and a written-off debt are losses', () => {
    let s = recordStockCountAudit(shopWith(), 'r', 'Rice', 10, 8);
    const credit = recordCheckout(s, [{ productId: 'o', quantity: 1 }], { paid: 0, method: 'cash', customerName: 'Ada' });
    s = deletePendingPayment(credit.store, credit.pending!.id);
    const losses = (s.expenses || []).filter(e => e.category === 'Losses').map(e => e.amount);
    expect(losses).toEqual(expect.arrayContaining([80000, 9000]));
    expect(getDashboardStats(s).netProfit).toBe(1000 - 89000);
    expect(getAvailableBalance(s)).toBe(getAvailableBalance(credit.store));
  });
});

describe('a bill paid with money from outside the app', () => {
  it('is booked as money brought in, so the balances and the records agree, and delete undoes both', () => {
    let s = addExpense(base({ cashBalance: 100000, bankBalance: 0, walletBalance: 0, sales: [{ id: 'x', productId: 'p', productName: 'P', quantity: 1, unitPrice: 100000, total: 100000, profit: 100000, date: new Date().toISOString() }] } as any), { amount: 150000, category: 'Rent', date: new Date().toISOString(), paidFrom: 'cash' } as any);
    expect(s.cashBalance).toBe(0);
    expect(getAvailableBalance(s)).toBe(0);
    s = deleteExpense(s, s.expenses![0].id);
    expect(s.cashBalance).toBe(100000);
    expect(getAvailableBalance(s)).toBe(100000);
  });
});

describe('a negative cash balance is never reset to zero', () => {
  it('a bill after a restock the drawer could not cover makes no money up', () => {
    let s = addExpense(base({ cashBalance: -42000, bankBalance: 0, walletBalance: 0 } as any), { amount: 8000, category: 'Utilities', date: new Date().toISOString(), paidFrom: 'cash' } as any);
    expect(s.cashBalance).toBe(-42000);
    expect(getAvailableBalance(s)).toBe(0 - 8000 + 8000);
  });
});
