import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import SalesHistory from '@/components/SalesHistory';
import { recordLaundryPayment, reverseLaundryPayment } from '@/lib/laundry-money';
import type { StoreData } from '@/types/store';

/*
 * Undo one laundry payment, as drawn: an Undo button on the row, a sheet that
 * says what happens and asks why, and afterwards the payment stays in Reports
 * crossed out with who undid it and why - counted nowhere.
 */

const input = {
  clientRef: 'ticket-1', tagCode: 'TEST01', customerName: 'Sample Customer', customerPhone: '',
  serviceId: 'full-service', serviceName: 'Full Service', total: 4000,
};

function paidTwice(): StoreData {
  const shop = {
    accessCode: 'TST123', storeName: 'Undo test shop', storeType: 'laundry', category: 'other',
    products: [], sales: [], expenses: [], customers: [], pendingPayments: [], createdAt: new Date().toISOString(),
  } as unknown as StoreData;
  const first = recordLaundryPayment(shop, { ...input, method: 'cash', amountPaid: 2000, at: '2026-12-09T09:14:00Z' });
  return recordLaundryPayment(first, { ...input, method: 'transfer', amountPaid: 2000, at: '2026-12-09T13:30:00Z' });
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it('keeps the undone payment on the bundle with who undid it and why', () => {
  const store = paidTwice();
  const cash = store.sales.find(sale => sale.paymentMethod === 'cash')!;
  const next = reverseLaundryPayment(store, cash.id, { name: 'Test owner', role: 'owner' }, 'Typed twice', new Date('2026-12-09T15:00:00Z'));
  const owed = next.pendingPayments![0];
  expect(owed).toMatchObject({ paid: 2000, balance: 2000 });
  expect(owed.undonePayments).toEqual([expect.objectContaining({
    saleId: cash.id, amount: 2000, method: 'cash', undoneBy: 'Test owner', reason: 'Typed twice', undoneAt: '2026-12-09T15:00:00.000Z',
  })]);
  expect(next.sales.map(sale => sale.paymentMethod)).toEqual(['transfer']);
  expect(JSON.stringify(next.activityLogs)).toContain('Typed twice');
});

it('undoes one payment from Reports and shows it crossed out', async () => {
  const update = vi.fn();
  function Reports() {
    const [store, setStore] = useState(paidTwice());
    return <SalesHistory store={store} currentUser={{ name: 'Test owner', role: 'owner' } as { role: 'owner' }} onUpdate={next => { update(next); setStore(next); }} />;
  }
  render(<Reports />);

  const undoButtons = screen.getAllByRole('button', { name: 'Undo ₦2,000 payment' });
  expect(undoButtons).toHaveLength(2);
  // Newest first: the second button is the morning's cash payment.
  fireEvent.click(undoButtons[1]);

  const sheet = screen.getByRole('dialog', { name: 'Undo ₦2,000 payment' });
  expect(within(sheet).getByText('Undo ₦2,000 cash?')).toBeTruthy();
  expect(within(sheet).getByText('Only this ₦2,000 comes off')).toBeTruthy();
  expect(within(sheet).getByText('The other ₦2,000 paid stays')).toBeTruthy();
  expect(within(sheet).getByText('Sample Customer owes ₦2,000 again')).toBeTruthy();

  // No reason, no undo.
  const go = within(sheet).getByRole('button', { name: 'Pick a reason first' }) as HTMLButtonElement;
  expect(go.disabled).toBe(true);
  fireEvent.click(within(sheet).getByRole('radio', { name: 'Typed twice' }));
  fireEvent.change(within(sheet).getByRole('textbox', { name: 'Store access code' }), { target: { value: 'WRONG1' } });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Undo ₦2,000' }));
  expect(within(sheet).getByText('That code is not right.')).toBeTruthy();
  expect(update).not.toHaveBeenCalled();

  fireEvent.change(within(sheet).getByRole('textbox', { name: 'Store access code' }), { target: { value: 'tst123' } });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Undo ₦2,000' }));

  await waitFor(() => expect(update).toHaveBeenCalled());
  const saved: StoreData = update.mock.calls[0][0];
  expect(saved.sales).toHaveLength(1);
  expect(saved.pendingPayments![0].balance).toBe(2000);

  await waitFor(() => expect(screen.getByText('Undone by Test owner · Typed twice')).toBeTruthy());
  // Only the transfer can still be undone; the undone row has no button.
  expect(screen.getAllByRole('button', { name: 'Undo ₦2,000 payment' })).toHaveLength(1);
  const crossed = screen.getByText('Undone by Test owner · Typed twice').closest('div.p-3') as HTMLElement;
  expect(crossed.querySelector('.line-through')).toBeTruthy();
});
