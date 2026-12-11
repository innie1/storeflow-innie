import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({
  rpcAheadOfTypes: (...args: unknown[]) => rpc(...args),
  supabase: { rpc: (...args: unknown[]) => rpc(...args) },
}));

import {
  createLocalLaundryRecord, getLocalLaundryRecords, resumeWorkerLaundry, syncPendingLaundryRecords, updateLaundryOrderStage,
} from '@/lib/laundry-offline';
import { fetchWorkerBundles, mergeBundles, sendWorkerRecords, type WorkerLaundryPayment } from '@/lib/staff-session';
import { collectStaffRecords, type ArrivedPayment } from '@/lib/staff-records';
import { recordLaundryPayment } from '@/lib/laundry-money';
import { loadStore, saveStore } from '@/lib/store-data';
import type { StoreData } from '@/types/store';
import { writeJoin, readJoin } from '@/lib/staff-join';

/**
 * Step 5b: laundry from a worker's own phone goes through the worker's pass,
 * never the shop's access code. The cloud's half - the role check, the
 * "recorded by", the list without customers' private keys - was tested
 * against the live database in the migration's dry run.
 */

const WORKER = 'STAFF-SF-WSH001';
const COUNTER = 'ABC123';

function bundle(accessCode: string, name = 'Ada') {
  return createLocalLaundryRecord({
    accessCode, customerName: name, customerPhone: '', serviceId: 'p1', serviceName: 'Wash and Iron',
    total: 1500, garments: [{ garmentType: 'Shirt', quantity: 1 }],
  } as never);
}

function signedIn() {
  writeJoin({ requestId: 'r1', storeRef: 'SF-WSH001', storeName: 'Washlie', staffId: 's1', staffName: 'Faith', status: 'authorized' });
  localStorage.setItem('storeflow_staff_session', JSON.stringify({
    token: 'the-pass', expiresAt: new Date(Date.now() + 3600e3).toISOString(), lastOnlineAt: new Date().toISOString(),
    pinHash: 'x', worker: { id: 's1', name: 'Faith', role: 'attendant' }, storeRef: 'SF-WSH001',
  }));
}

const calledWith = (fn: string) => rpc.mock.calls.filter(call => call[0] === fn).map(call => call[1] as Record<string, unknown>);

beforeEach(() => {
  rpc.mockReset();
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
});
afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

describe('a bundle taken in on a worker’s phone', () => {
  it('goes through the worker’s door with the pass, never an access code', async () => {
    signedIn();
    rpc.mockImplementation((fn: string) => Promise.resolve({ data: fn === 'staff_laundry_walkin' ? { order_id: 'o1', tag_code: 'T1' } : { order_id: 'o1' }, error: null }));
    bundle(WORKER);
    await syncPendingLaundryRecords(WORKER);
    const sent = calledWith('staff_laundry_walkin');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ p_token: 'the-pass', p_customer_name: 'Ada' });
    expect(String(sent[0].p_device_key)).toMatch(/^[0-9a-f]{64}$/);
    for (const [, args] of rpc.mock.calls) expect(args).not.toHaveProperty('p_access_code');
    expect(calledWith('laundry_walkin_from_counter')).toHaveLength(0);
    expect(getLocalLaundryRecords(WORKER)[0].syncStatus).toBe('synced');
  });

  it('waits on the phone when the pass has run out, and goes once the worker signs in again', async () => {
    signedIn();
    rpc.mockResolvedValue({ data: { ok: false, error: 'expired' }, error: null });
    bundle(WORKER);
    await syncPendingLaundryRecords(WORKER);
    expect(getLocalLaundryRecords(WORKER)[0].syncStatus).toBe('pending');
    // Not hammered: the shop waits, every bundle with it.
    rpc.mockClear();
    bundle(WORKER, 'Bisi');
    await syncPendingLaundryRecords(WORKER);
    expect(rpc).not.toHaveBeenCalled();

    rpc.mockImplementation(() => Promise.resolve({ data: { order_id: 'o9' }, error: null }));
    await resumeWorkerLaundry(WORKER);
    expect(calledWith('staff_laundry_walkin')).toHaveLength(2);
    expect(getLocalLaundryRecords(WORKER).every(record => record.syncStatus === 'synced')).toBe(true);
  });

  it('with no pass at all, waits rather than going anywhere', async () => {
    bundle(WORKER);
    await syncPendingLaundryRecords(WORKER);
    expect(rpc).not.toHaveBeenCalled();
    expect(getLocalLaundryRecords(WORKER)[0].syncStatus).toBe('pending');
  });
});

it('test shop: survives a reload and lost response, then shows one bundle and payment to the owner', async () => {
  signedIn();
  const connection = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const intake = bundle(WORKER, 'Test Shop Customer');
  const workerShop = {
    storeName: 'Laundry Test Shop', accessCode: WORKER, storeId: 'SF-WSH001',
    products: [], sales: [], pendingPayments: [],
    staffDevice: { requestId: 'r1', storeRef: 'SF-WSH001', staffId: 's1' },
  } as unknown as StoreData;
  saveStore(recordLaundryPayment(workerShop, {
    clientRef: intake.clientRef, tagCode: intake.tagCode, customerName: intake.customerName,
    serviceId: intake.serviceId, serviceName: intake.serviceName, total: 1500, amountPaid: 500,
    at: '2026-11-29T08:00:00.000Z', method: 'transfer',
  }), { skipCloudSync: true });
  await syncPendingLaundryRecords(WORKER);
  expect(await sendWorkerRecords(loadStore(WORKER)!)).toEqual({ state: 'unchanged' });
  expect(rpc).not.toHaveBeenCalled();
  expect(getLocalLaundryRecords(WORKER)[0].syncStatus).toBe('pending');

  const orders = new Map<string, string>();
  const payments = new Map<string, ArrivedPayment>();
  let loseFirstPaymentReply = true;
  rpc.mockImplementation(async (name: string, args: { p_client_ref?: string; p_payments?: WorkerLaundryPayment[]; p_since?: string }) => {
    if (name === 'staff_laundry_walkin') {
      orders.set(args.p_client_ref!, 'test-order');
      return { data: { order_id: 'test-order' }, error: null };
    }
    if (name === 'staff_laundry_stage') return { data: { order_id: 'test-order' }, error: null };
    if (name === 'staff_send_payments') {
      const batch = args.p_payments!;
      for (const entry of batch) {
        expect(orders.has(entry.clientRef)).toBe(true);
        payments.set(entry.id, {
          ...entry, total: 1500, tagCode: intake.tagCode, serviceId: intake.serviceId,
          serviceName: intake.serviceName, customerName: intake.customerName, staffName: 'Faith',
        });
      }
      if (loseFirstPaymentReply) {
        loseFirstPaymentReply = false;
        throw new Error('Response lost after cloud save');
      }
      return { data: { ok: true, payments: batch.map(entry => entry.id) }, error: null };
    }
    if (name === 'store_staff_records_since') {
      return { data: { ok: true, as_of: '2026-11-29T08:01:00.000Z', payments: args.p_since ? [] : [...payments.values()] }, error: null };
    }
    throw new Error(`Unexpected test shop request: ${name}`);
  });
  connection.mockReturnValue(true);
  const reopened = loadStore(WORKER)!;
  await resumeWorkerLaundry(WORKER);
  expect(getLocalLaundryRecords(WORKER)[0].syncStatus).toBe('synced');
  expect(await sendWorkerRecords(reopened)).toEqual({ state: 'unchanged' });
  expect(await sendWorkerRecords(loadStore(WORKER)!)).toEqual({ state: 'sent' });
  expect(orders.size).toBe(1);
  expect(payments.size).toBe(1);

  const owner = { ...workerShop, accessCode: 'TESTSHOP', staffDevice: undefined };
  const saveOwner = (store: StoreData) => saveStore(store, { skipCloudSync: true });
  await collectStaffRecords(owner, saveOwner);
  await collectStaffRecords(loadStore(owner.accessCode)!, saveOwner);
  const books = loadStore(owner.accessCode)!;
  expect(books.sales.map(sale => sale.total)).toEqual([500]);
  expect(books.pendingPayments?.[0]).toMatchObject({ paid: 500, balance: 1000 });
});

describe('the counter is unchanged', () => {
  it('still uses the shop’s own door and code', async () => {
    rpc.mockResolvedValue({ data: { order_id: 'o2' }, error: null });
    bundle(COUNTER);
    await syncPendingLaundryRecords(COUNTER);
    expect(calledWith('laundry_walkin_from_counter')[0]).toMatchObject({ p_access_code: COUNTER });
    expect(calledWith('staff_laundry_walkin')).toHaveLength(0);
  });
});

describe('moving a bundle another phone took in', () => {
  it('goes through the worker’s stage door', async () => {
    signedIn();
    rpc.mockResolvedValue({ data: { order_id: 'o3', workflow_stage: 'washing' }, error: null });
    const moved = await updateLaundryOrderStage(WORKER, { client_ref: 'from-the-counter' }, 'washing');
    expect(moved).toBe(true);
    expect(calledWith('staff_laundry_stage')[0]).toMatchObject({ p_token: 'the-pass', p_client_ref: 'from-the-counter', p_stage: 'washing' });
    expect(calledWith('laundry_stage_from_counter')).toHaveLength(0);
  });
});

describe('the shop’s bundles on a worker’s phone', () => {
  it('asks for everything once, then only what changed', async () => {
    signedIn();
    rpc.mockResolvedValueOnce({ data: { ok: true, as_of: '2026-10-12T10:00:00Z', orders: [{ id: 'o1', created_at: '2026-10-12T09:00:00Z', workflow_stage: 'received' }] }, error: null });
    const first = await fetchWorkerBundles(null);
    expect(rpc.mock.calls[0]).toEqual(['staff_laundry_list', expect.objectContaining({ p_token: 'the-pass', p_since: null })]);
    expect(first).toMatchObject({ state: 'ok', asOf: '2026-10-12T10:00:00Z' });
    rpc.mockResolvedValueOnce({ data: { ok: true, as_of: '2026-10-12T10:03:00Z', orders: [{ id: 'o1', created_at: '2026-10-12T09:00:00Z', workflow_stage: 'washing' }, { id: 'o2', created_at: '2026-10-12T10:01:00Z' }] }, error: null });
    const next = await fetchWorkerBundles('2026-10-12T10:00:00Z');
    expect(rpc.mock.calls[1][1]).toMatchObject({ p_since: '2026-10-12T10:00:00Z' });
    const shown = mergeBundles((first as any).orders, (next as any).orders);
    expect(shown.map(o => o.id)).toEqual(['o2', 'o1']);
    expect(shown[1].workflow_stage).toBe('washing');
  });

  it('signs a revoked phone out, but not one whose pass just ran out', async () => {
    signedIn();
    rpc.mockResolvedValueOnce({ data: { ok: false, error: 'expired' }, error: null });
    expect((await fetchWorkerBundles(null)).state).toBe('unchanged');
    expect(readJoin()).not.toBeNull();
    rpc.mockResolvedValueOnce({ data: { ok: false, error: 'revoked' }, error: null });
    expect((await fetchWorkerBundles(null)).state).toBe('shut_out');
    expect(readJoin()).toBeNull();
  });
});
