import { useEffect } from 'react';
import type { StoreData } from '@/types/store';
import { clearLaundrySyncWait, LAUNDRY_LOCAL_CHANGED_EVENT, syncPendingLaundryRecords } from '@/lib/laundry-offline';
import { syncLaundryIssues } from '@/lib/laundry-issues';
import { syncPendingLaundryPhotos } from '@/lib/laundry-photo-backup';
import { LAUNDRY_PHOTO_QUEUED } from '@/lib/laundry-photos';
import { askForBackgroundSend } from '@/lib/laundry-outbox';
import { isWorkerCode } from '@/lib/staff-session';

interface Props {
  store: StoreData;
}

/**
 * Invisible local-first sync worker for laundry stores.
 * Records are already safe in localStorage before this runs. This component
 * only mirrors pending records to Supabase when connectivity is available.
 *
 * It asks often - on every edit, every 30 seconds, on coming back online - and
 * laundry-offline decides whether a request actually goes. That is where the
 * waiting after a failure lives, so asking here costs nothing while the cloud
 * is refusing.
 */
export default function LaundrySyncAgent({ store }: Props) {
  useEffect(() => {
    const accessCode = String(store.accessCode || '').trim();
    const type = String((store as any).businessType || store.storeType || '').toLowerCase();
    if (!accessCode || type !== 'laundry') return;

    let active = true;
    const sync = () => {
      if (!active) return;
      void syncPendingLaundryRecords(accessCode).then(() => {
        if (!active) return;
        return Promise.allSettled([syncLaundryIssues(accessCode), syncPendingLaundryPhotos(accessCode)]);
      }).catch(error => {
        console.warn('[Laundry Sync] Background sync failed; local records are safe.', error);
      });
    };

    sync();
    const onOnline = () => {
      clearLaundrySyncWait(accessCode);
      sync();
      void syncPendingLaundryPhotos(accessCode, true).catch(() => {});
    };
    const onLocalChange = () => sync();
    /*
     * The app is being put away - the ticket shared on WhatsApp, the phone
     * locked, the app closed. A job still on its way would wait until the app
     * was opened again, so the phone is asked to send it from the background.
     */
    const onPutAway = (event: Event) => {
      if (!isWorkerCode(accessCode)) return;
      if (event.type === 'pagehide' || document.visibilityState === 'hidden') void askForBackgroundSend();
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onPutAway);
    window.addEventListener('pagehide', onPutAway);
    window.addEventListener(LAUNDRY_LOCAL_CHANGED_EVENT, onLocalChange);
    window.addEventListener(LAUNDRY_PHOTO_QUEUED, onLocalChange);
    const interval = window.setInterval(sync, 30_000);

    return () => {
      active = false;
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onPutAway);
      window.removeEventListener('pagehide', onPutAway);
      window.removeEventListener(LAUNDRY_LOCAL_CHANGED_EVENT, onLocalChange);
      window.removeEventListener(LAUNDRY_PHOTO_QUEUED, onLocalChange);
      window.clearInterval(interval);
    };
  }, [store.accessCode, store.storeType, (store as any).businessType]);

  return null;
}