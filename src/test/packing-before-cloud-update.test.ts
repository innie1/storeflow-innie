import { afterEach, expect, it, vi } from 'vitest';
import { createLocalLaundryRecord, getLocalLaundryRecord, syncPendingLaundryRecords, updateLaundryOrderStage } from '@/lib/laundry-offline';

/*
 * Nylon counting ships before the cloud has its new packing door
 * (sync_laundry_packing_stage). Until it does, marking a bundle Ready must
 * still reach the cloud the old way, not leave the bundle stuck unsynced.
 */

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({
  rpcAheadOfTypes: rpc,
  supabase: { rpc },
}));

const code = 'PACKTEST';

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  rpc.mockReset();
});

it('sends the Ready stage the old way when the cloud has no packing door yet', async () => {
  const called: string[] = [];
  rpc.mockImplementation((name: string) => {
    called.push(name);
    if (name === 'sync_laundry_packing_stage') return Promise.resolve({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } });
    if (name === 'laundry_walkin_from_counter') return Promise.resolve({ data: { order_id: 'cloud-1' }, error: null });
    if (name === 'laundry_stage_from_counter') return Promise.resolve({ data: { order_id: 'cloud-1', workflow_stage: 'ready' }, error: null });
    return Promise.resolve({ data: { ok: true }, error: null });
  });
  const record = createLocalLaundryRecord({
    accessCode: code, clientRef: 'bundle-1', customerName: 'Test customer', customerPhone: '',
    serviceId: 'wash', serviceName: 'Wash', total: 3000, pricing: 'per_piece', billingQuantity: 1,
    garments: [{ garmentType: 'Shirt', quantity: 1 }],
  });
  await updateLaundryOrderStage(code, { client_ref: record.clientRef }, 'ready', {
    packing: { supplyId: 'small-bag', quantity: 1, at: new Date().toISOString() },
    cloudRecord: record,
  });
  expect(getLocalLaundryRecord(code, record.clientRef)?.packing?.quantity).toBe(1);
  await syncPendingLaundryRecords(code);
  await vi.waitFor(() => expect(getLocalLaundryRecord(code, record.clientRef)?.syncStatus).toBe('synced'));

  expect(called).toContain('sync_laundry_packing_stage');
  expect(called).toContain('laundry_stage_from_counter');
  const after = getLocalLaundryRecord(code, record.clientRef);
  expect(after?.syncStatus).toBe('synced');
  expect(after?.packing?.quantity).toBe(1);
});
