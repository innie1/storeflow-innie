import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import LaundryWorkspace from '@/components/laundry/LaundryWorkspace';
import LaundryWalkInIntake from '@/components/laundry/LaundryWalkInIntake';
import StoreAccess from '@/components/StoreAccess';
import { stopsFromStore } from '@/components/laundry/LaundryRuns';
import { createLocalLaundryRecord, setLocalLaundryRunStatus } from '@/lib/laundry-offline';
import { laundryBalance, recordLaundryPayment, reverseLaundryPayment } from '@/lib/laundry-money';
import { monthlySpending } from '@/lib/where-money-goes';
import { monthReport } from '@/lib/service-month-report';
import { setShopCloudOrders, shopLaundryRecords } from '@/lib/shop-laundry';
import { requestLaundryWorkspace } from '@/lib/laundry-workspace';
import { addPaymentToPending, clearSales, deleteSale } from '@/lib/store-data';
import { workerReport, reportWindow } from '@/lib/worker-report';
import type { StoreData } from '@/types/store';

const shop = (over: Partial<StoreData> = {}) => ({
  accessCode: 'AUDIT-TEST', storeName: 'Audit test shop', storeType: 'laundry', category: 'other',
  products: [], sales: [], expenses: [], customers: [], pendingPayments: [], createdAt: new Date().toISOString(),
  ...over,
} as StoreData);

const input = {
  clientRef: 'ticket-1', tagCode: 'TEST01', customerName: 'Sample Customer', customerPhone: '',
  serviceId: 'full-service', serviceName: 'Full Service', total: 4000,
};
function bundle(store = shop()) {
  return createLocalLaundryRecord({
    ...input, accessCode: store.accessCode, pricing: 'per_piece', billingQuantity: 2,
    garments: [{ garmentType: 'Shirt', quantity: 2 }],
  });
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  setShopCloudOrders('AUDIT-TEST', []);
});

it('1. reverses only the selected installment and protects laundry receipts from generic deletion', () => {
  const first = recordLaundryPayment(shop(), { ...input, method: 'cash', amountPaid: 1000, at: '2026-12-08T10:00:00Z' });
  const paid = recordLaundryPayment(first, { ...input, method: 'transfer', amountPaid: 3000, at: '2026-12-09T10:00:00Z' });
  expect(deleteSale(paid, paid.sales[0].id)).toBe(paid);
  expect(clearSales(paid).sales).toEqual(paid.sales);
  const corrected = reverseLaundryPayment(paid, paid.sales[0].id, { name: 'Test owner' });
  expect(corrected.sales).toEqual([paid.sales[1]]);
  expect(corrected.pendingPayments?.[0]).toMatchObject({ paid: 3000, balance: 1000, status: 'pending' });
  expect(corrected.pendingPayments?.[0]?.events).toHaveLength(1);
  expect(JSON.stringify(corrected.activityLogs)).toContain('Test owner');
  expect(reverseLaundryPayment(corrected, paid.sales[0].id)).toBe(corrected);
});

it('2. shows today’s noon-dated expenses in the morning and excludes tomorrow’s', () => {
  const expenses = [9, 10].map(day => ({ id: String(day), amount: 3000, category: 'Consumables' as const, date: new Date(2026, 11, day, 12).toISOString() }));
  const spending = monthlySpending(shop({ expenses }), new Date(2026, 11, 9, 9).getTime());
  expect(JSON.stringify(spending)).toContain('"amount":3000');
  expect(JSON.stringify(spending)).not.toContain('"id":"10"');
});

it('3. takes a part payment by cash and transfer on a saved test-shop bundle', async () => {
  const order = bundle();
  const initial = recordLaundryPayment(shop(), { ...input, clientRef: order.clientRef, tagCode: order.tagCode, amountPaid: 0 });
  const update = vi.fn();
  function Counter() {
    const [store, setStore] = useState(initial);
    return <LaundryWorkspace store={store} orders={[]} currentUser={{ id: 'worker-1', name: 'Test worker', role: 'manager' }} onUpdate={next => { update(next); setStore(next); }} />;
  }
  requestLaundryWorkspace('records');
  render(<Counter />);
  fireEvent.click(await screen.findByRole('button', { name: /^Take ₦/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Part payment' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Amount paid now' }), { target: { value: '2000' } });
  fireEvent.click(screen.getByRole('radio', { name: 'Cash + transfer' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Cash part of this payment' }), { target: { value: '500' } });
  fireEvent.click(screen.getByRole('button', { name: 'Record ₦2,000' }));
  await waitFor(() => expect(update).toHaveBeenCalled());
  const saved: StoreData = update.mock.calls[0][0];
  expect(saved.sales.map(({ paymentMethod, total }) => [paymentMethod, total])).toEqual([['transfer', 1500], ['cash', 500]]);
  expect(laundryBalance(saved, order.clientRef)).toBe(2000);
});

it('4. lists and durably updates a delivery synced from a different phone', async () => {
  const store = shop();
  setShopCloudOrders(store.accessCode, [{
    id: 'remote', business_type: 'laundry', order_kind: 'service', client_ref: 'ticket-1',
    order_number: 'TEST01', total: 4000, workflow_stage: 'ready', customer_name: 'Sample Customer',
    service_metadata: { source: 'walk_in_laundry', fulfillment: 'delivery', run_landmark: 'School', service_name: 'Full Service' },
  }]);
  expect(stopsFromStore(store)).toMatchObject([{ clientRef: 'ticket-1', landmark: 'School', kind: 'delivery' }]);
  await setLocalLaundryRunStatus(store.accessCode, 'ticket-1', 'out_for_delivery', 'Test worker', shopLaundryRecords(store.accessCode)[0]);
  expect(stopsFromStore(store)).toMatchObject([{ runStatus: 'out_for_delivery', events: [{ by: 'Test worker' }] }]);
});

it('5. reports a Money Owed payment by worker ID even after a rename', () => {
  const owing = recordLaundryPayment(shop(), { ...input, amountPaid: 0 });
  const paid = addPaymentToPending(owing, 'laundry-ticket-1', 2000, 'transfer', undefined, { id: 'worker-1', name: 'Previous name', role: 'manager' });
  const report = workerReport(paid, [], { id: 'worker-1', name: 'New name' }, reportWindow('this-week'));
  expect(report.payments).toMatchObject([{ amount: 2000 }]);
  expect(workerReport(paid, [], { id: 'worker-2', name: 'Previous name' }, reportWindow('this-week')).payments).toHaveLength(0);
});

it('6. does not show estimated profit when laundry cost inputs are missing', () => {
  bundle();
  const result = monthReport(recordLaundryPayment(shop(), { ...input, amountPaid: 2000 }));
  expect(result.revenue).toBe(2000);
  expect(result.costsLearning).toBe(true);
  expect(result.summary).toContain('Still learning costs');
  expect(result.summary).not.toContain('Estimated profit ₦');
});

it('7. explains device-only recovery after choosing offline setup', async () => {
  render(<StoreAccess onStoreLoaded={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Create New Store' }));
  fireEvent.click(screen.getByRole('button', { name: /Quick Setup/ }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Audit setup shop' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  fireEvent.click(screen.getByRole('button', { name: /Laundry/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Create Store' }));
  expect(await screen.findByText(/This shop is saved on this device/)).toHaveTextContent('Connect a cloud account');
});

it('9. opens Price List from an Intake with no services', () => {
  const open = vi.fn();
  render(<LaundryWalkInIntake store={shop()} onUpdate={vi.fn()} onOpenPriceList={open} />);
  fireEvent.click(screen.getByRole('button', { name: 'New bundle' }));
  fireEvent.click(screen.getByRole('button', { name: 'Open Price List' }));
  expect(open).toHaveBeenCalledTimes(1);
});

it('10. names both Intake close buttons for screen readers', async () => {
  const { readSource } = await import('./helpers/source');
  const source = readSource('src/components/laundry/LaundryWalkInIntakeV3.tsx');
  expect(source).toContain('aria-label="Close saved bundle"');
  render(<LaundryWalkInIntake store={shop()} onUpdate={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'New bundle' }));
  fireEvent.click(screen.getByRole('button', { name: 'Close new bundle' }));
  expect(screen.queryByRole('button', { name: 'Close new bundle' })).not.toBeInTheDocument();
});

