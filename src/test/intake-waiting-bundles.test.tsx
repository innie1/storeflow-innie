import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreData } from '@/types/store';

vi.mock('@/components/Toast', () => ({ showToast: vi.fn() }));
vi.mock('qrcode', () => ({ default: { toDataURL: () => Promise.resolve('') } }));

import LaundryWalkInIntake from '@/components/laundry/LaundryWalkInIntake';

/**
 * Mr Newton brought six new pieces while four ready bundles of his, owing
 * money, sat on the shelf, and nobody handed them over. Choosing a customer at
 * intake now shows their clothes still in the shop, each one tap from its card.
 */
const now = Date.now();
const order = (id: string, tag: string, stage: string, total: number, pieces: number) => ({
  id, client_ref: id, customer_name: 'Mr Newton', customer_phone: '08031112222', workflow_stage: stage,
  status: stage === 'collected' ? 'Completed' : 'Pending', total, amount_paid: 0,
  created_at: new Date(now - 3 * 86400000).toISOString(),
  order_items: [{ item_name: 'Shirt', quantity: pieces, metadata: {} }],
  service_metadata: { source: 'walk_in_laundry', client_ref: id, tag_code: tag, piece_count: pieces },
});
const orders = [
  order('a', 'NW1', 'ready', 1500, 3),
  order('b', 'NW2', 'washing', 3000, 5),
  order('c', 'NW0', 'collected', 2000, 2),
];
const shop = {
  id: 's', storeId: 'SF-W', storeName: 'Washlie', accessCode: 'WAIT01', storeType: 'laundry', businessType: 'laundry',
  products: [{ id: 'p', name: 'Full Service', price: 500, quantity: 999999, isService: true }],
  customers: [{ id: 'cn', name: 'Mr Newton', phone: '08031112222' }, { id: 'ca', name: 'Ada', phone: '08039998888' }],
  sales: [], expenses: [], staffMembers: [], cashBalance: 0, profile: {},
  pendingPayments: [
    { id: 'laundry-a', balance: 1500, total: 1500, events: [] },
    { id: 'laundry-b', balance: 3000, total: 3000, events: [] },
  ],
} as unknown as StoreData;

afterEach(cleanup);

const typeName = (name: string) => {
  const start = screen.queryByRole('button', { name: /New bundle/ });
  if (start) fireEvent.click(start);
  fireEvent.change(screen.getByPlaceholderText('Customer name *'), { target: { value: name } });
};

describe('intake shows clothes still waiting', () => {
  it('lists each uncollected bundle as its own tag with the total owed', () => {
    const open = vi.fn();
    render(<LaundryWalkInIntake store={shop} onUpdate={vi.fn()} orders={orders} onOpenBundle={open} />);
    expect(screen.queryByTestId('waiting-bundles')).toBeNull();
    typeName('Mr Newton');
    const box = screen.getByTestId('waiting-bundles');
    expect(box.textContent).toContain('2 waiting');
    expect(box.textContent).toContain('₦4,500');
    expect(box.textContent).toContain('NW1');
    expect(box.textContent).toContain('NW2');
    expect(box.textContent).not.toContain('NW0');
    fireEvent.click(screen.getByRole('button', { name: /NW1/ }));
    expect(open).toHaveBeenCalledWith('NW1');
  });

  it('shows nothing for a customer with nothing waiting', () => {
    render(<LaundryWalkInIntake store={shop} onUpdate={vi.fn()} orders={orders} onOpenBundle={vi.fn()} />);
    typeName('Ada');
    expect(screen.queryByTestId('waiting-bundles')).toBeNull();
  });
});
