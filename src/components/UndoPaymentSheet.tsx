import { useState } from 'react';
import ConfirmUndoDialog from '@/components/ConfirmUndoDialog';
import type { Sale, StoreData, UndoReason } from '@/types/store';

const UNDO_REASONS: UndoReason[] = ['Wrong cash/transfer', 'Typed twice', 'Wrong amount', 'Wrong customer', 'Gave money back', 'Other'];

interface Props {
  store: StoreData;
  sales: Sale[];
  code?: string;
  busy?: boolean;
  requireAccessCode?: boolean;
  onConfirm: (reason: UndoReason) => void;
  onCancel: () => void;
}

const naira = (value: number) => '₦' + value.toLocaleString();

export default function UndoPaymentSheet({ store, sales, code, busy, requireAccessCode, onConfirm, onCancel }: Props) {
  const [reason, setReason] = useState<UndoReason | ''>('');
  const [typedCode, setTypedCode] = useState('');
  const [codeError, setCodeError] = useState(false);
  const amount = sales.reduce((sum, sale) => sum + sale.total, 0);
  const entry = (store.pendingPayments || []).find(item => item.id === sales[0]?.pendingPaymentId);
  const expected = requireAccessCode ? String(store.accessCode || '').trim().toUpperCase() : '';

  return (
    <ConfirmUndoDialog title={'Undo ' + naira(amount) + ' payment?'}
      message={naira(amount) + ' will be added back to the amount owed.'}
      disabled={!reason || !sales.length || (!!expected && !typedCode)} busy={busy}
      onCancel={onCancel} onConfirm={() => {
        if (!reason) return;
        if (expected && typedCode.trim().toUpperCase() !== expected) {
          setCodeError(true);
          return;
        }
        onConfirm(reason);
      }}>
      {(code || entry?.customerName) && <p className="text-xs text-muted-foreground">{[code, entry?.customerName].filter(Boolean).join(' · ')}</p>}
      <label className="block text-sm font-bold">Reason
        <select value={reason} onChange={event => setReason(event.target.value as UndoReason | '')} disabled={busy}
          className="mt-1 block w-full rounded-lg border border-border bg-surface-2 p-2 font-normal">
          <option value="">Choose a reason</option>
          {UNDO_REASONS.map(item => <option key={item}>{item}</option>)}
        </select>
      </label>
      {expected && (
        <label className="block text-sm font-bold">Store access code
          <input value={typedCode} onChange={event => { setTypedCode(event.target.value); setCodeError(false); }}
            aria-label="Store access code" aria-invalid={codeError} autoComplete="off" autoCapitalize="characters" disabled={busy}
            className="mt-1 block w-full rounded-lg border border-border bg-surface-2 p-2 font-normal" />
          {codeError && <span role="alert" className="block text-xs text-destructive">That code is incorrect.</span>}
        </label>
      )}
    </ConfirmUndoDialog>
  );
}
