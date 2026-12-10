import { useEffect, useState } from 'react';
import { Camera, Cloud, Check, Share2, Trash2, X } from 'lucide-react';
import IntakeCamera from '@/components/laundry/IntakeCamera';
import { dataUrlBytes } from '@/lib/downscale-image';
import { listBackedUpPhotos, syncPendingLaundryPhotos, type BackedUpPhoto } from '@/lib/laundry-photo-backup';
import {
  getLaundryPhotos, laundryPhotoId, saveLaundryPhoto, queueLaundryPhotoDeletion, restoreLaundryPhoto,
  setLaundryPhotoBackup, LAUNDRY_PHOTOS_CHANGED, MAX_PHOTOS_PER_BUNDLE, type LaundryPhoto, type LaundryPhotoPurpose,
} from '@/lib/laundry-photos';

interface Props {
  clientRef: string;
  accessCode: string;
  canAdd?: boolean;
  hint?: boolean;
  onCountChange?: (count: number) => void;
  purpose?: LaundryPhotoPurpose;
  photoId?: string;
}

async function sharePhoto(photo: LaundryPhoto, label: string) {
  try {
    const blob = await (await fetch(photo.dataUrl)).blob();
    const file = new File([blob], (label || 'bundle') + '.jpg', { type: 'image/jpeg' });
    if (navigator.share && navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: label });
      return 'shared';
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return 'downloaded';
  } catch { return 'failed'; }
}

const blobUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const file = new FileReader();
  file.onload = () => resolve(String(file.result));
  file.onerror = () => reject(file.error);
  file.readAsDataURL(blob);
});

export default function BundlePhotos({ clientRef, accessCode, canAdd = true, hint = true, onCountChange,
  purpose, photoId }: Props) {
  const [rows, setRows] = useState<LaundryPhoto[]>([]);
  const [remote, setRemote] = useState<{ scope: string; photos: BackedUpPhoto[] }>();
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [viewing, setViewing] = useState<LaundryPhoto | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshIndex, refreshGallery] = useState(0);
  const draft = clientRef.startsWith('draft_');
  const kind = purpose || 'intake';
  const scope = [accessCode.trim().toUpperCase(), clientRef, purpose, photoId].join('|');
  const localRows = rows.filter(photo => photo.accessCode.trim().toUpperCase() === accessCode.trim().toUpperCase() && photo.clientRef === clientRef);
  const photos = localRows.filter(photo => photo.backup !== 'delete');
  const visiblePhoto = viewing?.accessCode.trim().toUpperCase() === accessCode.trim().toUpperCase() && viewing.clientRef === clientRef
    ? viewing : null;

  useEffect(() => {
    let active = true;
    const refresh = () => {
      void getLaundryPhotos(clientRef, accessCode, true).then(cached => {
        if (!active) return;
        const selected = cached.filter(photo => (!purpose || (photo.purpose || 'intake') === purpose) && (!photoId || photo.id === photoId));
        setRows(selected);
        onCountChange?.(selected.filter(photo => photo.backup !== 'delete').length);
      });
    };
    const changed = (event: Event) => {
      if ((event as CustomEvent<string>).detail === clientRef) refresh();
    };
    refresh();
    window.addEventListener(LAUNDRY_PHOTOS_CHANGED, changed);
    return () => { active = false; window.removeEventListener(LAUNDRY_PHOTOS_CHANGED, changed); };
  }, [clientRef, accessCode, purpose, photoId, onCountChange]);

  useEffect(() => {
    if (!galleryOpen || draft) return;
    let active = true;
    const load = async () => {
      const result = await listBackedUpPhotos(accessCode, clientRef, purpose, photoId);
      if (!active) return;
      if (result.ok === false) {
        if (result.error !== 'order_waiting') setNote('Could not load backups right now.');
        setRemote(undefined);
        return;
      }
      const available = result.photos || [];
      setRemote({ scope, photos: available });
      const cached = await getLaundryPhotos(clientRef, accessCode);
      if (!active) return;
      const removed = new Set(result.deleted || []);
      for (const photo of cached) {
        if (removed.has(photo.id)) await setLaundryPhotoBackup(photo, null);
      }
    };
    if (navigator.onLine) void load();
    window.addEventListener('online', load);
    return () => { active = false; window.removeEventListener('online', load); };
  }, [accessCode, clientRef, draft, galleryOpen, photoId, purpose, refreshIndex, scope]);

  const add = async (dataUrl: string) => {
    const saved = await saveLaundryPhoto({
      id: laundryPhotoId(), clientRef, accessCode, dataUrl, purpose: kind,
      takenAt: new Date().toISOString(), bytes: dataUrlBytes(dataUrl),
    });
    if (!saved) { setNote('That photo could not be saved on this phone.'); return; }
    setNote(null);
    setCameraOpen(false);
  };

  const openRemote = async (item: BackedUpPhoto) => {
    if (!item.url) { setNote('This photo could not be opened. Refresh the gallery and try again.'); return; }
    setBusy(true);
    try {
      const response = await fetch(item.url);
      if (!response.ok) throw new Error('Photo unavailable');
      const blob = await response.blob();
      if (blob.size > 786432) throw new Error('Invalid photo');
      const photo: LaundryPhoto = { ...item, clientRef, accessCode, dataUrl: await blobUrl(blob), bytes: blob.size, backup: 'backed_up' };
      if (await restoreLaundryPhoto(photo)) {
        const cached = await getLaundryPhotos(clientRef, accessCode, true);
        setRows(cached.filter(row => (!purpose || (row.purpose || 'intake') === purpose) && (!photoId || row.id === photoId)));
      }
      setViewing(photo);
    } catch {
      setNote('Could not download this photo. Refresh the gallery and try again.');
    } finally { setBusy(false); }
  };

  const remove = async (photo: LaundryPhoto) => {
    if (!await queueLaundryPhotoDeletion(photo)) {
      setNote('Could not save the deletion. Try again.');
      return;
    }
    setConfirmDelete(false);
    setViewing(null);
  };

  const displayedRemote = (remote?.scope === scope ? remote.photos : []).filter(item => !localRows.some(photo => photo.id === item.id));
  const full = photos.filter(photo => (photo.purpose || 'intake') === kind).length
    + displayedRemote.filter(photo => photo.purpose === kind).length >= MAX_PHOTOS_PER_BUNDLE;
  const label = purpose === 'issue' ? 'View issue photo' : purpose === 'delivery' ? 'Delivery photos' : 'Photos';
  const localThumb = (photo: LaundryPhoto) => (
    <div key={photo.id} className="shrink-0 space-y-1">
      <button type="button" onClick={() => setViewing(photo)} className="h-14 w-14 overflow-hidden rounded-xl border border-border">
        <img src={photo.dataUrl} alt="Order photo" className="h-full w-full object-cover" />
      </button>
      {!draft && <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
        {photo.backup === 'backed_up' ? <><Check className="h-3 w-3 text-emerald-500" />Backed up</>
          : <><Cloud className="h-3 w-3" />{photo.backup === 'failed' ? 'Backup needs retry' : 'Waiting to sync'}</>}
      </span>}
    </div>
  );

  return (
    <div className="space-y-2">
      <div className="flex items-start gap-2 overflow-x-auto">
        {photos.slice(0, 4).map(localThumb)}
        {canAdd && !full && purpose !== 'issue' && (
          <button type="button" onClick={() => setCameraOpen(true)} className="flex h-14 w-14 shrink-0 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-border text-muted-foreground">
            <Camera className="h-4 w-4" /><span className="text-[9px] font-bold">{purpose === 'delivery' ? 'Proof' : 'Photo'}</span>
            {purpose === 'delivery' && <span className="sr-only"> of delivery</span>}
          </button>
        )}
        {!draft && <button type="button" className="h-14 shrink-0 rounded-xl border border-border px-2 text-xs font-bold" onClick={() => { setNote(null); setGalleryOpen(true); }}>{label}</button>}
      </div>
      {draft && photos.length === 0 && canAdd && hint && <p className="text-[10px] text-muted-foreground">Take a photo of the clothes. It backs up after the order is saved.</p>}
      {!galleryOpen && !viewing && note && <p role="status" className="text-xs text-muted-foreground">{note}</p>}

      <IntakeCamera open={cameraOpen} onCapture={add} onClose={() => setCameraOpen(false)} />

      {galleryOpen && <div className="fixed inset-0 z-[90] flex items-end justify-center bg-black/65 p-3 sm:items-center">
        <section role="dialog" aria-modal="true" aria-label={label} className="w-full max-w-sm space-y-4 rounded-2xl border border-border bg-card p-4">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-lg font-black">{label}</h3>
            <button type="button" aria-label="Close photos" onClick={() => { setGalleryOpen(false); setNote(null); }} className="grid h-10 w-10 place-items-center"><X className="h-4 w-4" /></button>
          </div>
          <div className="flex flex-wrap gap-3">
            {photos.map(localThumb)}
            {displayedRemote.map(photo => (
              <button type="button" key={photo.id} disabled={busy} className="space-y-1 text-left text-xs text-muted-foreground" onClick={() => void openRemote(photo)}>
                {photo.url ? <img loading="lazy" src={photo.url} alt="Backed-up order photo" className="h-14 w-14 rounded-xl object-cover" /> : <Cloud className="h-8 w-8" />}
                <span className="block">Backed up</span>
              </button>
            ))}
          </div>
          {!photos.length && !displayedRemote.length && <p className="text-sm text-muted-foreground">No photos available on this phone.</p>}
          {note && <p role="status" className="text-sm text-muted-foreground">{note}</p>}
          <button type="button" className="min-h-10 w-full rounded-lg border border-border text-sm font-bold" onClick={() => {
            setNote(null);
            refreshGallery(index => index + 1);
            void syncPendingLaundryPhotos(accessCode, true).catch(() => {});
          }}>Refresh backups</button>
        </section>
      </div>}

      {visiblePhoto && <div className="fixed inset-0 z-[95] flex flex-col bg-black/95" role="dialog" aria-modal="true" aria-label="Order photo">
        <div className="flex justify-end p-3">
          <button type="button" aria-label="Close photo" onClick={() => setViewing(null)} className="grid h-10 w-10 place-items-center rounded-xl bg-white/10"><X className="h-4 w-4" /></button>
        </div>
        <div className="flex min-h-0 flex-1 items-center justify-center p-4">
          <img src={visiblePhoto.dataUrl} alt="Order photo" className="max-h-full max-w-full rounded-xl object-contain" />
        </div>
        {note && <p role="status" className="text-center text-xs text-white">{note}</p>}
        <div className="flex justify-center gap-3 p-5">
          <button type="button" onClick={async () => {
            const result = await sharePhoto(visiblePhoto, clientRef);
            if (result === 'downloaded') setNote('Saved to your downloads.');
            if (result === 'failed') setNote('This phone could not share that photo.');
          }} className="flex items-center gap-2 rounded-xl bg-primary px-4 py-3 font-bold text-primary-foreground"><Share2 className="h-4 w-4" /> Share</button>
          {visiblePhoto.backup === 'failed' && <button type="button" className="rounded-xl border border-border px-4 py-3" onClick={async () => {
            if (await setLaundryPhotoBackup(visiblePhoto, 'waiting')) {
              setViewing(null);
              void syncPendingLaundryPhotos(accessCode, true).catch(() => {});
            }
          }}>Retry backup</button>}
          {visiblePhoto.canDelete !== false && <button type="button" onClick={() => setConfirmDelete(true)} className="flex items-center gap-2 rounded-xl bg-white/10 px-4 py-3 text-white"><Trash2 className="h-4 w-4" /> Delete</button>}
        </div>
      </div>}

      {confirmDelete && visiblePhoto && <div className="fixed inset-0 z-[96] flex items-center justify-center bg-background/90 p-4" role="dialog" aria-modal="true" aria-label="Delete photo">
        <div className="w-full max-w-xs space-y-3 rounded-2xl border border-border bg-card p-5">
          <h3 className="font-display font-black">Delete this photo?</h3>
          <p className="text-xs text-muted-foreground">{draft ? 'This removes the photo from this phone.' : 'This removes the photo from the order and its backup when connected.'}</p>
          <div className="flex gap-2">
            <button type="button" onClick={() => void remove(visiblePhoto)} className="h-10 flex-1 rounded-xl bg-destructive font-bold text-destructive-foreground">Delete</button>
            <button type="button" onClick={() => setConfirmDelete(false)} className="h-10 flex-1 rounded-xl border border-border font-bold">Keep it</button>
          </div>
        </div>
      </div>}
    </div>
  );
}
