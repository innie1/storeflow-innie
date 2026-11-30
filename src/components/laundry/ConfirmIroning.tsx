import { useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import type { StaffMember, StoreData } from '@/types/store';
import { confirmIroning, ironingRemaining, type IroningBundle } from '@/lib/ready-ironing';
import { saveStoreDurably } from '@/lib/store-data';
import { showToast } from '@/components/Toast';
import ScrollLock from '@/components/ScrollLock';

export default function ConfirmIroning({ store, worker, bundle, canAssign = false, onUpdate, onClose }: {
  store: StoreData;
  worker: StaffMember;
  bundle: IroningBundle;
  canAssign?: boolean;
  onUpdate: (store: StoreData) => void;
  onClose: () => void;
}) {
  const [split, setSplit] = useState(false);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const remaining = ironingRemaining(store, bundle);
  const items = remaining.map(item => ({
    ...item,
    quantity: split ? Number(counts[item.garmentType] || 0) : item.quantity,
  }));
  const count = items.reduce((sum, item) => sum + item.quantity, 0);

  const save = async () => {
    if (inFlight.current) return;
    const next = confirmIroning(store, worker, bundle, items);
    if (next === store) {
      showToast('Check the piece counts and try again.', 'error');
      return;
    }
    inFlight.current = true;
    setSaving(true);
    try {
      await saveStoreDurably(next);
      onUpdate(next);
      showToast(`${count} ${count === 1 ? 'piece' : 'pieces'} recorded for ${worker.name}`);
      onClose();
    } catch {
      showToast('The ironing confirmation could not be saved on this phone.', 'error');
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-background/80 p-3 sm:items-center">
      <ScrollLock />
      <section role="dialog" aria-modal="true" aria-label={canAssign ? 'Confirm who ironed' : 'Finished ironing'} className="max-h-[90dvh] w-full max-w-md space-y-3 overflow-y-auto rounded-2xl border border-border bg-card p-4">
        <header className="flex items-start justify-between gap-3">
          <div>
            <h3 className="font-display text-lg font-bold">{canAssign ? `Confirm ironing for ${worker.name}` : 'Finished ironing'}</h3>
            <p className="text-sm text-muted-foreground">{bundle.tagCode} · {bundle.customerName}</p>
          </div>
          <button type="button" disabled={saving} onClick={onClose} aria-label="Close ironing confirmation" className="grid h-10 w-10 shrink-0 place-items-center"><X className="h-5 w-5" /></button>
        </header>
        {remaining.length === 0 ? <p className="text-sm text-muted-foreground">There are no pieces left to confirm.</p> : (
          <>
            <div className="divide-y divide-border">
              {remaining.map(item => (
                <label key={item.garmentType} className="flex min-h-12 items-center justify-between gap-2 text-sm">
                  <span>{item.garmentType} · {item.quantity} available</span>
                  {split && <input type="number" min={0} max={item.quantity} step={1} inputMode="numeric" value={counts[item.garmentType] || ''} onChange={event => setCounts(values => ({ ...values, [item.garmentType]: event.target.value }))} aria-label={`Pieces of ${item.garmentType} ironed`} className="w-20 rounded-lg border border-border bg-background p-2" />}
                </label>
              ))}
            </div>
            <button type="button" aria-pressed={split} onClick={() => setSplit(value => !value)} className="min-h-10 text-sm font-semibold text-primary">{split ? 'Use all available pieces' : 'Choose some pieces'}</button>
            <button type="button" disabled={saving || count <= 0} onClick={() => void save()} className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-primary font-bold text-primary-foreground disabled:opacity-50">
              <Check className="h-4 w-4" /> {saving ? 'Saving…' : `Confirm ${count} ${count === 1 ? 'piece' : 'pieces'}`}
            </button>
          </>
        )}
      </section>
    </div>
  );
}
