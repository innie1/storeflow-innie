/** Full JPEGs stay in IndexedDB while a backup is waiting to upload. */
const DB_NAME = 'storeflow_laundry_photos';
const DB_VERSION = 2;
const STORE_NAME = 'photos';
const BY_BACKUP = 'byShopBackup';

export const LAUNDRY_PHOTOS_CHANGED = 'storeflow:laundry-photos-changed';
export const LAUNDRY_PHOTO_QUEUED = 'storeflow:laundry-photo-queued';
export type LaundryPhotoPurpose = 'intake' | 'issue' | 'delivery';
export type LaundryPhotoBackup = 'waiting' | 'backed_up' | 'delete' | 'failed';

export interface LaundryPhoto {
  id: string;
  clientRef: string;
  accessCode: string;
  dataUrl: string;
  takenAt: string;
  bytes: number;
  purpose?: LaundryPhotoPurpose;
  backup?: LaundryPhotoBackup;
  canDelete?: boolean;
}

const shopKey = (code: string) => code.trim().toUpperCase();
const emit = (name: string, photo: LaundryPhoto) => {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(name, { detail: photo.clientRef }));
};

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
    request.onupgradeneeded = (event) => {
      const db = request.result;
      const store = db.objectStoreNames.contains(STORE_NAME)
        ? request.transaction!.objectStore(STORE_NAME) : db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      if (!store.indexNames.contains('clientRef')) store.createIndex('clientRef', 'clientRef');
      if (!store.indexNames.contains(BY_BACKUP)) store.createIndex(BY_BACKUP, ['accessCode', 'backup']);
      if (event.oldVersion === 1) {
        const cursor = store.openCursor();
        cursor.onsuccess = () => {
          const row = cursor.result;
          if (!row) return;
          const photo = row.value as LaundryPhoto;
          row.update({ ...photo, accessCode: shopKey(photo.accessCode || ''), purpose: 'intake', backup: 'waiting' });
          row.continue();
        };
      }
    };
  });
}

async function readPhotos(index?: string, key?: IDBValidKey): Promise<LaundryPhoto[]> {
  try {
    const db = await openDB();
    try {
      return await new Promise<LaundryPhoto[]>((resolve, reject) => {
        const store = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME);
        const request = (index ? store.index(index) : store).getAll(key);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  } catch { return []; }
}

async function writePhoto(update: (store: IDBObjectStore) => void): Promise<boolean> {
  try {
    const db = await openDB();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        update(tx.objectStore(STORE_NAME));
      });
    } finally { db.close(); }
    return true;
  } catch { return false; }
}

export function laundryPhotoId(): string {
  return 'ph_' + crypto.randomUUID();
}

export async function saveLaundryPhoto(photo: LaundryPhoto): Promise<boolean> {
  const next = { ...photo, accessCode: shopKey(photo.accessCode), purpose: photo.purpose || 'intake', backup: photo.backup || 'waiting' } as LaundryPhoto;
  const ok = await writePhoto(store => store.put(next));
  if (ok) {
    emit(LAUNDRY_PHOTOS_CHANGED, next);
    if (next.backup === 'waiting' && !next.clientRef.startsWith('draft_')) emit(LAUNDRY_PHOTO_QUEUED, next);
  }
  return ok;
}

/** A finished upload must not overwrite a delete queued while it was running. */
export async function setLaundryPhotoBackup(photo: LaundryPhoto, backup: LaundryPhotoBackup | null): Promise<boolean> {
  const ok = await writePhoto(store => {
    const request = store.get(photo.id);
    request.onsuccess = () => {
      const current = request.result as LaundryPhoto | undefined;
      if (!current || current.backup !== photo.backup || current.clientRef !== photo.clientRef || current.accessCode !== shopKey(photo.accessCode)) return;
      if (backup === null) store.delete(photo.id);
      else store.put({ ...current, backup });
    };
  });
  if (ok) emit(LAUNDRY_PHOTOS_CHANGED, photo);
  return ok;
}

export async function getLaundryPhotos(clientRef: string, accessCode?: string, includeDeleted = false): Promise<LaundryPhoto[]> {
  if (!clientRef) return [];
  const photos = await readPhotos('clientRef', clientRef);
  return photos.filter(photo => (includeDeleted || photo.backup !== 'delete') && (!accessCode || photo.accessCode === shopKey(accessCode)))
    .sort((a, b) => a.takenAt.localeCompare(b.takenAt));
}

export async function getPendingLaundryPhotos(code: string): Promise<LaundryPhoto[]> {
  const key = shopKey(code);
  const [waiting, removals] = await Promise.all([
    readPhotos(BY_BACKUP, [key, 'waiting']),
    readPhotos(BY_BACKUP, [key, 'delete']),
  ]);
  return [...removals, ...waiting.filter(photo => !photo.clientRef.startsWith('draft_'))];
}

export async function queueLaundryPhotoDeletion(photo: LaundryPhoto): Promise<boolean> {
  const draft = photo.clientRef.startsWith('draft_');
  const ok = await setLaundryPhotoBackup(photo, draft ? null : 'delete');
  if (ok && !draft) emit(LAUNDRY_PHOTO_QUEUED, photo);
  return ok;
}

export async function restoreLaundryPhoto(photo: LaundryPhoto): Promise<boolean> {
  return writePhoto(store => {
    const request = store.get(photo.id);
    request.onsuccess = () => {
      if (!request.result) store.add({ ...photo, accessCode: shopKey(photo.accessCode), backup: 'backed_up' });
    };
  });
}

export async function laundryPhotoUsage(): Promise<{ photos: number; bytes: number }> {
  const photos = (await readPhotos()).filter(photo => photo.backup !== 'delete');
  return { photos: photos.length, bytes: photos.reduce((sum, photo) => sum + (Number(photo.bytes) || 0), 0) };
}

export const MAX_PHOTOS_PER_BUNDLE = 4;

export async function reassignLaundryPhotos(fromRef: string, toRef: string, accessCode?: string): Promise<number> {
  if (!fromRef || !toRef || fromRef === toRef) return 0;
  const rows = await getLaundryPhotos(fromRef, accessCode);
  let moved = 0;
  for (const photo of rows) if (await saveLaundryPhoto({ ...photo, clientRef: toRef })) moved += 1;
  return moved;
}
