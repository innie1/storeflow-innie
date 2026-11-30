import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import SalesHistory from '@/components/SalesHistory';
import { periodReport, periodStart } from '@/lib/period-report';
import { revenueInRange } from '@/lib/revenue-window';
import type { Sale, StoreData } from '@/types/store';

const now = new Date(2026, 10, 30, 14);
const sunday = new Date(2026, 10, 29, 12).toISOString();
const monday = new Date(2026, 10, 30, 12).toISOString();

function testShop(overrides: Partial<StoreData> = {}): StoreData {
  return {
    storeName: 'Reporting test shop',
    accessCode: 'REPORT',
    products: [],
    sales: [],
    restocks: [],
    expenses: [],
    pendingPayments: [],
    ...overrides,
  } as StoreData;
}

function sale(id: string, total: number, date: string, recordedByName: string): Sale {
  return { id, total, date, recordedByName, productId: id, productName: id, unitPrice: total, quantity: 1, profit: total };
}

function showHistory(store: StoreData) {
  render(<SalesHistory store={store} currentUser={{ role: 'owner' }} onUpdate={vi.fn()} />);
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('matches the Revenue week and updates both money summaries when a worker is selected', () => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  const store = testShop({ sales: [
    sale('Sunday payment', 500, sunday, 'Destiny'),
    sale('Destiny payment', 1000, monday, 'Destiny'),
    sale('Owner payment', 2000, monday, 'Owner'),
  ] });
  showHistory(store);

  const week = screen.getByRole('row', { name: /This week/ });
  const expected = revenueInRange(store, 'week', now.getTime());
  expect(expected).toBe(3000);
  expect(within(week).getAllByRole('cell')[1]).toHaveTextContent('₦3,000');

  fireEvent.change(screen.getByRole('combobox', { name: /show work recorded by/i }), { target: { value: 'Destiny' } });
  expect(within(week).getAllByRole('cell')[1]).toHaveTextContent('₦1,000');
  expect(screen.getByText('Came in', { selector: 'p' }).parentElement).toHaveTextContent('₦1,500');
  expect(screen.queryByText('Owner payment')).toBeNull();
});

it('counts a linked stock purchase once and still counts an expense whose restock row is absent', () => {
  const store = testShop({
    restocks: [{ id: 'restock', batchId: 'batch', productId: 'soap', productName: 'Soap', date: monday, costPrice: 500, quantity: 10, total: 5000 }],
    expenses: [
      { id: 'mirror', restockBatchId: 'batch', source: 'restock', category: 'Restock', date: monday, amount: 5000 },
      { id: 'only-expense', restockBatchId: 'older-batch', source: 'restock', category: 'Restock', date: monday, amount: 300 },
    ],
  });
  showHistory(store);

  expect(screen.getByText('Spent', { selector: 'p' }).parentElement).toHaveTextContent('₦5,300');
  expect(screen.getByText('Money left after recorded spending').parentElement).toHaveTextContent('−₦5,300');
});

it('does not assume an invoice-less bundle is paid or unpaid in the period comparison', () => {
  const store = testShop({ pendingPayments: [
    { id: 'laundry-verified', balance: 500 },
  ] as StoreData['pendingPayments'] });
  const start = periodStart('week', now.getTime());
  const report = periodReport(store, [
    { clientRef: 'verified', createdAt: monday, total: 1000 },
    { clientRef: 'unknown', createdAt: monday, total: 3000 },
  ], 'week', start, now.getTime());

  expect(report).toMatchObject({
    workTakenIn: 4000,
    paid: 500,
    owed: 500,
    paidShare: 50,
    unknownPaymentBundles: 1,
  });
});
