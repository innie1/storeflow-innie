import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreData } from '@/types/store';

const rpc = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({ rpcAheadOfTypes: (...args: unknown[]) => rpc(...args) }));

import { recordLaundryPayment, reverseLaundryPayment } from '@/lib/laundry-money';
import { queueWorkerUndos, sendWorkerRecords, unsentLaundryPayments, unsentUndos } from '@/lib/staff-session';

/** A worker taps Transfer for Cash: they undo it, and the cloud is told once. */

const REF = '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed';
const bundle = { clientRef: REF, tagCode: 'WSH-12', customerName: 'Ada', serviceId: 'wash', serviceName: 'Wash & Iron', total: 3000 };
const CODE = 'STAFF-SF-WSH001';

const workerCopy = (): StoreData => {
  let store = { accessCode: CODE, storeName: 'Washlie', sales: [], pendingPayments: [], staffDevice: { requestId: 'r1', storeRef: 'SF-WSH001', staffId: 'm1' } } as unknown as StoreData;
  store = recordLaundryPayment(store, { ...bundle, amountPaid: 0, at: '2026-12-21T09:00:00.000Z' });
  store = recordLaundryPayment(store, { ...bundle, amountPaid: 3000, method: 'transfer', at: '2026-12-21T17:00:00.000Z' });
  return store;
};
const by = { name: 'Marta', role: 'attendant' };

beforeEach(() => {
  rpc.mockReset();
  localStorage.clear();
  localStorage.setItem('storeflow_staff_session', JSON.stringify({ token: 't', expiresAt: '2099-01-01', lastOnlineAt: new Date().toISOString(), pinHash: 'x', worker: { id: 'm1', name: 'Marta', role: 'attendant' }, storeRef: 'SF-WSH001' }));
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
});
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

describe('a worker undoing a payment', () => {
  it('needs nothing from the cloud when the payment never left the phone', () => {
    const store = workerCopy();
    const sale = store.sales[store.sales.length - 1];
    const undone = reverseLaundryPayment(store, sale.id, by, 'Wrong cash/transfer');
    expect(queueWorkerUndos(store, [sale], 'Wrong cash/transfer')).toBe(0);
    expect(unsentLaundryPayments(undone).map(p => p.kind)).toEqual(['intake']);
    expect(undone.pendingPayments![0].undonePayments![0]).toMatchObject({ amount: 3000, method: 'transfer', undoneBy: 'Marta', reason: 'Wrong cash/transfer' });
  });

  it('tells the cloud once when the payment was already sent', async () => {
    const store = workerCopy();
    const ids = unsentLaundryPayments(store).map(p => p.id);
    rpc.mockResolvedValueOnce({ data: { ok: true, payments: ids }, error: null });
    await sendWorkerRecords(store);

    const sale = store.sales[store.sales.length - 1];
    const undone = reverseLaundryPayment(store, sale.id, by, 'Wrong cash/transfer');
    expect(queueWorkerUndos(store, [sale], 'Wrong cash/transfer')).toBe(1);
    const [undo] = unsentUndos(CODE);
    expect(undo).toMatchObject({ id: ids[1], amount: 3000, at: '2026-12-21T17:00:00.000Z', reason: 'Wrong cash/transfer' });

    rpc.mockResolvedValueOnce({ data: { ok: true, undone: [undo.key] }, error: null });
    expect(await sendWorkerRecords(undone)).toEqual({ state: 'sent' });
    expect(rpc).toHaveBeenLastCalledWith('staff_undo_payments', expect.objectContaining({ p_token: 't', p_undos: [undo] }));
    expect(unsentUndos(CODE)).toEqual([]);
  });

  it('keeps the undo for the next send when the cloud does not answer', async () => {
    const store = workerCopy();
    const ids = unsentLaundryPayments(store).map(p => p.id);
    rpc.mockResolvedValueOnce({ data: { ok: true, payments: ids }, error: null });
    await sendWorkerRecords(store);
    queueWorkerUndos(store, [store.sales[store.sales.length - 1]], 'Typed twice');
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'offline' } });
    await sendWorkerRecords(store);
    expect(unsentUndos(CODE)).toHaveLength(1);
  });
});
