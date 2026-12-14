import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A worker's new job still reaches the owner when the app is closed, frozen or
 * offline straight after it was saved: it is handed to the service worker as
 * well as sent from the page. On 14 Dec a job taken in at 18:10 sat on the
 * worker's phone until the app was opened again at 19:25.
 */

const rpc = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({
  rpcAheadOfTypes: (...args: unknown[]) => rpc(...args),
  supabase: { rpc: (...args: unknown[]) => rpc(...args) },
}));

const outbox = new Map<string, any>();
const asked = vi.fn();
vi.mock('@/lib/laundry-outbox', async importOriginal => ({
  ...(await importOriginal<object>()),
  keepInOutbox: vi.fn(async (key: string, send: unknown) => { outbox.set(key, send); }),
  dropFromOutbox: vi.fn(async (key: string) => { outbox.delete(key); }),
  askForBackgroundSend: vi.fn(async () => { asked(); }),
}));

import { createLocalLaundryRecord, syncPendingLaundryRecords } from '@/lib/laundry-offline';
import { sendOutbox, type OutboxSend } from '@/lib/laundry-outbox';
import { writeJoin } from '@/lib/staff-join';

const WORKER = 'STAFF-SF-WSH001';
const SHOP = 'ABC123';
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function bundle(accessCode: string, name = 'Mama Maro') {
  return createLocalLaundryRecord({
    accessCode, customerName: name, customerPhone: '', serviceId: 'p1', serviceName: 'Full Service',
    total: 500, garments: [{ garmentType: 'Polo Shirt', quantity: 1 }],
  } as never);
}
function signedIn() {
  writeJoin({ requestId: 'r1', storeRef: 'SF-WSH001', storeName: 'Washlie', staffId: 's1', staffName: 'Profit', status: 'authorized' });
  localStorage.setItem('storeflow_staff_session', JSON.stringify({
    token: 'the-pass', expiresAt: new Date(Date.now() + 3600e3).toISOString(), lastOnlineAt: new Date().toISOString(),
    pinHash: 'x', worker: { id: 's1', name: 'Profit', role: 'manager' }, storeRef: 'SF-WSH001',
  }));
}

let online = true;
beforeEach(() => {
  rpc.mockReset();
  outbox.clear();
  asked.mockReset();
  online = true;
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
});
afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

describe('a worker’s new job, kept for the background', () => {
  it('is handed over with the pass while the page sends it, and let go once the cloud has it', async () => {
    signedIn();
    let answer: (value: unknown) => void = () => {};
    rpc.mockImplementation((fn: string) => fn === 'staff_laundry_walkin'
      ? new Promise(resolve => { answer = resolve; })
      : Promise.resolve({ data: { order_id: 'o1' }, error: null }));
    const record = bundle(WORKER);
    const sending = syncPendingLaundryRecords(WORKER);
    await flush();

    // Frozen here - WhatsApp opened, phone locked - the background still has it.
    const kept = outbox.get(`${WORKER}:${record.clientRef}`) as OutboxSend;
    expect(kept.rpc).toBe('staff_laundry_walkin');
    expect(kept.args).toMatchObject({ p_token: 'the-pass', p_client_ref: record.clientRef, p_customer_name: 'Mama Maro', p_total: 500 });
    expect(kept.args).not.toHaveProperty('p_access_code');
    // Exactly what the page sends, so the cloud keeps one job whichever arrives.
    expect(kept.args).toEqual(rpc.mock.calls.find(call => call[0] === 'staff_laundry_walkin')![1]);
    expect(asked).not.toHaveBeenCalled();

    answer({ data: { order_id: 'o1' }, error: null });
    await sending;
    await flush();
    expect(outbox.size).toBe(0);
  });

  it('with no signal, asks the phone to send it once there is one', async () => {
    signedIn();
    online = false;
    bundle(WORKER);
    await syncPendingLaundryRecords(WORKER);
    await flush();
    expect(rpc).not.toHaveBeenCalled();
    expect(outbox.size).toBe(1);
    expect(asked).toHaveBeenCalled();
  });

  it('stays in the outbox when the request never reached the cloud', async () => {
    signedIn();
    rpc.mockResolvedValue({ data: null, error: { message: 'TypeError: Failed to fetch', code: '' } });
    bundle(WORKER);
    await syncPendingLaundryRecords(WORKER);
    await flush();
    expect(outbox.size).toBe(1);
  });

  it('is not used by the shop’s own phone, whose sign-in the background does not have', async () => {
    rpc.mockResolvedValue({ data: { order_id: 'o1' }, error: null });
    bundle(SHOP);
    await syncPendingLaundryRecords(SHOP);
    await flush();
    expect(outbox.size).toBe(0);
  });
});

describe('the background send', () => {
  const send: OutboxSend = { rpc: 'staff_laundry_walkin', args: { p_token: 't', p_client_ref: 'c1' }, at: '2026-12-14T17:10:00Z' };

  it('posts each waiting job to the worker’s door and lets go of the ones the cloud answered', async () => {
    const drop = vi.fn(async () => {});
    const fetcher = vi.fn(async () => new Response('{"order_id":"o1"}', { status: 200 }));
    await sendOutbox('https://cloud.test', 'public-key', fetcher as never, { read: async () => [{ key: 'k1', send }], drop });
    expect(fetcher).toHaveBeenCalledWith('https://cloud.test/rest/v1/rpc/staff_laundry_walkin', expect.objectContaining({
      method: 'POST', body: JSON.stringify(send.args),
    }));
    expect(drop).toHaveBeenCalledWith('k1');
  });

  it('keeps a job and asks to be woken again when there is still no connection', async () => {
    const drop = vi.fn(async () => {});
    const fetcher = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    await expect(sendOutbox('https://cloud.test', 'k', fetcher as never, { read: async () => [{ key: 'k1', send }], drop })).rejects.toThrow(/waiting/);
    expect(drop).not.toHaveBeenCalled();
  });

  it('keeps a job the cloud could not take just now', async () => {
    const drop = vi.fn(async () => {});
    const fetcher = vi.fn(async () => new Response('', { status: 503 }));
    await expect(sendOutbox('https://cloud.test', 'k', fetcher as never, { read: async () => [{ key: 'k1', send }], drop })).rejects.toThrow();
    expect(drop).not.toHaveBeenCalled();
  });
});
