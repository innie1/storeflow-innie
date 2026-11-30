import { useMemo, useState } from 'react';
import { DoorOpen } from 'lucide-react';
import type { ExpensePaidFrom, StaffMember, StoreData } from '@/types/store';
import { leavingPay, workerLeaves } from '@/lib/worker-leaving';
import { MethodPick } from '@/components/CostReminderPrompt';
import SheetHandle from '@/components/SheetHandle';
import ScrollLock from '@/components/ScrollLock';
import { showToast } from '@/components/Toast';

const naira = (value: number) => `₦${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const SHORT = { day: 'numeric', month: 'short' } as const;

function toDateBox(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function fromDateBox(value: string): number | null {
  const [year, month, day] = value.split('-').map(Number);
  if (!year || !month || !day) return null;
  return new Date(year, month - 1, day).getTime();
}

/** "Bisi is leaving": the last day, what is still owed, and paying it. */
export default function WorkerLeavingSheet({ store, member, onUpdate, onClose }: {
  store: StoreData;
  member: StaffMember;
  onUpdate: (store: StoreData) => void;
  onClose: () => void;
}) {
  const first = String(member.name || '').trim().split(/\s+/)[0] || member.name;
  const [day, setDay] = useState(() => toDateBox(Date.now()));
  const lastDay = fromDateBox(day) ?? Date.now();
  const owed = useMemo(() => leavingPay(store, member, lastDay), [store, member, lastDay]);
  const [typed, setTyped] = useState<string | null>(null);
  const amount = typed ?? String(owed.total);
  const [method, setMethod] = useState<ExpensePaidFrom>(member.payMethod === 'bank' ? 'bank' : 'cash');
  const [error, setError] = useState('');

  const close = (paid: number) => {
    const next = workerLeaves(store, member.id, { lastDay, amount: paid, paidFrom: method });
    if (next === store) {
      setError('Final pay could not be recorded. Check the earnings before trying again.');
      return;
    }
    onUpdate(next);
    showToast(paid > 0 ? `${first} paid ${naira(paid)} and moved to Past workers` : `${first} moved to Past workers`);
    onClose();
  };

  const pay = () => {
    const value = Number(amount) || 0;
    if (value <= 0) {
      setError('Type the amount you are paying, or tap "Close, nothing to pay".');
      return;
    }
    if (value < owed.readyIroningAmount) {
      setError(`Enter at least ${naira(owed.readyIroningAmount)} to cover the ready ironing, or close without recording a payment.`);
      return;
    }
    close(value);
  };

  return (
    <div className="fixed inset-0 z-50 bg-background/90 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4" onClick={onClose}><ScrollLock />
      <div
        role="dialog"
        aria-label={`${first} is leaving`}
        data-sheet
        className="w-full sm:max-w-md max-h-[92dvh] flex flex-col overflow-hidden bg-card border border-border rounded-t-2xl sm:rounded-2xl animate-slide-up"
        onClick={event => event.stopPropagation()}
      >
        <SheetHandle onClose={onClose} />
        <div className="shrink-0 px-5 pt-1 pb-3 border-b border-border/60">
          <h3 className="font-display font-bold text-lg flex items-center gap-2"><DoorOpen className="w-5 h-5 text-yellow-500" /> {first} is leaving</h3>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 py-4 space-y-3.5 text-left">
          <label className="block space-y-1">
            <span className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider">Last day of work</span>
            <input
              type="date"
              value={day}
              onChange={event => { setDay(event.target.value); setTyped(null); }}
              className="w-full h-11 rounded-xl bg-background border border-border px-3 text-sm"
            />
          </label>

          <div className="space-y-1" data-leaving-owed>
            <span className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider">What you still owe {first}</span>
            <div className="rounded-xl border border-border divide-y divide-border/60 text-sm">
              {owed.onSalary && (
                owed.salary === null ? (
                  <p className="px-3 py-2 text-muted-foreground">Salary: no pay day picked, so it is not worked out. Add it to the amount yourself.</p>
                ) : (
                  <div className="px-3 py-2 flex justify-between gap-2">
                    <span>Salary{owed.salaryFrom !== null ? `, ${new Date(owed.salaryFrom).toLocaleDateString('en-GB', SHORT)} – ${new Date(lastDay).toLocaleDateString('en-GB', SHORT)}` : ''}</span>
                    <span className="font-bold">{naira(owed.salary)}</span>
                  </div>
                )
              )}
              {(owed.pieces > 0 || !owed.onSalary) && (
                <div className="px-3 py-2 flex justify-between gap-2">
                  <span>Pieces not paid yet</span>
                  <span className="font-bold">{naira(owed.pieces)}</span>
                </div>
              )}
              <div className="px-3 py-2 flex justify-between gap-2 font-bold">
                <span>Total</span>
                <span>{naira(owed.total)}</span>
              </div>
            </div>
            {owed.readyIroningAmount > 0 && <p className="text-xs text-muted-foreground">Includes {naira(owed.readyIroningAmount)} for ready ironing.</p>}
            {owed.piecesWaiting > 0 && (
              <p className="text-xs text-muted-foreground">{naira(owed.piecesWaiting)} of pieces still wait for your OK. They are not counted.</p>
            )}
          </div>

          <label className="block space-y-1">
            <span className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider">Amount you are paying</span>
            <input
              inputMode="decimal"
              aria-label="Amount you are paying"
              value={amount}
              onChange={event => { setTyped(event.target.value.replace(/[^0-9.]/g, '')); setError(''); }}
              className="w-full h-11 rounded-xl bg-background border border-border px-3 text-sm font-bold"
            />
          </label>
          <MethodPick value={method} onChange={setMethod} />
          {error && <p className="text-xs text-destructive">{error}</p>}
          <p className="text-xs text-muted-foreground">{first} can no longer sign in, and no reminder asks about {first} again.</p>
        </div>

        <div className="shrink-0 px-5 py-4 border-t border-border/60 space-y-2">
          <button type="button" onClick={pay} className="w-full h-11 rounded-xl bg-primary text-primary-foreground font-display font-bold text-sm">
            Pay and close
          </button>
          <button type="button" onClick={() => close(0)} className="w-full h-11 rounded-xl bg-surface-2 border border-border font-display font-bold text-sm">
            {owed.total > 0 ? 'Close without recording payment' : 'Close, nothing to pay'}
          </button>
        </div>
      </div>
    </div>
  );
}
