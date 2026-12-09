import { useState } from 'react';
import { format } from 'date-fns';
import { Check } from 'lucide-react';
import SheetHandle from '@/components/SheetHandle';
import ScrollLock from '@/components/ScrollLock';
import type { Sale, StoreData, UndoReason } from '@/types/store';

export const UNDO_REASONS: UndoReason[] = ['Typed twice', 'Wrong amount', 'Wrong customer', 'Gave money back', 'Other'];

interface Props {
  store: StoreData;
  sale: Sale;
  /** The bundle's code, as Reports shows it. */
  code?: string;
  busy?: boolean;
  onConfirm: (reason: UndoReason) => void;
  onCancel: () => void;
}

const naira = (value: number) => `₦${Math.round(value).toLocaleString()}`;

/**
 * Undo one laundry payment.
 *
 * Says plainly what will happen before anything does: only this payment comes
 * off, the others stay, the customer owes it again. Asks why, so Reports and
 * "Who did what" can say it later. The shop's access code is still asked, as
 * it was for deleting.
 */
export default function UndoPaymentSheet({ store, sale, code, busy, onConfirm, onCancel }: Props) {
  const [reason, setReason] = useState<UndoReason | null>(null);
  const [typedCode, setTypedCode] = useState('');
  const [codeError, setCodeError] = useState(false);

  const entry = (store.pendingPayments || []).find(item => item.id === sale.pendingPaymentId);
  const amount = Number(sale.total) || 0;
  const method = sale.paymentMethod === 'cash' ? 'cash' : sale.paymentMethod === 'transfer' ? 'transfer' : null;
  const others = Math.max(0, (Number(entry?.paid) || 0) - amount);
  const customer = entry?.customerName && entry.customerName !== 'Walk-in Customer' ? entry.customerName : 'The customer';
  const when = Number.isFinite(Date.parse(sale.date)) ? format(new Date(sale.date), 'h:mm a') : '';
  const expected = String(store.accessCode || '').toUpperCase();

  const confirm = () => {
    if (!reason || busy) return;
    if (expected && typedCode.trim().toUpperCase() !== expected) { setCodeError(true); return; }
    onConfirm(reason);
  };

  const facts = [
    `Only this ${naira(amount)} comes off`,
    ...(others > 0 ? [`The other ${naira(others)} paid stays`] : []),
    `${customer} owes ${naira(amount)} again`,
    method === 'cash' ? `Cash taken goes down ${naira(amount)}` : method === 'transfer' ? `Transfers go down ${naira(amount)}` : `Money in goes down ${naira(amount)}`,
  ];

  return (
    <div className="fixed inset-0 z-[80] bg-black/60 flex items-end sm:items-center justify-center" onClick={onCancel}>
      <ScrollLock />
      <div
        role="dialog"
        aria-label={`Undo ${naira(amount)} payment`}
        className="w-full max-w-sm rounded-t-3xl sm:rounded-3xl bg-background border border-border px-5 pb-5"
        onClick={event => event.stopPropagation()}
      >
        <SheetHandle onClose={onCancel} />
        <h3 className="font-display font-black text-lg mt-1">Undo {naira(amount)}{method ? ` ${method}` : ''}?</h3>
        <p className="text-xs text-muted-foreground">{[code, entry?.customerName, when].filter(Boolean).join(' · ')}</p>

        <ul className="mt-3 space-y-1.5 text-sm">
          {facts.map(fact => (
            <li key={fact} className="flex items-center gap-2"><Check className="w-4 h-4 text-success shrink-0" aria-hidden="true" />{fact}</li>
          ))}
        </ul>

        <p className="mt-4 text-sm font-display font-bold">Why?</p>
        <div className="mt-2 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Why undo this payment">
          {UNDO_REASONS.map(item => (
            <button
              key={item}
              type="button"
              role="radio"
              aria-checked={reason === item}
              onClick={() => setReason(item)}
              className={`px-3 py-1.5 rounded-full border text-xs font-bold transition ${reason === item ? 'border-primary text-primary bg-primary/10' : 'border-border text-foreground bg-surface-2'}`}
            >
              {item}
            </button>
          ))}
        </div>

        {expected && (
          <label className="block mt-4">
            <span className="text-[11px] text-muted-foreground">Store access code</span>
            <input
              value={typedCode}
              onChange={event => { setTypedCode(event.target.value.toUpperCase()); setCodeError(false); }}
              onKeyDown={event => { if (event.key === 'Enter') confirm(); }}
              maxLength={6}
              autoComplete="off"
              aria-label="Store access code"
              className="mt-1 w-full h-10 rounded-xl bg-surface-2 border border-border text-center font-display font-bold tracking-[0.3em] uppercase focus:outline-none focus:border-primary"
            />
            {codeError && <span className="block mt-1 text-xs text-destructive">That code is not right.</span>}
          </label>
        )}

        <button
          type="button"
          onClick={confirm}
          disabled={!reason || (!!expected && !typedCode) || busy}
          className="mt-4 w-full h-11 rounded-xl bg-primary text-primary-foreground font-display font-black text-sm disabled:opacity-40"
        >
          {reason ? `Undo ${naira(amount)}` : 'Pick a reason first'}
        </button>
        <button type="button" onClick={onCancel} className="mt-1 w-full h-10 text-sm text-muted-foreground font-display font-semibold">Cancel</button>
      </div>
    </div>
  );
}
