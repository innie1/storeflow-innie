import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import SalesHistory from '@/components/SalesHistory';
import { recordLaundryPayment, reverseLaundryPayment } from '@/lib/laundry-money';
import type { StoreData } from '@/types/store';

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

  expect(screen.queryByRole('button', { name: 'Undo payment' })).toBeNull();
  const rows = screen.getAllByText('Payment · Sample Customer');
  fireEvent.click(rows[1]);
  fireEvent.click(screen.getByRole('button', { name: 'Undo payment' }));

  let sheet = within(screen.getByRole('dialog', { name: 'Undo ₦2,000 payment?' }));
  expect(sheet.getByText('₦2,000 will be added back to the amount owed.')).toBeVisible();
  expect(sheet.getByRole('button', { name: 'Confirm undo' })).toBeDisabled();
  fireEvent.click(sheet.getByRole('button', { name: 'Cancel' }));
  expect(update).not.toHaveBeenCalled();
  fireEvent.click(screen.getAllByText('Payment · Sample Customer')[1]);
  fireEvent.click(screen.getByRole('button', { name: 'Undo payment' }));

  sheet = within(screen.getByRole('dialog', { name: 'Undo ₦2,000 payment?' }));
  fireEvent.change(sheet.getByRole('combobox', { name: 'Reason' }), { target: { value: 'Typed twice' } });
  fireEvent.change(sheet.getByRole('textbox', { name: 'Store access code' }), { target: { value: 'WRONG1' } });
  fireEvent.click(sheet.getByRole('button', { name: 'Confirm undo' }));
  expect(sheet.getByText('That code is incorrect.')).toBeVisible();
  expect(update).not.toHaveBeenCalled();

  fireEvent.change(sheet.getByRole('textbox', { name: 'Store access code' }), { target: { value: 'tst123' } });
  fireEvent.click(sheet.getByRole('button', { name: 'Confirm undo' }));

  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  const saved: StoreData = update.mock.calls[0][0];
  expect(saved.sales.map(sale => sale.paymentMethod)).toEqual(['transfer']);
  expect(saved.pendingPayments![0].balance).toBe(2000);
  const crossed = await screen.findByText(/^Reversed by Test owner · .+ · Typed twice · was Cash$/);
  expect(crossed.closest('div.p-3')?.querySelector('.line-through')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Undo payment' })).toBeNull();
});
