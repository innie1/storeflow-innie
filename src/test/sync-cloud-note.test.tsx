import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { StoreData } from '@/types/store';
import { createLocalLaundryRecord } from '@/lib/laundry-offline';
import LaundryWorkspace from '@/components/laundry/LaundryWorkspace';
import { readSource } from './helpers/source';

/*
 * The small cloud on an order card, tapped, says what it means.
 * A tiny green or orange cloud told nobody anything on its own (9 Dec).
 */

const CODE = 'CLOUD1';
const store = {
  id: 's', storeId: 'SF-C', storeName: 'Washlie', accessCode: CODE,
  storeType: 'laundry', category: 'retail', products: [], sales: [], customers: [],
  expenses: [], recurringBills: [], pendingPayments: [], activityLogs: [], createdAt: new Date(0).toISOString(),
} as unknown as StoreData;

afterEach(() => { cleanup(); localStorage.clear(); });

describe('the sync cloud on an order card', () => {
  it('opens a short note when tapped, and closes on a tap anywhere else', async () => {
    createLocalLaundryRecord({
      accessCode: CODE, customerName: 'Mrs Patricia', customerPhone: '09135181062',
      serviceId: 'svc', serviceName: 'Full Service', pricing: 'per_piece', billingQuantity: 2, total: 1_000,
      garments: [{ garmentType: 'Polo Shirt', quantity: 2, unitPrice: 500, subtotal: 1_000 }],
    } as any);
    render(<LaundryWorkspace store={store} orders={[]} onUpdate={() => {}} />);
    const card = (await screen.findByText('Mrs Patricia')).closest('[data-client-ref]') as HTMLElement;

    // Taken in on this phone and not yet sent: the orange cloud.
    const cloud = within(card).getByRole('button', { name: 'Not synced' });
    expect(card.querySelector('[data-sync-note]')).toBeNull();

    fireEvent.click(cloud);
    const note = within(card).getByRole('note');
    // A pop-up over the card: it never pushes the name down.
    expect(note.className).toContain('absolute');
    expect(note.textContent).toContain('On this phone only');
    expect(note.textContent).toContain("Don't clear the app until the cloud turns green.");
    expect(cloud.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(card.querySelector('.fixed.inset-0') as HTMLElement);
    expect(card.querySelector('[data-sync-note]')).toBeNull();
  });

  it('says what the green cloud means too', () => {
    const source = readSource('src/components/laundry/LaundryWorkspace.tsx');
    expect(source).toContain('Saved online');
    expect(source).toContain('This order is backed up and shows on every phone in your shop.');
  });
});
