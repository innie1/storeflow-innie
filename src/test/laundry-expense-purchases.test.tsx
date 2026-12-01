import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreData } from '@/types/store';
import Expenses from '@/components/Expenses';
import { expensePurchaseNote, previousExpenseItems } from '@/lib/expense-purchases';
import { categoryFromName } from '@/lib/expense-names';
import { consumablePace, serviceCosting } from '@/lib/cost-estimator';
import { laundryLocalStorageKey } from '@/lib/laundry-offline';
import { shopStorage } from '@/lib/shop-storage';
import { submitStaffExpense, approveStaffExpense } from '@/lib/staff-expenses';

const code = 'EXPENSE-TEST';
const at = (daysAgo: number) => new Date(Date.now() - daysAgo * 86400000).toISOString();
const shop = (): StoreData => ({
  accessCode: code, storeName: 'Test laundry', storeType: 'laundry', businessType: 'laundry',
  products: [], sales: [], expenses: [], staffExpenseRequests: [], cashBalance: 5000,
} as unknown as StoreData);

afterEach(() => {
  cleanup();
  shopStorage.removeItem(laundryLocalStorageKey(code));
  shopStorage.removeItem('storeflow_' + code);
  vi.restoreAllMocks();
});

it('remembers the shop’s own editable name, quantity and unit in the main expense form', () => {
  const store = shop();
  store.expenses = [{ id: 'old', category: 'Consumables', amount: 1000, date: at(7), note: 'Nylon packaging × 4 rolls' }];
  const update = vi.fn();
  render(<Expenses store={store} currentUser={{ role: 'owner' }} onUpdate={update} />);
  fireEvent.click(screen.getByRole('button', { name: /New Expense/i }));
  expect(screen.queryByRole('button', { name: 'Diesel' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Nylon packaging · Last bought 4 rolls/ }));
  expect(screen.getByLabelText('Quantity')).toHaveValue(4);
  expect(screen.getByLabelText('Unit')).toHaveValue('rolls');
  fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '2.5' } });
  fireEvent.change(screen.getByLabelText('Unit'), { target: { value: 'packets' } });
  fireEvent.change(screen.getByPlaceholderText('0'), { target: { value: '850' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save Expense' }));
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ expenses: expect.arrayContaining([
    expect.objectContaining({ note: 'Nylon packaging × 2.5 packets', amount: 850, category: 'Consumables' }),
  ]) }));
});

it('preserves a custom worker purchase through approval and does not guess a category for unfamiliar names', () => {
  const store = shop();
  expect(categoryFromName('Clothes packaging')).toBe('Consumables');
  expect(categoryFromName('Bedsheet supplies A')).toBeNull();
  expect(expensePurchaseNote('Bedsheet supplies A', '.5', 'carton')).toBe('Bedsheet supplies A × 0.5 carton');
  const worker = { id: 'w1', name: 'Destiny', role: 'attendant' };
  const result = submitStaffExpense(store, worker, {
    amount: 750, category: 'Consumables', note: 'Bedsheet supplies A × 5 pieces',
    date: new Date().toLocaleDateString('sv-SE'), paidFrom: 'cash',
  });
  if (!result.ok) throw new Error('Could not enter the test expense');
  const approved = approveStaffExpense(result.store, result.request.id, { name: 'Owner', role: 'owner' });
  expect(previousExpenseItems(approved)[0]).toMatchObject({ name: 'Bedsheet supplies A', quantity: 5, unit: 'pieces', category: 'Consumables' });
  expect(consumablePace(approved).map(row => row.key)).toEqual(['bedsheet supplies a']);
});

it('learns packaging usage separately, including iron-only work, and waits if units change', () => {
  const store = shop();
  store.expenses = [
    { id: 'p1', category: 'Consumables', amount: 200, date: at(10), note: 'Nylon packaging × 2 rolls' },
    { id: 'p2', category: 'Consumables', amount: 300, date: at(4), note: 'Nylon packaging × 2 rolls' },
  ];
  shopStorage.setItem(laundryLocalStorageKey(code), JSON.stringify([8, 2].map((days, index) => ({
    accessCode: code, clientRef: `order-${index}`, tagCode: `ABC00${index}`, serviceId: 'iron-only', serviceName: 'Ironing', total: 10000,
    pieceCount: index ? 19 : 20, createdAt: at(days), syncStatus: 'pending',
  }))));
  expect(consumablePace(store)[0]).toMatchObject({ key: 'nylon packaging', usedWashed: 20, perPiece: 10, piecesLeft: 1, lastUnit: 'rolls' });
  expect(serviceCosting(store).costFor({ serviceId: 'iron-only', serviceName: 'Ironing' }).parts).toContainEqual({ label: 'packaging', perPiece: 10, assumed: false });
  store.expenses[1].note = 'Nylon packaging × 2 cartons';
  expect(consumablePace(store)[0].piecesLeft).toBeNull();
});
