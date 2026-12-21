import { useState, type ReactNode } from 'react';
import { Camera, Flag, X } from 'lucide-react';
import BundlePhotos from './BundlePhotos';
import IntakeCamera from './IntakeCamera';
import ScrollLock from '@/components/ScrollLock';
import { ISSUE_STAGES, ISSUE_TYPES, queueLaundryIssue, type LaundryIssue } from '@/lib/laundry-issues';
import { laundryPhotoId, saveLaundryPhoto } from '@/lib/laundry-photos';
import { dataUrlBytes } from '@/lib/downscale-image';

const input = 'mt-1 w-full rounded-xl border border-border bg-surface-2 p-2.5 text-sm';
const button = 'min-h-10 rounded-xl border border-border px-3 text-sm font-bold';
const primary = button + ' border-primary bg-primary text-primary-foreground disabled:opacity-50';

export interface IssueOrder {
  clientRef: string;
  orderCode: string;
  customerName: string;
  garments: string[];
  noticedAt: LaundryIssue['noticedAt'];
}

export function IssueSheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-background/75 p-3 sm:items-center">
      <ScrollLock />
      <section role="dialog" aria-modal="true" aria-label={title}
        className="max-h-[85vh] w-full max-w-md space-y-3 overflow-y-auto rounded-2xl border border-border bg-card p-4">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-2 font-display text-xl font-black"><Flag aria-hidden="true" className="h-4 w-4 text-primary" />{title}</h3>
          <button type="button" aria-label={'Close ' + title.toLowerCase()} onClick={onClose} className="grid h-10 w-10 place-items-center"><X className="h-4 w-4" /></button>
        </div>
        {children}
      </section>
    </div>
  );
}

export function ReportLaundryIssue({ code, order, actor, onClose }: {
  code: string; order: IssueOrder; actor: string; onClose: () => void;
}) {
  const [id] = useState(() => crypto.randomUUID());
  const [type, setType] = useState<LaundryIssue['type']>('Damage');
  const [noticedAt, setNoticedAt] = useState(order.noticedAt);
  const [garment, setGarment] = useState('');
  const [note, setNote] = useState('');
  const [photo, setPhoto] = useState<{ id: string; dataUrl: string }>();
  const [camera, setCamera] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const save = async () => {
    if (busy || !note.trim()) return;
    setBusy(true);
    setError('');
    try {
      const at = new Date().toISOString();
      if (photo && !await saveLaundryPhoto({
        ...photo, accessCode: code, clientRef: order.clientRef, purpose: 'issue', takenAt: at, bytes: dataUrlBytes(photo.dataUrl),
      })) {
        setError('Could not save the photo. Try again or remove it to save the issue.');
        return;
      }
      await queueLaundryIssue(code, 'create', {
        id, clientRef: order.clientRef, orderCode: order.orderCode, customerName: order.customerName,
        type, noticedAt, garment: garment || undefined, note: note.trim(), photoId: photo?.id, createdAt: at, by: actor,
      });
      onClose();
    } catch { setError('Could not save the issue on this phone. Try again.'); }
    finally { setBusy(false); }
  };

  return (
    <IssueSheet title="Report issue" onClose={() => { if (!busy) onClose(); }}>
      <p className="text-xs text-muted-foreground">{order.orderCode} · {order.customerName}</p>
      <form className="space-y-3" onSubmit={event => { event.preventDefault(); void save(); }}>
        <label className="block text-sm font-bold">Type<select className={input} disabled={busy} value={type} onChange={event => setType(event.target.value as LaundryIssue['type'])}>
          {ISSUE_TYPES.map(value => <option key={value}>{value}</option>)}
        </select></label>
        <label className="block text-sm font-bold">Garment<select className={input} disabled={busy} value={garment} onChange={event => setGarment(event.target.value)}>
          <option value="">Whole order or unknown</option>
          {order.garments.map(value => <option key={value}>{value}</option>)}
        </select></label>
        <label className="block text-sm font-bold">Noticed at<select className={input} disabled={busy} value={noticedAt} onChange={event => setNoticedAt(event.target.value as LaundryIssue['noticedAt'])}>
          {ISSUE_STAGES.map(value => <option key={value}>{value}</option>)}
        </select></label>
        <label className="block text-sm font-bold">What happened?<textarea className={input} rows={2} maxLength={1000} disabled={busy} value={note} onChange={event => setNote(event.target.value)} /></label>
        {photo ? <div className="flex items-center gap-3">
          <img src={photo.dataUrl} alt="Issue photo preview" className="h-14 w-14 rounded-xl object-cover" />
          <button type="button" disabled={busy} className={button} onClick={() => setPhoto(undefined)}>Remove photo</button>
        </div> : <button type="button" disabled={busy} className={button + ' flex w-full items-center justify-center gap-2'} onClick={() => setCamera(true)}>
          <Camera aria-hidden="true" className="h-4 w-4" /> Add photo (optional)
        </button>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <button type="submit" className={primary + ' w-full'} disabled={!note.trim() || busy}>{busy ? 'Saving…' : 'Save issue'}</button>
      </form>
      <IntakeCamera open={camera} onCapture={dataUrl => { setPhoto({ id: laundryPhotoId(), dataUrl }); setCamera(false); }} onClose={() => setCamera(false)} />
    </IssueSheet>
  );
}

function IssueDetails({ issue, code, staff, canManage, pending }: {
  issue: LaundryIssue; code: string; staff: { id: string; name: string }[]; canManage: boolean; pending: boolean;
}) {
  const [edit, setEdit] = useState<'assign' | 'resolve' | null>(null);
  const [assignee, setAssignee] = useState('');
  const [date, setDate] = useState('');
  const [resolution, setResolution] = useState('');
  const [rewashed, setRewashed] = useState('');
  const [reironed, setReironed] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const followUp = [issue.assigneeName, issue.followUp, issue.followUpBy && `set by ${issue.followUpBy}`].filter(Boolean).join(' · ');

  const save = async () => {
    if (saving || !edit || (edit === 'resolve' && !resolution.trim())) return;
    setSaving(true);
    setError('');
    try {
      const next = edit === 'resolve'
        ? { ...issue, resolution: resolution.trim(), rewashed: Number(rewashed), reironed: Number(reironed), resolvedAt: new Date().toISOString(), resolvedBy: 'Owner' }
        : { ...issue, assigneeId: assignee || undefined, assigneeName: staff.find(worker => worker.id === assignee)?.name, followUp: date || undefined };
      await queueLaundryIssue(code, edit, next);
      setEdit(null);
    } catch { setError('Could not save this change on the phone. Try again.'); }
    finally { setSaving(false); }
  };

  return (
    <details className="rounded-xl border border-border bg-surface-2 p-3">
      <summary className="cursor-pointer">
        <span className="font-bold">{issue.type}{issue.garment ? ' · ' + issue.garment : ''}</span>
        <span className="ml-2 text-xs text-muted-foreground">{issue.orderCode} · {issue.customerName}</span>
        {pending && <span className="ml-2 text-xs text-amber-500">Waiting to sync</span>}
      </summary>
      <div className="mt-3 space-y-2 text-sm">
        <p>{issue.note}</p>
        <p className="text-xs text-muted-foreground">{issue.noticedAt} · Reported by {issue.by || 'Shop staff'} · {new Date(issue.createdAt).toLocaleString()}</p>
        {issue.photoId && <BundlePhotos clientRef={issue.clientRef} accessCode={code} purpose="issue" photoId={issue.photoId} canAdd={false} hint={false} />}
        {followUp && <p><b>Follow up</b> · {followUp}</p>}
        {issue.resolvedAt && <p><b>Resolved</b> · {issue.resolution} · {issue.resolvedBy || 'Owner'} · {new Date(issue.resolvedAt).toLocaleString()}</p>}
        {canManage && !issue.resolvedAt && !edit && <div className="flex flex-wrap gap-2">
          <button type="button" className={button} onClick={() => { setAssignee(issue.assigneeId || ''); setDate(issue.followUp || ''); setEdit('assign'); }}>Follow up</button>
          <button type="button" className={primary} onClick={() => { setResolution(''); setRewashed(''); setReironed(''); setEdit('resolve'); }}>Resolve issue</button>
        </div>}
        {edit && <form className="space-y-2" onSubmit={event => { event.preventDefault(); void save(); }}>
          {edit === 'resolve' ? <><label className="block">What resolved it?<textarea className={input} value={resolution} onChange={event => setResolution(event.target.value)} maxLength={1000} disabled={saving} /></label>
            <fieldset disabled={saving} className="space-y-2">
              <legend className="font-bold">Was any work repeated?</legend>
              <div className="grid grid-cols-2 gap-2">
                <label>Rewashed<input type="number" inputMode="numeric" min="0" max="999999" step="1" placeholder="0 pieces" className={input} value={rewashed} onChange={event => setRewashed(event.target.value)} /></label>
                <label>Re-ironed<input type="number" inputMode="numeric" min="0" max="999999" step="1" placeholder="0 pieces" className={input} value={reironed} onChange={event => setReironed(event.target.value)} /></label>
              </div>
            </fieldset></> : <>
            <label className="block">Assigned to<select className={input} value={assignee} onChange={event => setAssignee(event.target.value)} disabled={saving}>
              <option value="">Unassigned</option>
              {staff.map(worker => <option key={worker.id} value={worker.id}>{worker.name}</option>)}
            </select></label>
            <label className="block">Follow-up date<input type="date" className={input} value={date} onChange={event => setDate(event.target.value)} disabled={saving} /></label>
          </>}
          <div className="flex gap-2">
            <button type="button" className={button} onClick={() => setEdit(null)} disabled={saving}>Cancel</button>
            <button type="submit" className={primary} disabled={saving || (edit === 'resolve' && !resolution.trim())}>{edit === 'resolve' ? 'Save resolution' : 'Save follow-up'}</button>
          </div>
        </form>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
      </div>
    </details>
  );
}

export function LaundryIssuesList({ code, issues, pendingIds, syncError, staff, canManage, onClose }: {
  code: string; issues: LaundryIssue[]; pendingIds: Set<string>; syncError?: string;
  staff: { id: string; name: string }[]; canManage: boolean; onClose: () => void;
}) {
  const [resolved, setResolved] = useState(false);
  const filtered = issues.filter(issue => Boolean(issue.resolvedAt) === resolved)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return (
    <IssueSheet title="Issues" onClose={onClose}>
      <div className="grid grid-cols-2 gap-2" role="group" aria-label="Issue status">
        <button type="button" aria-pressed={!resolved} className={resolved ? button : primary} onClick={() => setResolved(false)}>Open</button>
        <button type="button" aria-pressed={resolved} className={resolved ? primary : button} onClick={() => setResolved(true)}>Resolved</button>
      </div>
      {syncError && pendingIds.size > 0 && <p role="status" className="text-xs text-amber-500">Some issue changes are saved only on this phone.</p>}
      {!filtered.length && <p className="py-3 text-center text-sm text-muted-foreground">{resolved ? 'No resolved issues.' : 'No open issues.'}</p>}
      {filtered.map(issue => <IssueDetails key={issue.id} issue={issue} code={code} staff={staff} canManage={canManage} pending={pendingIds.has(issue.id)} />)}
    </IssueSheet>
  );
}
