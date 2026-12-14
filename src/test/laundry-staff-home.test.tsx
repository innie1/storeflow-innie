import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { StoreData } from '@/types/store';
import Dashboard from '@/components/Dashboard';

vi.mock('@/components/Toast', () => ({ showToast: vi.fn() }));

/**
 * Asked by the owner: a laundry's manager opened on "Active inventory" and
 * "₦NaN". Every worker now gets the day's work, each seeing only what their
 * role can open; the owner's dashboard stays as it was.
 */
const now = new Date();
const order = (id: string, name: string, stage: string, items: string, minutesAgo: number) => ({
  id, client_ref: id, customer_name: name, workflow_stage: stage, status: 'Pending', total: 3000,
  created_at: new Date(now.getTime() - minutesAgo * 60_000).toISOString(),
  order_items: [{ item_name: items, quantity: 3, metadata: {} }], service_metadata: { source: 'walk_in_laundry', client_ref: id },
});
export const sampleOrders = [
  order('a', 'Mrs Okoro', 'washing', 'Shirt', 30),
  order('b', 'Tunde', 'ready', 'Trouser', 90),
  order('c', 'Ada', 'received', 'Bedsheet', 10),
];
export const sampleShop = {
  id: 's', storeId: 'SF-L', storeName: 'Washlie', accessCode: 'HOME01', storeType: 'laundry', businessType: 'laundry',
  products: [{ id: 'p', name: 'Full Service', price: 1000, quantity: 999999, isService: true }],
  sales: [{ id: 'x', productName: 'Full Service', quantity: 1, total: 4500, profit: 4500, date: now.toISOString() }],
  customers: [], expenses: [], pendingPayments: [], staffMembers: [], cashBalance: 0, createdAt: new Date(2026, 0, 1).toISOString(),
} as unknown as StoreData;

const home = (currentUser: any) => render(<Dashboard store={sampleShop} orders={sampleOrders} onNavigate={vi.fn()} currentUser={currentUser} />);

describe('laundry staff home', () => {
  it('a manager sees money, the work, both buttons and the latest jobs, and no ₦NaN', () => {
    home({ role: 'manager', name: 'Destiny', permissions: { money: true } });
    expect(screen.getByText('Money taken today')).toBeTruthy();
    expect(screen.getByText('₦4,500')).toBeTruthy();
    expect(screen.getByText('To wash')).toBeTruthy();
    expect(screen.getByText('Ready for pickup')).toBeTruthy();
    expect(screen.getByRole('button', { name: /New job/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Find customer/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Record expense/ })).toBeTruthy();
    expect(screen.getByText('Ada')).toBeTruthy();
    expect(screen.getByRole('button', { name: /To wash\s*2/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Ready for pickup\s*1/ })).toBeTruthy();
    expect(screen.queryByText(/Manager Operations Hub|NaN/)).toBeNull();
  });

  it('an attendant sees the work but not the money', () => {
    home({ role: 'attendant', name: 'Bisi', permissions: {} });
    expect(screen.queryByText('Money taken today')).toBeNull();
    expect(screen.queryByRole('button', { name: /Record expense/ })).toBeNull();
    expect(screen.getByText('To wash')).toBeTruthy();
    expect(screen.getByRole('button', { name: /New job/ })).toBeTruthy();
  });

  it('a cashier sees only what a cashier can open', () => {
    home({ role: 'cashier', name: 'Kemi', permissions: { money: true } });
    expect(screen.queryByText('To wash')).toBeNull();
    expect(screen.queryByRole('button', { name: /New job|Find customer/ })).toBeNull();
  });

  it("the owner's dashboard is unchanged", () => {
    home({ role: 'owner', name: 'Owner' });
    expect(screen.queryByText('Money taken today')).toBeNull();
    expect(screen.getByRole('button', { name: /New bundle/ })).toBeTruthy();
  });
});
