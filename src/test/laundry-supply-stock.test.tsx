import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import SupplySheet from '@/components/SupplySheet';
import LaundryWorkspace from '@/components/laundry/LaundryWorkspace';
import { getLocalLaundryRecord, syncPendingLaundryRecords } from '@/lib/laundry-offline';
import { requestLaundryWorkspace } from '@/lib/laundry-workspace';
import { setShopCloudOrders, shopLaundryRecords } from '@/lib/shop-laundry';
import { loadStore } from '@/lib/store-data';
import { supplyStock } from '@/lib/supply-stock';
import type { StoreData } from '@/types/store';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({
  rpcAheadOfTypes: rpc,
  supabase: { rpc },
}));

const ownerCode = 'SUPPLY-TEST';
const workerCode = 'STAFF-SF-SUPPLY-TEST';
const bag = { id: 'small-bag', name: 'Small nylon bag', unit: 'bags' };
const shop = {
  accessCode: ownerCode, storeName: 'Supply test shop', storeType: 'laundry',
  products: [], sales: [], expenses: [], stockHistory: [], cashBalance: 2000,
  createdAt: new Date().toISOString(), supplies: [bag],
} as unknown as StoreData;
const order = (ref: string) => ({
  id: ref, client_ref: ref, order_number: ref.toUpperCase(), business_type: 'laundry',
  order_kind: 'service', workflow_stage: 'received', created_at: new Date().toISOString(),
  customer_name: 'Test customer', total: 3000,
  service_metadata: { source: 'walk_in_laundry', service_name: 'Full service', garment_count: 2 },
});

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const tap = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  setShopCloudOrders(ownerCode, []);
  setShopCloudOrders(workerCode, []);
  rpc.mockReset();
  vi.restoreAllMocks();
});

it('counts purchases, one-tap offline packing on a worker phone, and a physical recount in a test shop', async () => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  function Supplies({ initial = shop }: { initial?: StoreData }) {
    const [store, update] = useState(initial);
    return <SupplySheet store={store} onUpdate={update} onClose={() => {}} canSeeMoney showToast={() => {}} />;
  }
  const count = (amount: string) => {
    tap('Count stock for Small nylon bag');
    type('Physical count', amount);
    type('Low-stock alert at', '20');
    type('Use per ready order', '1');
    tap('Save count');
  };
  render(<Supplies />);
  count('40');
  await screen.findByText('40 bags on hand');
  tap('Bought');
  type('Cost', '500');
  type('Packs bought', '2');
  type('Units per pack', '50');
  expect(screen.getByText('100 bags will be added')).toBeVisible();
  tap('Record purchase');
  await screen.findByText('140 bags on hand');
  tap('Bought');
  expect(screen.getByLabelText('Packs bought')).toHaveValue('2');
  expect(screen.getByLabelText('Units per pack')).toHaveValue('50');
  const saved = loadStore(ownerCode)!;
  expect(saved.expenses).toHaveLength(1);
  expect(saved.cashBalance).toBe(1500);
  cleanup();

  const first = order('pack-one');
  const second = order('no-bag');
  const worker = { ...shop, accessCode: workerCode, supplies: saved.supplies,
    staffDevice: { requestId: 'test', storeRef: 'SF-SUPPLY-TEST', staffId: 'test-worker' } };
  localStorage.setItem('storeflow_staff_session', JSON.stringify({ token: 'sample-pass', expiresAt: new Date(Date.now() + 3600000).toISOString() }));
  setShopCloudOrders(workerCode, [first, second]);
  requestLaundryWorkspace('records');
  render(<LaundryWorkspace store={worker} orders={[first, second]} onUpdate={() => {}} />);
  fireEvent.click((await screen.findAllByRole('button', { name: 'Pack & mark ready' }))[0]);
  const readyFirst = await waitFor(() => {
    const record = [first, second].find(row => getLocalLaundryRecord(workerCode, row.client_ref)?.packing?.quantity === 1);
    expect(record).toBeDefined();
    return record!;
  });
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Change packing' })).toHaveLength(1));
  tap('Change packing');
  const dialog = screen.getByRole('dialog', { name: 'Change packing' });
  fireEvent.change(within(dialog).getByRole('combobox', { name: 'Supply' }), { target: { value: '' } });
  tap('Use this');
  tap('Ready');
  const other = readyFirst === first ? second : first;
  await waitFor(() => expect(getLocalLaundryRecord(workerCode, other.client_ref)?.packing?.quantity).toBe(0));
  expect(rpc).not.toHaveBeenCalled();

  online.mockReturnValue(true);
  const cloud = new Map<string, typeof first>();
  rpc.mockImplementation((name: string, payload) => {
    expect(name).toBe('sync_laundry_packing_stage');
    expect(payload).toMatchObject({ p_token: 'sample-pass', p_stage: 'ready' });
    expect(payload).not.toHaveProperty('p_access_code');
    const original = [first, second].find(row => row.client_ref === payload.p_client_ref)!;
    cloud.set(original.client_ref, { ...original, workflow_stage: 'ready',
      service_metadata: { ...original.service_metadata, packing: payload.p_packing } } as typeof first);
    return Promise.resolve({ data: { ok: true, order_id: original.id, packing: payload.p_packing }, error: null });
  });
  await syncPendingLaundryRecords(workerCode);
  await syncPendingLaundryRecords(workerCode);
  expect(rpc).toHaveBeenCalledTimes(2);
  setShopCloudOrders(ownerCode, [...cloud.values()]);
  expect(supplyStock(saved.supplies![0], saved.expenses, shopLaundryRecords(ownerCode))).toEqual({
    balance: 139, bought: 100, used: 1, low: false,
  });
  cleanup();

  render(<Supplies initial={saved} />);
  await screen.findByText('139 bags on hand');
  count('18');
  await screen.findByText('18 bags on hand');
  expect(screen.getByText('Low stock · Alert at 20')).toBeVisible();
  expect(loadStore(ownerCode)?.expenses).toHaveLength(1);
});
