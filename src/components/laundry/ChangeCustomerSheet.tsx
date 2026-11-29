import { useMemo, useState } from 'react';
import { Check, Plus, Search } from 'lucide-react';
import type { StoreData } from '@/types/store';
import type { DecoratedRecord } from '@/lib/laundry-records';
import { changeLaundryCustomer } from '@/lib/laundry-offline';
import { BUNDLE_REPLACED_EVENT } from '@/lib/laundry-service-change';
import { findCustomers, moveLaundryDebt, type CustomerPick } from '@/lib/laundry-customer-change';
import { saveStore } from '@/lib/store-data';
import { showToast } from '@/components/Toast';

interface Props {
  store: StoreData;
  record: DecoratedRecord;
  onUpdate: (store: StoreData) => void;
  onClose: () => void;
}

const money = (value: number) => `₦${Math.round(value).toLocaleString()}`;

/**
 * Moves a bundle taken in under the wrong name to the right customer: picked
 * from the customer list or typed as a new one. The clothes, what was paid
 * and what is still owed go with it, and messages go to the right phone.
 */
export default function ChangeCustomerSheet({ store, record, onUpdate, onClose }: Props) {
  const [typed, setTyped] = useState('');
  const [picked, setPicked] = useState<CustomerPick | null>(null);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [saving, setSaving] = useState(false);
  const matches = useMemo(
    // Not the person it is already under.
    () => findCustomers(store, typed).filter(customer => !(customer.name === record.customerName && (customer.phone || '') === (record.customerPhone || ''))),
    [store, typed, record.customerName, record.customerPhone],
  );

  const target: CustomerPick | null = adding
    ? (newName.trim() ? { customerName: newName.trim(), customerPhone: newPhone.trim() } : null)
    : picked;
  const paid = Math.max(0, record.total - record.balance);
  const firstName = target ? target.customerName.split(/\s+/)[0] : '';

  const save = async () => {
    if (!target || saving) return;
    setSaving(true);
    const result = await changeLaundryCustomer(String(store.accessCode || ''), record.clientRef, target);
    setSaving(false);
    if (result.error) {
      showToast(result.error, 'error');
      return;
    }
    const next = moveLaundryDebt(store, record.clientRef, target);
    if (next !== store) { saveStore(next); onUpdate(next); }
    if (result.order) window.dispatchEvent(new CustomEvent(BUNDLE_REPLACED_EVENT, { detail: { order: result.order } }));
    showToast(`${record.tagCode} is now under ${target.customerName}`, 'success');
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[90] bg-background/90 backdrop-blur-sm flex items-end sm:items-center justify-center p-4"
      onClick={onClose}
      role="dialog"
      aria-label="Change customer"
    >
      <div className="w-full sm:max-w-sm rounded-3xl bg-card border border-border p-5 space-y-3 text-left" onClick={event => event.stopPropagation()} data-change-customer>
        <div>
          <p className="text-[10px] uppercase font-black tracking-wider text-primary">Wrong name on {record.tagCode}?</p>
          <h3 className="font-display font-black text-lg leading-tight mt-0.5">Now under: {record.customerName}</h3>
          {record.customerPhone && <p className="text-[11px] text-muted-foreground mt-0.5">{record.customerPhone}</p>}
        </div>

        {!adding ? (
          <>
            <label className="flex items-center gap-2 h-10 px-3 rounded-xl bg-surface-2 border border-border">
              <Search className="w-4 h-4 text-muted-foreground shrink-0" />
              <input
                autoFocus
                value={typed}
                onChange={event => { setTyped(event.target.value); setPicked(null); }}
                placeholder="Type the right name or phone"
                aria-label="Find the right customer"
                className="w-full bg-transparent outline-none text-sm"
              />
            </label>
            <div className="space-y-1">
              {matches.map(customer => {
                const on = picked?.customerId === customer.id;
                return (
                  <button
                    key={customer.id}
                    type="button"
                    onClick={() => setPicked({ customerName: customer.name, customerPhone: customer.phone || '', customerId: customer.id })}
                    aria-pressed={on}
                    className={`w-full px-3 py-2 rounded-xl text-left text-sm flex items-center gap-2 ${on ? 'bg-primary/10 text-primary border border-primary/40' : 'border border-transparent hover:bg-surface-2'}`}
                  >
                    {on && <Check className="w-4 h-4 shrink-0" />}
                    <span className="truncate">{customer.name}{customer.phone ? ` · ${customer.phone}` : ''}</span>
                  </button>
                );
              })}
              {typed.trim() && !matches.length && <p className="text-xs text-muted-foreground px-1">No customer by that name or number.</p>}
              <button
                type="button"
                onClick={() => { setAdding(true); setNewName(/\d/.test(typed) ? '' : typed.trim()); setNewPhone(/\d/.test(typed) ? typed.trim() : ''); }}
                className="w-full px-3 py-2 rounded-xl text-left text-sm text-muted-foreground hover:bg-surface-2 flex items-center gap-2"
              >
                <Plus className="w-4 h-4" /> New customer
              </button>
            </div>
          </>
        ) : (
          <div className="space-y-2">
            <input
              autoFocus
              value={newName}
              onChange={event => setNewName(event.target.value)}
              placeholder="Customer's name"
              aria-label="New customer's name"
              className="w-full h-10 px-3 rounded-xl bg-surface-2 border border-border text-sm"
            />
            <input
              value={newPhone}
              onChange={event => setNewPhone(event.target.value.replace(/[^\d+ ]/g, ''))}
              inputMode="tel"
              placeholder="Phone number"
              aria-label="New customer's phone number"
              className="w-full h-10 px-3 rounded-xl bg-surface-2 border border-border text-sm"
            />
            <button type="button" onClick={() => setAdding(false)} className="text-xs text-muted-foreground underline">Pick from my customers instead</button>
          </div>
        )}

        {target && (
          <div className="rounded-xl bg-surface-2 border border-border px-3 py-2 text-xs leading-relaxed text-muted-foreground">
            These move with it: the clothes{paid > 0 ? `, ${money(paid)} paid` : ''}{record.balance > 0 ? `, ${money(record.balance)} still owed` : ''}, and the WhatsApp messages go to {firstName}.
          </div>
        )}

        <div className="flex gap-2 pt-1">
          <button type="button" onClick={onClose} className="flex-1 h-11 rounded-xl bg-surface-2 border border-border text-xs font-display font-bold">
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            disabled={!target || saving}
            className="flex-1 h-11 rounded-xl bg-primary text-primary-foreground text-xs font-display font-black disabled:opacity-40 truncate px-2"
          >
            {saving ? 'Moving…' : target ? `Move to ${firstName}` : 'Pick the customer'}
          </button>
        </div>
        <p className="text-[10px] text-muted-foreground text-center">Saved in the bundle's history: who changed it and when.</p>
      </div>
    </div>
  );
}
