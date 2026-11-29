import type { StoreData } from '@/types/store';
import { recordCheckout, saveStoreDurably } from './store-data';
import { cloudSnapshot, markStoreInCloud, requireStoreSynced, queueStoreSync, refreshStoreFromCloud, STORE_SYNC_EVENT } from './store-cloud-sync';
import { money, salePrice } from './inventory-sale-math';
import { FINANCIAL_FIELDS, same, serializeStoreSync } from './store-sync-guard';
import { cloudNotReached, cloudRecentlyUnreachable, counterDeadline, hasCloudSession, noteCloudUnreachable } from './cloud-reach';
import { shopStorage } from '@/lib/shop-storage';

const committing = new Set<string>();
type Items = Parameters<typeof recordCheckout>[1];
type Options = Parameters<typeof recordCheckout>[2];
type CheckoutResult = ReturnType<typeof recordCheckout> & { pendingSync?: boolean };
/** Online sales are confirmed by the server before publishing the receipt. */
export async function commitCheckout(store: StoreData, items: Items, options: Options, baseStore = store): Promise<CheckoutResult> {
  const failure = (error: string): ReturnType<typeof recordCheckout> => ({ store, sales: [], error, subtotal: 0, total: 0, discount: 0, paid: 0, balance: 0 });
  if (committing.has(store.accessCode)) return failure('A sale is already being saved. Please wait.');
  const connectedStore = !!(store.storeId || store.managerSettings?.multiDeviceSync);
  committing.add(store.accessCode);
  try {
    if (!connectedStore || !navigator.onLine) {
      const result = recordCheckout(store, items, { ...options, deferSave: true });
      if (!result.error) await saveStoreDurably(result.store, { cloudBase: baseStore });
      return { ...result, pendingSync: !result.error && connectedStore && !store.staffDevice };
    }
    await requireStoreSynced(store.accessCode);
    return await serializeStoreSync(store.accessCode, async () => {
    const raw = shopStorage.getItem('storeflow_' + store.accessCode);
    const current = raw ? JSON.parse(raw) : baseStore;
    if (FINANCIAL_FIELDS.some(k => !same(current[k], baseStore[k]))) return failure('Stock or payments changed. Refresh your cart before saving.');
    const result = recordCheckout(store, items, { ...options, deferSave: true });
    if (result.error) return result;
    const { supabase } = await import('@/integrations/supabase/client');
    /*
     * Only ask the cloud when it could say yes, and only wait a moment for it.
     * Without a signed-in session it refuses every commit, so there is nothing
     * to ask; after a failed attempt it is left alone for half a minute. The
     * check itself is asked once, with a limit - the data client would
     * otherwise retry it three times over seven seconds while the customer
     * waits. See cloud-reach.
     */
    const askCloud = !cloudRecentlyUnreachable() && await hasCloudSession();
    const lookup = askCloud
      ? await supabase.from('stores').select('id').eq('access_code', store.accessCode).retry(false).abortSignal(counterDeadline()).maybeSingle()
      : { data: null, error: null };
    const { data: row, error: lookupError } = lookup;
    if (lookupError && cloudNotReached(lookupError)) noteCloudUnreachable();
    if (!askCloud || lookupError || !row) {
      /*
       * This device cannot commit for this shop - no cloud account signed in,
       * no row of its own yet, no permission to read one, or no way through to
       * the cloud right now. None of that is a reason to refuse a customer. The
       * sale is written down here and mirrored when there is somewhere to
       * mirror it to, which is exactly what the laundry does with a bundle.
       */
      await saveStoreDurably(result.store, { cloudBase: baseStore });
      return { ...result, pendingSync: !store.staffDevice && askCloud };
    }
    markStoreInCloud(store.accessCode);
    // A durable journal covers a closed tab or lost response. Until accepted it
    // is visibly pending, and retries submit the same IDs and complete snapshot.
    // It is the one copy kept beside the shop: the shop does not hold this sale yet.
    const journal = { base: baseStore, journal: result.store, state: 'syncing' };
    await shopStorage.setItemDurably('storeflow_sync_pending_' + store.accessCode, JSON.stringify(journal));
    window.dispatchEvent(new CustomEvent(STORE_SYNC_EVENT, { detail: { code: store.accessCode } }));
    const deadline = counterDeadline(1800);
    const request = (supabase as any).rpc('commit_store_snapshot', {
      p_store_id: row.id, p_base: cloudSnapshot(baseStore), p_next: cloudSnapshot(result.store),
      // Laid over our copy below, so only the differences need to come back.
      p_reply: 'changes',
    });
    const { data, error } = await (request.abortSignal ? request.abortSignal(deadline) : request)
      .catch((error: any) => ({ data: null, error }));
    if (error) {
      // A definite database rejection has no side effects. Unknown network
      // outcomes retain the exact proposal for idempotent recovery.
      if (!cloudNotReached(error)) {
        const held = JSON.parse(shopStorage.getItem('storeflow_sync_pending_' + store.accessCode) || 'null');
        if (same(held?.journal ?? held?.next, result.store)) shopStorage.removeItem('storeflow_sync_pending_' + store.accessCode);
        window.dispatchEvent(new CustomEvent(STORE_SYNC_EVENT, { detail: { code: store.accessCode } }));
        // Refusals are P0001 now (40001 made the server retry them forever), so
        // they are told by their words; 40001 still counts for a real one.
        if (error.code === '40001' || /another device/i.test(error.message || '')) void refreshStoreFromCloud(store.accessCode).catch(() => {});
        return failure(error.message || 'Sale rejected. Nothing was sold.');
      }
      // The line dropped mid-sale: the next sale should not wait on it too.
      noteCloudUnreachable();
      const live = JSON.parse(shopStorage.getItem('storeflow_' + store.accessCode) || 'null');
      if (live && !same(live, current)) {
        shopStorage.setItem('storeflow_sync_pending_' + store.accessCode, JSON.stringify({ base: baseStore, uncertainCheckout: result.store, state: 'conflict', error: 'The sale response was lost while another edit was made. Both copies are kept. Review cloud records before retrying this sale.' }));
        window.dispatchEvent(new CustomEvent(STORE_SYNC_EVENT, { detail: { code: store.accessCode } }));
        return failure('Sale status is uncertain. Review the saved sync copies before trying again.');
      }
      await shopStorage.setItemDurably('storeflow_' + store.accessCode, JSON.stringify(result.store));
      queueStoreSync(result.store, baseStore);
      return { ...result, pendingSync: true };
    }
    const latestRaw = shopStorage.getItem('storeflow_' + store.accessCode);
    if (latestRaw && !same(JSON.parse(latestRaw), current) && !same(JSON.parse(latestRaw), result.store)) {
      // A newer local edit still uses the old base. Keep it active and require
      // review against the now-committed sale; never silently overwrite it.
      const latest = JSON.parse(latestRaw);
      shopStorage.setItem('storeflow_sync_pending_' + store.accessCode, JSON.stringify({ base: baseStore, state: 'conflict', error: 'The sale was saved online while another local edit was made. Compare both copies before continuing.' }));
      window.dispatchEvent(new CustomEvent(STORE_SYNC_EVENT, { detail: { code: store.accessCode } }));
      return { ...result, store: latest };
    }
    const accepted = { ...result.store, ...data.data, managerSettings: { ...result.store.managerSettings, ...data.data.managerSettings } };
    await shopStorage.setItemDurably('storeflow_' + store.accessCode, JSON.stringify(accepted));
    shopStorage.removeItem('storeflow_sync_pending_' + store.accessCode);
    window.dispatchEvent(new CustomEvent(STORE_SYNC_EVENT, { detail: { code: store.accessCode, store: accepted } }));
    return { ...result, store: accepted };
    });
  } catch (error: any) {
    return failure(error.message || 'Sale could not be confirmed. Check sync status before retrying.');
  } finally { committing.delete(store.accessCode); }
}
export async function commitCashCheckout(store: StoreData, items: Items, actorName?: string, actorRole?: string, baseStore = store) {
  const total = money(items.reduce((sum, item) => { const p = store.products.find(p => p.id === item.productId); return sum + (p ? money(salePrice(p, item.saleType) * item.quantity) : 0); }, 0));
  return commitCheckout(store, items, { paid: total, method: 'cash', actorName, actorRole }, baseStore);
}
