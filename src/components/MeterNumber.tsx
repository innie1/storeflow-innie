import { useState } from 'react';
import type { StoreData } from '@/types/store';
import { utilityKey } from '@/lib/cost-estimator';
import { isWorkerCopy } from '@/lib/staff-session';

/**
 * The shop's meter number, beside a light buy, ready to copy when buying the
 * token. The owner adds or changes it here; workers' phones only show it.
 */
export default function MeterNumber({ store, category, note, onUpdate }: {
  store: StoreData; category: string; note: string; onUpdate?: (store: StoreData) => void;
}) {
  const saved = String(store.profile?.meterNumber || '');
  const canEdit = !isWorkerCopy(store) && !!onUpdate;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(saved);
  const [copied, setCopied] = useState(false);
  if (category !== 'Utilities' || ['fuel', 'water'].includes(utilityKey({ note }))) return null;
  if (!saved && !canEdit) return null;

  const save = () => {
    const number = value.replace(/\s+/g, ' ').trim();
    onUpdate?.({ ...store, profile: { ...(store.profile || {}), meterNumber: number || undefined } as StoreData['profile'] });
    setEditing(false);
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(saved.replace(/\s/g, '')); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* shown on screen to copy by hand */ }
  };

  if (editing || !saved) {
    return (
      <div className="rounded-lg border border-border bg-surface-2 p-2.5">
        <label className="block">
          <span className="text-xs text-muted-foreground">Meter number</span>
          <input value={value} inputMode="numeric" maxLength={30} onChange={event => setValue(event.target.value)} placeholder="e.g. 0123 4567 8901"
            className="mt-1 w-full h-10 rounded-lg border border-border bg-card px-2 text-base" />
        </label>
        <button type="button" onClick={save} className="mt-2 h-9 px-3 rounded-lg bg-primary text-primary-foreground text-sm font-bold">Save meter number</button>
      </div>
    );
  }
  return (
    <div className="rounded-lg border border-border bg-surface-2 p-2.5 flex items-center justify-between gap-2">
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">Meter number</p>
        <p className="font-bold tabular-nums tracking-wide break-all select-all">{saved}</p>
      </div>
      <div className="flex gap-1.5 shrink-0">
        <button type="button" onClick={copy} className="h-9 px-3 rounded-lg bg-primary text-primary-foreground text-sm font-bold">{copied ? 'Copied' : 'Copy'}</button>
        {canEdit && <button type="button" onClick={() => { setValue(saved); setEditing(true); }} className="h-9 px-3 rounded-lg border border-border text-sm font-bold">Change</button>}
      </div>
    </div>
  );
}
