import { useState } from 'react';
import type { StoreData } from '@/types/store';
import type { DecoratedRecord } from '@/lib/laundry-records';
import { changeLaundryService, updateLaundryOrderStage } from '@/lib/laundry-offline';
import { takeBackLaundry } from '@/lib/laundry-money';
import { BUNDLE_REPLACED_EVENT, bundleGarments } from '@/lib/laundry-service-change';
import { currentActor } from '@/lib/current-actor';
import { saveStore } from '@/lib/store-data';
import { showToast } from '@/components/Toast';

const money = (value: number) => `₦${Math.round(value).toLocaleString()}`;

/**
 * The customer came back for the clothes before the work was done. The bundle
 * goes to what the shop keeps for work done (often nothing), anything paid over
 * that is given back, and the clothes are handed over. The job stays in the
 * records with the reason, and the owner is told.
 */
export default function TakeBackSheet({ store, record, onUpdate, onClose }: { store: StoreData; record: DecoratedRecord; onUpdate: (store: StoreData) => void; onClose: () => void }) {
  const paid = Math.max(0, record.total - record.balance);
  const [keepText, setKeepText] = useState('');
  const [from, setFrom] = useState<'cash' | 'bank'>('cash');
  const [saving, setSaving] = useState(false);
  const keep = Math.min(record.total, Math.max(0, Number(keepText.replace(/[^\d.]/g, '')) || 0));
  const refund = Math.max(0, paid - keep);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    const m = record.order?.service_metadata || {};
    const changed = await changeLaundryService(String(store.accessCode || ''), record.clientRef, {
      serviceId: String(m.service_id || ''),
      serviceName: record.serviceName.split(' · ')[0],
      pricing: String(m.pricing || 'fixed'),
      billingQuantity: Number(m.billing_quantity) || 1,
      total: keep,
      garments: bundleGarments(record.order),
      reason: 'Customer took it back',
    });
    if (changed.error) { setSaving(false); showToast(changed.error, 'error'); return; }
    const actor = currentActor();
    const next = takeBackLaundry(store, { clientRef: record.clientRef, tagCode: record.tagCode, serviceName: record.serviceName.split(' · ')[0], keep, refundFrom: from, by: actor });
    saveStore(next); onUpdate(next);
    if (changed.order) window.dispatchEvent(new CustomEvent(BUNDLE_REPLACED_EVENT, { detail: { order: changed.order } }));
    await updateLaundryOrderStage(store.accessCode, changed.order || record.order, 'collected');
    setSaving(false);
    showToast(refund > 0 ? `${record.tagCode} handed back. Give ${money(refund)} back.` : `${record.tagCode} handed back`, 'success');
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[90] bg-background/90 backdrop-blur-sm flex items-end sm:items-center justify-center p-4" onClick={onClose} role="dialog" aria-label="Customer took it back">
      <div className="w-full sm:max-w-sm rounded-3xl bg-card border border-border p-5 space-y-3 text-left" onClick={event => event.stopPropagation()}>
        <div>
          <p className="text-[10px] uppercase font-black tracking-wider text-primary">{record.tagCode} · {record.customerName}</p>
          <h3 className="font-display font-black text-lg leading-tight mt-0.5">Customer took it back</h3>
          <p className="text-[11px] text-muted-foreground mt-0.5">Price {money(record.total)} · paid {money(paid)}</p>
        </div>
        <label className="block text-xs font-bold">Keep for work already done
          <input inputMode="numeric" value={keepText} onChange={event => setKeepText(event.target.value)} placeholder="₦0" aria-label="Keep for work already done"
            className="mt-1 w-full h-10 px-3 rounded-xl bg-surface-2 border border-border text-sm" />
        </label>
        {refund > 0 ? (
          <div className="space-y-1.5">
            <p className="text-amber-500 text-xs font-bold">Give {money(refund)} back to the customer, from</p>
            <div className="grid grid-cols-2 gap-2">
              {(['cash', 'bank'] as const).map(option => (
                <button key={option} type="button" onClick={() => setFrom(option)} aria-pressed={from === option}
                  className={`h-9 rounded-xl border text-xs font-black ${from === option ? 'border-primary bg-primary/10' : 'border-border bg-surface-2'}`}>
                  {option === 'cash' ? 'Cash' : 'Transfer'}
                </button>
              ))}
            </div>
          </div>
        ) : keep > paid ? (
          <p className="text-xs font-bold">{money(keep - paid)} still to pay for work done</p>
        ) : null}
        <div className="flex gap-2 pt-1">
          <button type="button" onClick={onClose} className="flex-1 h-11 rounded-xl bg-surface-2 border border-border text-xs font-display font-bold">Cancel</button>
          <button type="button" onClick={save} disabled={saving} className="flex-1 h-11 rounded-xl bg-primary text-primary-foreground text-xs font-display font-black disabled:opacity-40">
            {saving ? 'Saving…' : 'Hand back'}
          </button>
        </div>
      </div>
    </div>
  );
}
