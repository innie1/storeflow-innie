import type { ExpensePaidFrom, StaffMember, StoreData } from '@/types/store';
import { settleReadyIroning, type IroningBundle } from '@/lib/ready-ironing';
import { loadStore, saveStoreDurably } from '@/lib/store-data';
import { cloudSnapshot, getPendingStoreSync, markStoreInCloud, refreshStoreFromCloud, requireStoreSynced, storeInCloud, STORE_SYNC_EVENT } from '@/lib/store-cloud-sync';
import { same, serializeStoreSync } from '@/lib/store-sync-guard';
import { cloudNotReached, counterDeadline } from '@/lib/cloud-reach';
import { shopStorage } from '@/lib/shop-storage';

export async function commitIroningPayment(store: StoreData, worker: StaffMember, bundles: IroningBundle[], ids: string[], from: number, to: number, paidFrom: ExpensePaidFrom) {
  const code = store.accessCode;
  const connected = storeInCloud(code) || !!store.managerSettings?.multiDeviceSync;
  if (store.staffDevice) throw new Error('Only the owner can record worker payments.');
  if (connected) {
    if (!navigator.onLine) throw new Error('Go online to confirm this payment against any payments from another device.');
    await requireStoreSynced(code);
    if (getPendingStoreSync(code)) throw new Error('Finish syncing the shop before marking this work paid.');
  }

  try {
    return await serializeStoreSync(code, async () => {
      const storageKey = `storeflow_${code}`;
      const before = shopStorage.getItem(storageKey);
      const current = loadStore(code) || store;
      const latestWorker = [...(current.staffMembers || []), ...(current.pastStaff || [])].find(member => member.id === worker.id);
      if (!latestWorker || !same(worker.pieceRates, latestWorker.pieceRates)) throw new Error('Worker rates changed. Reopen Earnings and check the amount.');
      if (!same(current.pieceWork, store.pieceWork) || !same(current.workerPayments, store.workerPayments)) {
        throw new Error('Earnings changed. Reopen Earnings and review the latest figures.');
      }
      const next = settleReadyIroning(current, latestWorker, bundles, ids, from, to, paidFrom);
      if (next === current) throw new Error('These pieces are no longer payable. Refresh Earnings.');
      if (!connected) {
        await saveStoreDurably(next);
        return next;
      }

      const { supabase } = await import('@/integrations/supabase/client');
      const { data: row, error: lookupError } = await supabase.from('stores').select('id, data').eq('access_code', code).retry(false).abortSignal(counterDeadline()).maybeSingle();
      if (lookupError || !row) throw new Error('Could not check the cloud payment records. Try again online.');
      const remote = row.data as unknown as StoreData;
      if (!same(remote.pieceWork || [], current.pieceWork || []) || !same(remote.workerPayments || [], current.workerPayments || [])) {
        throw new Error('Cloud earnings changed. Check the refreshed figures before paying.');
      }
      if (shopStorage.getItem(storageKey) !== before || getPendingStoreSync(code)) {
        throw new Error('Shop records changed while checking the payment. Review Earnings again.');
      }
      const { data, error } = await (supabase as any).rpc('commit_store_snapshot', {
        p_store_id: row.id, p_base: cloudSnapshot(current), p_next: cloudSnapshot(next), p_reply: 'changes',
      }).retry(false).abortSignal(counterDeadline());
      if (error) {
        throw new Error(cloudNotReached(error)
          ? 'The payment response was lost. Check the refreshed paid entries before retrying.'
          : 'The shop changed on another device. Check the refreshed earnings before paying.');
      }
      if (shopStorage.getItem(storageKey) !== before || getPendingStoreSync(code)) {
        throw new Error('The payment was recorded online. Sync this device before marking any more work paid.');
      }
      const accepted = { ...next, ...data.data, managerSettings: { ...next.managerSettings, ...data.data?.managerSettings } };
      await saveStoreDurably(accepted, { skipCloudSync: true });
      markStoreInCloud(code);
      window.dispatchEvent(new CustomEvent(STORE_SYNC_EVENT, { detail: { code, store: accepted } }));
      return accepted as StoreData;
    });
  } catch (error) {
    if (connected && !getPendingStoreSync(code)) void refreshStoreFromCloud(code).catch(() => {});
    throw error;
  }
}
