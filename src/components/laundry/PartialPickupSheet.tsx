import { useState } from 'react';
import { Minus, Plus, X } from 'lucide-react';
import { checkSplit } from '@/lib/laundry-money';
import { pickupGarmentKey, type PickupLine } from '@/lib/laundry-pickup';
import type { CounterMethod } from '@/lib/payment-method';

export interface PickupPayment {
  method: CounterMethod | 'split';
  amount: number;
  cash: number;
}

interface Props {
  pieces: { garment: string; remaining: number }[];
  balance: number;
  collectors: { name: string }[];
  onClose: () => void;
  onSave: (lines: PickupLine[], collectedBy: string, payment?: PickupPayment) => Promise<string | undefined>;
}

export default function PartialPickupSheet({ pieces, balance, collectors, onClose, onSave }: Props) {
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [amount, setAmount] = useState('');
  const [cash, setCash] = useState('');
  const [method, setMethod] = useState<PickupPayment['method']>('cash');
  const [collectedBy, setCollectedBy] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const lines = pieces.flatMap(piece => {
    const quantity = counts[pickupGarmentKey(piece.garment)] || 0;
    return quantity > 0 ? [{ garment: piece.garment, quantity }] : [];
  });
  const selected = lines.reduce((sum, line) => sum + line.quantity, 0);
  const remaining = pieces.reduce((sum, piece) => sum + piece.remaining, 0);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-background/80 p-3 sm:items-center">
      <form role="dialog" aria-label="Hand over some" aria-modal="true"
        className="w-full max-w-md max-h-[85vh] overflow-y-auto space-y-4 rounded-2xl border border-border bg-card p-4"
        onSubmit={async event => {
          event.preventDefault();
          if (saving || selected <= 0 || selected >= remaining) return;
          const paying = Number(amount);
          const cashPart = Number(cash);
          const validAmount = /^\d+(?:\.\d{1,2})?$/;
          if ((amount.trim() && !validAmount.test(amount.trim())) || paying < 0 || paying > balance) {
            setError('Enter an amount between zero and the balance due.');
            return;
          }
          if (paying > 0 && method === 'split') {
            const split = checkSplit(balance, paying, cashPart);
            if (!validAmount.test(cash.trim()) || cashPart >= paying || split.error) {
              setError('Enter the cash part. The rest will be recorded as transfer.');
              return;
            }
          }
          setSaving(true);
          try {
            const result = await onSave(lines, collectedBy, paying > 0 ? { amount: paying, method, cash: cashPart } : undefined);
            if (result) setError(result);
          } finally {
            setSaving(false);
          }
        }}>
        <div className="flex items-center justify-between">
          <h3 className="font-display text-xl font-black">Hand over some</h3>
          <button type="button" aria-label="Close partial pickup" disabled={saving} onClick={onClose} className="grid h-10 w-10 place-items-center"><X className="h-5 w-5" /></button>
        </div>
        {pieces.map(piece => {
          const key = pickupGarmentKey(piece.garment);
          const quantity = counts[key] || 0;
          return (
            <div key={key} className="flex items-center justify-between gap-3 rounded-xl border border-border bg-surface-2 p-2">
              <span className="font-bold">{piece.garment}</span>
              <div className="flex shrink-0 items-center gap-2">
                <button type="button" aria-label={'Remove one ' + piece.garment} disabled={saving || quantity === 0} onClick={() => setCounts(current => ({ ...current, [key]: Math.max(0, (current[key] || 0) - 1) }))} className="grid h-10 w-10 place-items-center rounded-lg border border-border disabled:opacity-40"><Minus className="h-4 w-4" /></button>
                <span className="min-w-14 text-center text-sm tabular-nums">{quantity} of {piece.remaining}</span>
                <button type="button" aria-label={'Add one ' + piece.garment} disabled={saving || quantity >= piece.remaining} onClick={() => setCounts(current => ({ ...current, [key]: Math.min(piece.remaining, (current[key] || 0) + 1) }))} className="grid h-10 w-10 place-items-center rounded-lg border border-border disabled:opacity-40"><Plus className="h-4 w-4" /></button>
              </div>
            </div>
          );
        })}
        {collectors.length > 0 && (
          <label className="block text-sm">Collected by<select disabled={saving} value={collectedBy} onChange={event => setCollectedBy(event.target.value)} className="mt-1 block w-full rounded-lg border border-border bg-surface-2 p-2">
            <option value="">Customer</option>
            {collectors.map((collector, index) => <option key={index} value={collector.name}>{collector.name}</option>)}
          </select></label>
        )}
        {balance > 0 && (
          <fieldset disabled={saving} className="space-y-3 rounded-xl border border-border bg-surface-2 p-3">
            <label className="block text-sm font-bold">Payment today <span className="font-normal text-muted-foreground">(optional)</span>
              <input aria-label="Payment today" inputMode="decimal" placeholder="₦0" value={amount} onChange={event => setAmount(event.target.value)} className="mt-1 block w-full rounded-lg border border-border bg-card p-2" />
            </label>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Payment method">
              {(['cash', 'transfer', 'split'] as const).map(value => (
                <button type="button" key={value} aria-pressed={method === value} onClick={() => setMethod(value)} className={'min-h-10 rounded-lg border px-3 text-xs font-bold ' + (method === value ? 'border-primary text-primary' : 'border-border')}>
                  {value === 'cash' ? 'Cash' : value === 'transfer' ? 'Transfer' : 'Cash + transfer'}
                </button>
              ))}
            </div>
            {method === 'split' && <label className="block text-sm">Cash part<input inputMode="decimal" value={cash} onChange={event => setCash(event.target.value)} className="mt-1 block w-full rounded-lg border border-border bg-card p-2" /></label>}
          </fieldset>
        )}
        {selected === remaining && <p className="text-sm text-muted-foreground">Use Hand over all to give back every remaining piece.</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <button type="submit" disabled={saving || selected === 0 || selected >= remaining} className="min-h-11 w-full rounded-xl bg-primary font-bold text-primary-foreground disabled:opacity-40">
          {saving ? 'Saving…' : 'Record pickup'}
        </button>
      </form>
    </div>
  );
}
