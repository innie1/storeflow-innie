import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import LaundryWorkspace from '@/components/laundry/LaundryWorkspace';
import { getLocalLaundryRecord, laundryLocalStorageKey, syncPendingLaundryRecords } from '@/lib/laundry-offline';
import { recordLaundryPayment } from '@/lib/laundry-money';
import { requestLaundryWorkspace } from '@/lib/laundry-workspace';
import { setShopCloudOrders } from '@/lib/shop-laundry';
import { loadStore } from '@/lib/store-data';
import type { StoreData } from '@/types/store';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({ rpcAheadOfTypes: rpc, supabase: { rpc } }));
const code = 'PICKUP-TEST';
const ref = 'mixed-order';
const order = {
  id: 'remote-mixed', client_ref: ref, order_number: 'MO1234', business_type: 'laundry', order_kind: 'service',
  workflow_stage: 'ready', status: 'Ready', created_at: new Date().toISOString(), customer_name: 'Ada', total: 4000,
  service_metadata: { source: 'walk_in_laundry', service_name: 'Full service' },
  order_items: [
    { item_name: 'Shirts', quantity: 2, price: 1000 },
    { item_name: 'Duvet', quantity: 1, price: 2000 },
    { item_name: 'Delivery', quantity: 1, metadata: { charge_line: true } },
  ],
};
const store = recordLaundryPayment({
  accessCode: code, storeName: 'Partial pickup test shop', storeType: 'laundry',
  products: [], sales: [], expenses: [], createdAt: new Date().toISOString(),
} as unknown as StoreData, {
  clientRef: ref, tagCode: order.order_number, customerName: 'Ada', serviceId: 'service', serviceName: 'Full service', total: 4000, amountPaid: 0,
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  setShopCloudOrders(code, []);
  rpc.mockReset();
  vi.restoreAllMocks();
});

it('records one shirt and a transfer offline, keeps the other pieces ready, and hands the rest back on the next visit', async () => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  setShopCloudOrders(code, [order]);
  requestLaundryWorkspace('records');
  function TestShop() {
    const [shop, update] = useState(store);
    return <LaundryWorkspace store={shop} orders={[order]} onUpdate={update} currentUser={{ id: 'manager', role: 'manager', name: 'Test worker' }} />;
  }
  render(<TestShop />);
  const open = await screen.findByRole('button', { name: 'Hand over some' });
  expect(screen.getByRole('button', { name: 'Hand over unpaid…' })).toBeVisible();
  fireEvent.click(open);
  const sheet = within(screen.getByRole('dialog', { name: 'Hand over some' }));
  expect(sheet.queryByRole('button', { name: 'Add one Delivery' })).toBeNull();
  expect(sheet.getByRole('button', { name: 'Record pickup' })).toBeDisabled();
  fireEvent.click(sheet.getByRole('button', { name: 'Add one Shirts' }));
  fireEvent.change(sheet.getByRole('textbox', { name: 'Payment today' }), { target: { value: '2000' } });
  fireEvent.click(sheet.getByRole('button', { name: 'Transfer' }));
  await act(async () => fireEvent.click(sheet.getByRole('button', { name: 'Record pickup' })));
  expect(await screen.findByText('Partly collected')).toBeVisible();
  expect(screen.getByText(/1 Shirts · 1 Duvet/)).toBeVisible();
  expect(loadStore(code)?.sales).toHaveLength(1);
  expect(loadStore(code)?.sales[0]).toMatchObject({ total: 2000, paymentMethod: 'transfer' });
  expect(loadStore(code)?.pendingPayments?.[0]).toMatchObject({ balance: 2000 });
  expect(getLocalLaundryRecord(code, ref)?.pickups).toMatchObject([{ lines: [{ garment: 'Shirts', quantity: 1 }] }]);
  expect(rpc).not.toHaveBeenCalled();

  const pickup = getLocalLaundryRecord(code, ref)?.pickups?.[0];
  online.mockReturnValue(true);
  rpc.mockImplementation((name: string) => Promise.resolve(name === 'sync_laundry_pickup'
    ? { data: { ok: true, order_id: order.id, workflow_stage: 'ready', pickups: [pickup] }, error: null }
    : { data: { order_id: order.id, workflow_stage: 'collected' }, error: null }));
  await act(async () => { await syncPendingLaundryRecords(code); });
  expect(rpc.mock.calls.filter(([name]) => name === 'sync_laundry_pickup')).toHaveLength(1);
  // The second counter has the cloud order and store ledger, but no local order history.
  cleanup();
  localStorage.removeItem(laundryLocalStorageKey(code));
  expect(getLocalLaundryRecord(code, ref)).toBeNull();
  online.mockReturnValue(false);
  const saved = loadStore(code)!;
  const cloudOrder = { ...order, service_metadata: { ...order.service_metadata, pickups: [pickup] } };
  setShopCloudOrders(code, [cloudOrder]);
  requestLaundryWorkspace('records');
  render(<LaundryWorkspace store={saved} orders={[cloudOrder]} onUpdate={() => {}} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Hand over unpaid…' }));
  await act(async () => fireEvent.click(await screen.findByRole('button', { name: 'Hand over unpaid' })));
  await waitFor(() => expect(getLocalLaundryRecord(code, ref)?.workflowStage).toBe('collected'));
  expect(loadStore(code)?.sales).toHaveLength(1);
  expect(loadStore(code)?.pendingPayments?.[0]).toMatchObject({ balance: 2000 });
});

it('asks before an owner can undo an Intake payment and keeps the reason when confirmed', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  setShopCloudOrders(code, [order]);
  requestLaundryWorkspace('records');
  function TestShop() {
    const [shop, update] = useState(store);
    return <LaundryWorkspace store={shop} orders={[order]} onUpdate={update} currentUser={{ id: 'owner', role: 'owner', name: 'Test owner' }} />;
  }
  render(<TestShop />);
  fireEvent.click(await screen.findByRole('button', { name: 'Take ₦4,000' }));
  await act(async () => fireEvent.click(within(screen.getByRole('dialog', { name: 'How did they pay' })).getByRole('button', { name: 'Cash' })));
  const undo = await screen.findByRole('button', { name: 'Undo ₦4,000 paid' });
  fireEvent.click(undo);
  let sheet = within(screen.getByRole('dialog', { name: 'Undo ₦4,000 payment?' }));
  expect(sheet.getByRole('button', { name: 'Confirm undo' })).toBeDisabled();
  fireEvent.click(sheet.getByRole('button', { name: 'Cancel' }));
  expect(loadStore(code)?.sales).toHaveLength(1);

  fireEvent.click(undo);
  sheet = within(screen.getByRole('dialog', { name: 'Undo ₦4,000 payment?' }));
  fireEvent.change(sheet.getByRole('combobox', { name: 'Reason' }), { target: { value: 'Wrong amount' } });
  await act(async () => fireEvent.click(sheet.getByRole('button', { name: 'Confirm undo' })));
  expect(loadStore(code)?.sales).toHaveLength(0);
  expect(loadStore(code)?.pendingPayments?.[0]).toMatchObject({
    balance: 4000, undonePayments: [{ reason: 'Wrong amount', undoneBy: 'Test owner' }],
  });
});

it("opens on the job a customer's page asked for, with its payment buttons", async () => {
  setShopCloudOrders(code, [order]);
  requestLaundryWorkspace('records', 'all', 'MO1234');
  render(<LaundryWorkspace store={store} orders={[order]} onUpdate={() => {}} currentUser={{ id: 'manager', role: 'manager', name: 'Test worker' }} />);
  expect(screen.getByDisplayValue('MO1234')).toBeTruthy();
  expect(await screen.findByRole('button', { name: 'Take ₦4,000' })).toBeTruthy();
});
