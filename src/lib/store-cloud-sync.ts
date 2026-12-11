import type { StoreData } from '@/types/store';
import { same, serializeStoreSync } from './store-sync-guard';
import { prepareStoreForMarketplacePublish } from './marketplace-publish';
import { generateStoreUrl } from './qr-code';
import { cloudNotReached, cloudRecentlyUnreachable, counterDeadline, noteCloudUnreachable } from './cloud-reach';
import { shopStorage } from '@/lib/shop-storage';

export const STORE_SYNC_EVENT = 'storeflow:sync-state';
/*
 * One true copy.
 *
 * The waiting record used to hold two full copies of the shop beside the shop
 * itself: `next`, the shop as it should read in the cloud, and `base`, the
 * shop as the cloud last agreed. `next` was always the shop exactly as just
 * saved - a duplicate - and for a shop with no cloud account neither copy
 * could ever be sent anywhere, and neither was ever cleared. A shop with a
 * long history filled the phone's storage for the app three times over, and
 * every save then said "sync recovery storage is unavailable".
 *
 * Now:
 *  - `next` is not stored. It is read from the shop's own saved record, which
 *    is the true copy.
 *  - `journal` is the one exception: a sale on its way to the cloud that the
 *    shop has not taken yet. If the answer is lost, that exact proposal is
 *    what gets sent again, so it is kept until the cloud answers.
 *  - `base` is kept only for a shop this phone has seen in the cloud. The
 *    cloud uses it to tell this phone's changes from another phone's; for a
 *    shop that lives only here there is nothing to tell apart.
 */
export interface PendingStoreSync {
  base?: StoreData;
  /** The shop as it should read in the cloud. Read from the shop itself, or the journal. */
  next: StoreData;
  /** A sale sent to the cloud that the shop on this phone does not hold yet. */
  journal?: StoreData;
  state: 'pending' | 'syncing' | 'conflict' | 'error';
  error?: string;
  uncertainCheckout?: StoreData;
  /**
   * There is no cloud account on this device to send these to.
   *
   * Not a failure and not the shop's problem: most shops run entirely on the
   * phone in the drawer. Records stay saved and stay ready, and nothing about
   * them is reported as wrong or allowed to stand in front of a sale.
   */
  awaitingAccount?: boolean;
}
const keyFor = (code: string) => `storeflow_sync_pending_${code}`;
const signal = (code: string, store?: StoreData) => {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(STORE_SYNC_EVENT, { detail: { code, store } }));
};
const knownKey = (code: string) => `storeflow_cloud_known_${code}`;
/** This phone has seen the shop in the cloud, so the cloud's last agreed copy is worth keeping. */
export function markStoreInCloud(code: string): void {
  try { localStorage.setItem(knownKey(code), '1'); } catch { /* a flag; the next sync sets it again */ }
}
export function storeInCloud(code: string): boolean {
  try { return localStorage.getItem(knownKey(code)) === '1'; } catch { return false; }
}
function readShop(code: string): StoreData | null {
  const raw = shopStorage.getItem(`storeflow_${code}`);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}
export function getPendingStoreSync(code: string): PendingStoreSync | null {
  const raw = shopStorage.getItem(keyFor(code));
  if (!raw) return null;
  let held: Partial<PendingStoreSync>;
  try { held = JSON.parse(raw); }
  catch { throw new Error('The saved sync record is unreadable. Export a backup before recovery.'); }
  const shop = readShop(code);
  /*
   * Records written before this change carry a full `next`. Where it matches
   * the shop it was only ever a duplicate; where it differs it is a sale the
   * shop has not taken, which is what `journal` now means.
   */
  const journal = held.journal ?? (held.next && !(shop && same(held.next, shop)) ? held.next : undefined);
  const next = journal ?? shop ?? held.next;
  if (!next) return null;
  return { ...held, journal, next } as PendingStoreSync;
}
function writePending(code: string, pending: PendingStoreSync) {
  // `next` is read from the shop, never stored beside it.
  const { next: _readFromShop, ...kept } = pending;
  // A shop that has only ever lived on this phone has no cloud copy to compare against.
  if (kept.awaitingAccount && !storeInCloud(code)) delete kept.base;
  shopStorage.setItem(keyFor(code), JSON.stringify(kept));
  signal(code);
}
/** Only public application data crosses the network; local credentials stay local. */
export function cloudSnapshot(store: StoreData): Record<string, any> {
  const next: Record<string, any> = JSON.parse(JSON.stringify(prepareStoreForMarketplacePublish(store, store.marketplaceSettings || {})));
  for (const key of ['ownerPassword', 'owner_password', 'emergencyRecoveryKey', 'recoveryAnswer']) {
    delete next[key];
    if (next.managerSettings) delete next.managerSettings[key];
  }
  return next;
}
/** Shops already told, this visit, that the cloud copy could not be kept. */
const toldNoRoom = new Set<string>();
export function queueStoreSync(store: StoreData, base?: StoreData): void {
  // A worker's slim copy never goes up as the shop. See staff-session.
  if (store.staffDevice) return;
  // Only to satisfy the record's shape: writePending never stores it.
  const next = store;
  try {
    const held = getPendingStoreSync(store.accessCode);
    // awaitingAccount is carried so a phone-only shop never stores a base,
    // not even for the moment before the retry below looks for an account.
    writePending(store.accessCode, { uncertainCheckout: held?.uncertainCheckout, base: held ? held.base : base, next, state: held?.state === 'conflict' ? 'conflict' : 'pending', error: held?.error, awaitingAccount: held?.awaitingAccount });
  } catch (error) {
    /*
     * The shop itself is already saved; only the spare copy kept for the cloud
     * could not be written. This was a red "sync recovery storage is
     * unavailable" on every single save, which read as the app failing when
     * nothing the shop did had been lost. Now it is said once per shop per
     * visit, quietly, in words a shopkeeper can follow.
     */
    if (!toldNoRoom.has(store.accessCode)) {
      toldNoRoom.add(store.accessCode);
      void import('@/components/Toast').then(({ showToast }) => showToast('Saved on this phone. The copy for the cloud could not be kept — phone storage may be full.', 'quiet', 5000));
    }
    return;
  }
  void retryStoreSync(store.accessCode);
}
/** The lists the cloud tells apart record by record (see merge_inventory_snapshot). */
const RECORD_LISTS = ['products', 'sales', 'pendingPayments', 'inventoryMovements', 'expenses', 'restocks', 'investments', 'trash', 'customers', 'staffExpenseRequests', 'pieceWork', 'staffMembers'];
const recordKey = (record: any): string => record && typeof record === 'object' && record.id != null ? String(record.id) : JSON.stringify(record);

/**
 * Whether the cloud's copy is only an older version of this phone's: every
 * record in it - every sale, expense, product, customer, worker - is one this
 * phone holds too (or has since put in the bin). Then nothing in the cloud
 * came from another phone, and this phone's copy can go up over it without
 * anybody being asked. One record the phone has never seen and it cannot.
 */
export function cloudIsOlderCopy(remote: Record<string, any> | null | undefined, next: Record<string, any>): boolean {
  if (!remote || typeof remote !== 'object') return false;
  const held = new Set<string>();
  for (const key of RECORD_LISTS) {
    for (const record of Array.isArray(next[key]) ? next[key] : []) {
      held.add(recordKey(record));
      // A binned record keeps its own id inside the bin entry.
      for (const inner of [record?.item, record?.data, record?.record]) if (inner && typeof inner === 'object' && inner.id != null) held.add(String(inner.id));
    }
  }
  return RECORD_LISTS.every(key => (Array.isArray(remote[key]) ? remote[key] : []).every((record: any) => held.has(recordKey(record))));
}

export async function retryStoreSync(code: string, options: { settleOlderCloud?: boolean; askAgain?: boolean } = {}): Promise<void> {
  return serializeStoreSync(code, async () => {
    const held = getPendingStoreSync(code);
    if (!held) return;
    if (held.uncertainCheckout) return;
    /*
     * A conflict is settled by somebody comparing the two copies, never by
     * sending the same proposal again. Retrying one would also rewrite its
     * state and lose the reason it is being held - which is exactly what made
     * a refused change quietly look like an ordinary unsent record.
     *
     * Except the one that is not really a conflict: a phone with no last
     * agreed copy - it kept the shop with nobody signed in - whose cloud copy
     * turns out to be only older. That is asked again (when the shop opens,
     * not on every tick), and settles itself below if so.
     */
    if (held.state === 'conflict' && (held.base || !options.settleOlderCloud) && !options.askAgain) return;
    /*
     * askAgain: once when the shop opens, a held change with an agreed copy is
     * offered to the cloud again, unchanged. The cloud's rule for two phones
     * changing one record got kinder (field by field), and a hold from before
     * that may now go through by itself. Refused again, it is held as before,
     * with its reason. Offline it is left exactly as it is.
     */
    if (held.state === 'conflict' && options.askAgain && ((typeof navigator !== 'undefined' && !navigator.onLine) || cloudRecentlyUnreachable())) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) { writePending(code, { ...held, state: 'pending' }); return; }
    // A sale waits on this before it saves; a cloud that just failed is not
    // asked again for half a minute. See cloud-reach.
    if (cloudRecentlyUnreachable()) { writePending(code, { ...held, state: 'pending' }); return; }
    writePending(code, { ...held, state: 'syncing', error: undefined });
    try {
      const { supabase } = await import('@/integrations/supabase/client');
      const { data: { session }, error: authError } = await supabase.auth.getSession();
      if (authError || !session?.user) {
        // Nothing is wrong here. There is simply nowhere to send them yet.
        writePending(code, { ...held, state: 'pending', awaitingAccount: true, error: undefined });
        return;
      }
      // With no agreed copy, the cloud's own copy is fetched too, to see
      // whether it is only an older version of this phone's.
      const { data: existing, error: fetchError } = await (supabase.from('stores').select(held.base ? 'id' : 'id, data') as any).eq('access_code', code)
        .retry(false).abortSignal(counterDeadline()).maybeSingle() as { data: { id: string; data?: Record<string, any> } | null; error: any };
      if (fetchError) {
        if (cloudNotReached(fetchError)) noteCloudUnreachable();
        throw fetchError;
      }
      if (existing) markStoreInCloud(code);
      const next = cloudSnapshot(held.next);
      let remote: Record<string, any>;
      if (existing) {
        let base: Record<string, any> = held.base ? cloudSnapshot(held.base) : {};
        if (!held.base && existing.data) {
          if (!cloudIsOlderCopy(existing.data, next)) {
            // Something in the cloud this phone has never seen: that is for
            // the owner to look at, not for this phone to write over.
            writePending(code, { ...held, awaitingAccount: false, state: 'conflict', error: 'The cloud has records this phone does not. Review sync to choose which to keep.' });
            return;
          }
          // Only older: this phone's copy goes up over it, as changes to it.
          // The cloud's copy is kept here first - a quota error stops this.
          shopStorage.setItem(`storeflow_sync_archive_${code}_${Date.now()}`, JSON.stringify({ next: existing.data, cloudCopy: true }));
          base = existing.data;
        }
        const request = (supabase as any).rpc('commit_store_snapshot', {
          p_store_id: existing.id, p_base: base, p_next: next,
          // Only what differs from what we sent - normally nothing. The reply
          // is laid over our copy below, so the result is the same shop, and
          // the cloud stops sending the whole shop back on every save.
          p_reply: 'changes',
        });
        const { data, error } = await (request.abortSignal ? request.abortSignal(counterDeadline()) : request);
        if (error) throw error;
        remote = data.data;
      } else {
        const { data: profile, error: profileError } = await supabase.from('profiles').select('id').eq('auth_user_id', session.user.id).single();
        if (profileError || !profile) throw profileError || new Error('Owner profile is missing.');
        // Never the access code: this goes into the public store_id and QR link.
        const storeId = held.next.storeId || null;
        const { data, error } = await supabase.from('stores').insert({ owner_id: profile.id, access_code: code, store_id: storeId,
          business_name: held.next.storeName, business_type: held.next.storeType || held.next.category || 'retail',
          data: next as any, qr_code: storeId ? generateStoreUrl(storeId) : null, barcode: storeId,
        }).select('data').single();
        if (error) throw error;
        remote = data.data as Record<string, any>;
        markStoreInCloud(code);
      }
      const latest = getPendingStoreSync(code);
      // It reached the cloud, so whatever this record said about waiting for an
      // account is out of date.
      if (latest?.awaitingAccount) writePending(code, { ...latest, awaitingAccount: false });
      const localRaw = shopStorage.getItem(`storeflow_${code}`);
      const local = localRaw ? JSON.parse(localRaw) : held.next;
      if (latest && same(latest.next, held.next) && (same(local, held.next) || same(local, held.base))) {
        const accepted = { ...held.next, ...remote } as StoreData;
        // Keep nested local-only credentials too.
        accepted.managerSettings = { ...held.next.managerSettings, ...remote.managerSettings };
        shopStorage.setItem(`storeflow_${code}`, JSON.stringify(accepted));
        shopStorage.removeItem(keyFor(code));
        signal(code, accepted);
      } else if (latest) {
        // The upload succeeded while a newer local edit was being made. Advance
        // only its base, never replace the newer local records.
        writePending(code, { ...latest, base: held.next, state: 'pending', error: undefined });
      }
    } catch (error: any) {
      const latest = getPendingStoreSync(code);
      if (latest) writePending(code, { ...latest, awaitingAccount: false, state: error?.code === '40001' || /another device|conflict/i.test(error?.message || '') ? 'conflict' : 'error', error: error?.message || 'Sync failed. Your records remain saved on this device.' });
    }
  });
}

/** Flush first so an order never commits over unsynced counter sales. */
/**
 * What must be settled before this device may commit to the cloud.
 *
 * Only a real disagreement: the cloud refused a change, or a sale went out
 * and its answer was lost so the same money may already be recorded there.
 * Records that are merely waiting to be sent - the ordinary state of a shop
 * with no cloud account, or one whose signal comes and goes - are not a
 * reason to stop anybody working. A till that refuses to sell until a phone
 * can reach a server is worse than a stock figure that settles a minute late,
 * which is the bargain the laundry's intake has always made.
 */
export async function requireStoreSynced(code: string) {
  await retryStoreSync(code);
  const pending = getPendingStoreSync(code);
  if (pending && (pending.state === 'conflict' || pending.uncertainCheckout)) {
    throw new Error(pending.error || 'Review your saved records before changing this online order.');
  }
}

export async function inspectStoreConflict(code: string) {
  const held = getPendingStoreSync(code);
  if (!held) return null;
  const { supabase } = await import('@/integrations/supabase/client');
  const { data, error } = await supabase.from('stores').select('data').eq('access_code', code).single();
  if (error) throw error;
  return { ...held, remote: data.data };
}

/** Explicit recovery only: retain the full local journal before switching copies. */
export async function adoptReviewedCloudCopy(code: string, reviewed: Awaited<ReturnType<typeof inspectStoreConflict>>): Promise<StoreData> {
  if (!reviewed) throw new Error('Load the comparison first.');
  return new Promise((resolve, reject) => {
    void serializeStoreSync(code, async () => {
      const current = getPendingStoreSync(code);
      if (!current || !same(current.next, reviewed.next)) throw new Error('Local records changed. Review the comparison again.');
      const { supabase } = await import('@/integrations/supabase/client');
      const { data, error } = await supabase.from('stores').select('data').eq('access_code', code).single();
      if (error) throw error;
      if (!same(data.data, reviewed.remote)) throw new Error('Cloud records changed. Review the comparison again.');
      const latest = getPendingStoreSync(code);
      if (!latest || !same(latest.next, reviewed.next)) throw new Error('Local records changed. Review the comparison again.');
      // A quota error aborts recovery: never discard a copy that could not be retained.
      shopStorage.setItem(`storeflow_sync_archive_${code}_${Date.now()}`, JSON.stringify(latest));
      const remote = data.data as unknown as StoreData;
      const accepted = { ...latest.next, ...remote, managerSettings: { ...latest.next.managerSettings, ...remote.managerSettings } };
      shopStorage.setItem(`storeflow_${code}`, JSON.stringify(accepted));
      shopStorage.removeItem(keyFor(code));
      signal(code, accepted);
      resolve(accepted);
    }).catch(reject);
  });
}

/**
 * The other way out of a held sync: this device's records win.
 *
 * The only way out used to be the cloud's copy. That is right when another
 * phone moved on, and exactly wrong for the commonest held sync: a phone that
 * kept the shop for weeks with nobody signed in, whose cloud copy is simply
 * older. The cloud refuses such a phone because it holds no last agreed copy
 * to tell its changes from another phone's - and taking the cloud's copy then
 * threw away every record since. Here the phone's records are sent as changes
 * to the cloud copy exactly as reviewed, so the cloud's own checks (stock
 * never below zero, customers merged by record) still apply; and the cloud's
 * copy is kept on this device first, so nothing is lost either way.
 */
export async function adoptThisDeviceCopy(code: string, reviewed: Awaited<ReturnType<typeof inspectStoreConflict>>): Promise<StoreData> {
  if (!reviewed) throw new Error('Load the comparison first.');
  return new Promise((resolve, reject) => {
    void serializeStoreSync(code, async () => {
      const current = getPendingStoreSync(code);
      if (!current || !same(current.next, reviewed.next)) throw new Error('Local records changed. Review the comparison again.');
      // A sale whose answer was lost may already be counted in the cloud.
      if (current.uncertainCheckout) throw new Error('A sale is still waiting for the cloud to answer. Retry sync first.');
      const { supabase } = await import('@/integrations/supabase/client');
      const { data: row, error } = await supabase.from('stores').select('id, data').eq('access_code', code).single();
      if (error) throw error;
      if (!same(row.data, reviewed.remote)) throw new Error('Cloud records changed. Review the comparison again.');
      // A quota error aborts this: never overwrite a copy that could not be kept.
      shopStorage.setItem(`storeflow_sync_archive_${code}_${Date.now()}`, JSON.stringify({ next: row.data, cloudCopy: true }));
      const { data, error: commitError } = await (supabase as any).rpc('commit_store_snapshot', {
        p_store_id: row.id, p_base: row.data, p_next: cloudSnapshot(current.next), p_reply: 'changes',
      });
      if (commitError) throw commitError;
      const remote = (data?.data || {}) as Record<string, any>;
      const accepted = { ...current.next, ...remote, managerSettings: { ...current.next.managerSettings, ...remote.managerSettings } } as StoreData;
      shopStorage.setItem(`storeflow_${code}`, JSON.stringify(accepted));
      shopStorage.removeItem(keyFor(code));
      markStoreInCloud(code);
      signal(code, accepted);
      resolve(accepted);
    }).catch(reject);
  });
}

export async function refreshStoreFromCloud(code: string): Promise<void> {
  return serializeStoreSync(code, async () => {
    if (getPendingStoreSync(code)) throw new Error('Resolve pending sync before refreshing cloud records.');
    const before = shopStorage.getItem(`storeflow_${code}`);
    if (!before) return;
    const { supabase } = await import('@/integrations/supabase/client');
    const { data, error } = await supabase.from('stores').select('data').eq('access_code', code).single();
    if (error) throw error;
    if (getPendingStoreSync(code) || shopStorage.getItem(`storeflow_${code}`) !== before) throw new Error('Local records changed during refresh. Try again after syncing.');
    const local = JSON.parse(before), remote = data.data as unknown as StoreData;
    const accepted = { ...local, ...remote, managerSettings: { ...local.managerSettings, ...remote.managerSettings } };
    shopStorage.setItem(`storeflow_${code}`, JSON.stringify(accepted));
    signal(code, accepted);
  });
}
