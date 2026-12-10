import { supabase } from '@/integrations/supabase/client';
import { laundryEvidenceCredentials } from '@/lib/laundry-evidence-access';
import { getPendingLaundryPhotos, setLaundryPhotoBackup, type LaundryPhoto, type LaundryPhotoPurpose } from '@/lib/laundry-photos';

export interface BackedUpPhoto {
  id: string;
  purpose: LaundryPhotoPurpose;
  takenAt: string;
  url: string | null;
  canDelete: boolean;
}
type PhotoReply = { ok: true; photos?: BackedUpPhoto[]; deleted?: string[] } | { ok: false; error: string };

async function evidenceRequest(code: string, fields: object): Promise<PhotoReply> {
  const credentials = laundryEvidenceCredentials(code);
  if (!credentials) return { ok: false, error: 'not_allowed' };
  try {
    const result = await supabase.functions.invoke('laundry-order-photos', { body: { ...credentials, ...fields } });
    return result.error || !result.data ? { ok: false, error: 'service_unavailable' } : result.data;
  } catch { return { ok: false, error: 'service_unavailable' }; }
}

export function listBackedUpPhotos(code: string, clientRef: string, purpose?: LaundryPhotoPurpose, id?: string) {
  return evidenceRequest(code, { action: 'list', clientRef, purpose, id });
}

const running = new Map<string, Promise<void>>();
const retryAt = new Map<string, number>();
const permanent = new Set(['invalid_photo', 'photo_too_large', 'photo_limit']);

export async function syncLaundryPhotoBatch(
  rows: LaundryPhoto[],
  request: (fields: object) => Promise<PhotoReply>,
  mark: typeof setLaundryPhotoBackup,
): Promise<boolean> {
  for (const photo of rows) {
    const removing = photo.backup === 'delete';
    const result = await request({
      clientRef: photo.clientRef, id: photo.id, takenAt: photo.takenAt, purpose: photo.purpose || 'intake',
      action: removing ? 'delete' : 'upload',
      ...(removing ? {} : { jpeg: photo.dataUrl.split(',')[1] }),
    });
    if (result.ok === true) await mark(photo, removing ? null : 'backed_up');
    else if (removing && ['deleted', 'unknown_photo', 'order_waiting'].includes(result.error)) await mark(photo, null);
    else if (result.error === 'deleted') await mark(photo, null);
    else if (result.error === 'not_allowed' || result.error === 'service_unavailable') return false;
    else if (permanent.has(result.error)) await mark(photo, 'failed');
  }
  return true;
}

export function syncPendingLaundryPhotos(code: string, retry = false): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.onLine) return Promise.resolve();
  if (retry) retryAt.delete(code);
  if ((retryAt.get(code) || 0) > Date.now()) return Promise.resolve();
  const active = running.get(code);
  if (active) return active;
  const task = (async () => {
    const photos = await getPendingLaundryPhotos(code);
    const ok = await syncLaundryPhotoBatch(photos, fields => evidenceRequest(code, fields), setLaundryPhotoBackup);
    if (!ok) retryAt.set(code, Date.now() + 60_000);
  })().finally(() => running.delete(code));
  running.set(code, task);
  return task;
}
