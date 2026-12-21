import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreData } from '@/types/store';

const rpc = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({ rpcAheadOfTypes: (...args: unknown[]) => rpc(...args) }));

import { updateCustomer } from '@/lib/store-data';
import { sendWorkerRecords, workerStoreFromView } from '@/lib/staff-session';
import { unsentCustomerEdits } from '@/lib/worker-customer-edits';
import { noticeServiceChanges } from '@/lib/laundry-service-change';
import { readSource } from './helpers/source';

const CODE = 'STAFF-SF-WSH001';
const workerCopy = (): StoreData => ({
  accessCode: CODE, storeName: 'Washlie', sales: [], pendingPayments: [],
  customers: [{ id: 'c1', name: 'Mr Newton', phone: '0916', totalPurchases: 0, outstandingDebt: 0, purchaseHistory: [], loyaltyPoints: 0, visitsCount: 0 }],
  staffDevice: { requestId: 'r1', storeRef: 'SF-WSH001', staffId: 'm1' },
} as unknown as StoreData);

beforeEach(() => {
  rpc.mockReset();
  localStorage.clear();
  localStorage.setItem('storeflow_staff_session', JSON.stringify({ token: 't', expiresAt: '2099-01-01', lastOnlineAt: new Date().toISOString(), pinHash: 'x', worker: { id: 'm1', name: 'Marta', role: 'attendant' }, storeRef: 'SF-WSH001' }));
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
});
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

describe("a worker's fix to a customer", () => {
  it('waits for the cloud, survives a refresh, and goes once', async () => {
    const store = updateCustomer(workerCopy(), 'c1', { phone: '09164959286' });
    expect(unsentCustomerEdits(CODE)).toEqual([{ id: 'c1', name: 'Mr Newton', phone: '09164959286', address: '' }]);

    const refreshed = workerStoreFromView({ customers: [{ id: 'c1', name: 'Mr Newton', phone: '0916' }] }, { requestId: 'r1', staffId: 'm1' }, 'SF-WSH001', store);
    expect(refreshed.customers.find(c => c.id === 'c1')?.phone).toBe('09164959286');

    rpc.mockResolvedValue({ data: { ok: true, customers: ['c1'] }, error: null });
    await sendWorkerRecords(store);
    expect(rpc).toHaveBeenCalledWith('staff_update_customers', expect.objectContaining({ p_customers: [{ id: 'c1', name: 'Mr Newton', phone: '09164959286', address: '' }] }));
    expect(unsentCustomerEdits(CODE)).toEqual([]);
  });

  it('is not queued on the owner phone', () => {
    const owner = { ...workerCopy(), accessCode: 'WSH001', staffDevice: undefined } as StoreData;
    updateCustomer(owner, 'c1', { phone: '1' });
    expect(unsentCustomerEdits('WSH001')).toEqual([]);
  });
});

describe('staff at the counter', () => {
  it('can change the customer and close issues on their own phone', () => {
    const source = readSource('src/components/laundry/LaundryWorkspace.tsx');
    expect(source).toContain('const canManageIssues = true;');
    expect(source).not.toContain("{!store.staffDevice && (\n                    <button type=\"button\" onClick={() => { close(); setCustomerChange(record); }}");
    expect(readSource('src/lib/laundry-offline.ts')).toContain("'staff_change_laundry_customer'");
  });

  it('tells the owner once when staff move a job to another customer', () => {
    const store = { accessCode: 'WSH001', sales: [], pendingPayments: [] } as unknown as StoreData;
    const record = { clientRef: 'ref1', tagCode: 'NNU6FF', customerName: 'Mrs Ada', total: 500,
      customerChanges: [{ at: new Date().toISOString(), from: 'Mr Newton', to: 'Mrs Ada', by: 'Profit', role: 'manager' }] } as any;
    const next = noticeServiceChanges(store, [record])!;
    expect(next.flowNotifications?.[0]).toMatchObject({ title: 'Profit moved a job to another customer', text: 'NNU6FF: Mr Newton → Mrs Ada' });
    expect(noticeServiceChanges(next, [record])).toBeNull();
  });
});
