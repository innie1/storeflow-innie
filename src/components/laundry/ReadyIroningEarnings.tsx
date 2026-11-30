import { useMemo, useRef, useState } from 'react';
import type { ExpensePaidFrom, StaffMember, StoreData } from '@/types/store';
import { useShopLaundryVersion } from '@/hooks/use-shop-laundry';
import { shopLaundryRecords } from '@/lib/shop-laundry';
import { dayKey } from '@/lib/day-records';
import { reportWindow, type ReportRange } from '@/lib/worker-report';
import { readyIroning, type IroningBundle } from '@/lib/ready-ironing';
import { commitIroningPayment } from '@/lib/commit-ironing-payment';
import { showToast } from '@/components/Toast';
import ConfirmIroning from '@/components/laundry/ConfirmIroning';
import DateField from '@/components/DateField';

const naira = (amount: number) => `₦${amount.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const periods: [ReportRange, string][] = [['this-week', 'This week'], ['last-week', 'Last week'], ['this-month', 'This month'], ['custom', 'Pick dates']];

export default function ReadyIroningEarnings({ store, worker, canPay, onUpdate }: {
  store: StoreData;
  worker: StaffMember;
  canPay: boolean;
  onUpdate: (store: StoreData) => void;
}) {
  const version = useShopLaundryVersion();
  const [range, setRange] = useState<ReportRange>('this-week');
  const today = dayKey(new Date());
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(today);
  const [assign, setAssign] = useState<IroningBundle | null>(null);
  const [payment, setPayment] = useState<{ ids: string[]; amount: number; pieces: number } | null>(null);
  const [method, setMethod] = useState<ExpensePaidFrom>('cash');
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const bundles = useMemo(() => shopLaundryRecords(store.accessCode), [store.accessCode, version]);
  const window = reportWindow(range, Date.now(), { from: start, to: end });
  const { rows, unassigned, waiting, undated } = readyIroning(store, worker, bundles, window.from, window.to);
  const owed = rows.filter(row => row.status === 'owed');
  const earned = rows.filter(row => row.status === 'paid' || row.status === 'owed');
  const earnedTotal = earned.reduce((sum, row) => sum + row.amount, 0);
  const owedTotal = owed.reduce((sum, row) => sum + row.amount, 0);
  const pieces = rows.reduce((sum, row) => sum + row.entry.quantity, 0);

  const pay = async () => {
    if (!canPay || inFlight.current || !payment) return;
    if (payment.ids.length !== owed.length || !owed.every(row => payment.ids.includes(row.entry.id)) || Math.round(owedTotal * 100) !== Math.round(payment.amount * 100)) {
      setPayment(null);
      showToast('Earnings changed. Check the new total before confirming payment.', 'error');
      return;
    }
    inFlight.current = true;
    setSaving(true);
    try {
      const next = await commitIroningPayment(store, worker, bundles, payment.ids, window.from, window.to, method);
      onUpdate(next);
      setPayment(null);
      showToast(`${naira(payment.amount)} recorded as paid to ${worker.name}`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'The payment could not be confirmed. Check Earnings before trying again.', 'error', 6500);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  return (
    <section className="space-y-3" aria-label="Ready ironing earnings">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h4 className="font-display text-base font-bold">Ready ironing</h4>
          <p className="text-xs text-muted-foreground">{window.label}</p>
        </div>
        <select aria-label="Earnings period" disabled={saving} value={range} onChange={event => { setRange(event.target.value as ReportRange); setPayment(null); }} className="min-h-11 rounded-xl border border-border bg-card px-2 text-sm">
          {periods.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      {range === 'custom' && (
        <div className="grid grid-cols-2 gap-2">
          <DateField value={start} max={today} ariaLabel="Earnings from" onChange={value => { setStart(value || today); setPayment(null); }} />
          <DateField value={end} max={today} ariaLabel="Earnings to" onChange={value => { setEnd(value || today); setPayment(null); }} />
        </div>
      )}
      <dl className="grid grid-cols-2 gap-2 rounded-xl border border-border bg-card p-3 text-sm">
        <dt className="text-muted-foreground">Pieces recorded</dt><dd className="text-right font-bold">{pieces}</dd>
        <dt className="text-muted-foreground">Earned</dt><dd className="text-right font-bold">{naira(earnedTotal)}</dd>
        <dt className="text-muted-foreground">Paid</dt><dd className="text-right font-bold">{naira(earnedTotal - owedTotal)}</dd>
        <dt className="font-bold">To pay</dt><dd className="text-right font-bold text-primary">{naira(owedTotal)}</dd>
      </dl>
      {rows.length > 0 ? (
        <ul className="divide-y divide-border rounded-xl border border-border bg-card">
          {rows.map(row => (
            <li key={row.entry.id} className="flex items-center justify-between gap-2 p-3 text-sm">
              <div className="min-w-0">
                <p className="break-words font-semibold">{row.entry.tagCode} · {row.entry.customerName}</p>
                <p className="text-xs text-muted-foreground">{row.entry.quantity} × {row.entry.garmentType} · {new Date(row.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</p>
              </div>
              <p className="shrink-0 text-right text-xs font-semibold">
                {row.status === 'missing-rate' ? 'Set ironing rate' : row.status === 'conflict' ? 'Check piece counts' : <>{naira(row.amount)}<span className="block text-muted-foreground">{row.status === 'paid' ? 'Paid' : `${naira(row.rate)} each`}</span></>}
              </p>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-muted-foreground">No confirmed ironing on Ready orders in this period.</p>}
      {waiting.length > 0 && <p className="text-xs text-muted-foreground">{waiting.reduce((sum, entry) => sum + entry.quantity, 0)} recorded pieces waiting for a Ready order.</p>}
      {canPay && (owedTotal > 0 || payment) && (
        payment ? (
          <div className="space-y-2 rounded-xl border border-primary/30 bg-card p-3">
            <p className="text-sm">Record {naira(payment.amount)} already paid to {worker.name} for {payment.pieces} pieces.</p>
            <select aria-label="Worker payment method" disabled={saving} value={method} onChange={event => setMethod(event.target.value as ExpensePaidFrom)} className="min-h-10 w-full rounded-lg border border-border bg-surface-2 px-2 text-sm">
              <option value="cash">Cash</option><option value="bank">Transfer</option>
            </select>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" disabled={saving} onClick={() => setPayment(null)} className="h-11 rounded-lg border border-border text-sm font-semibold">Cancel</button>
              <button type="button" disabled={saving} onClick={() => void pay()} className="h-11 rounded-lg bg-primary text-sm font-bold text-primary-foreground disabled:opacity-50">{saving ? 'Confirming…' : 'Confirm paid'}</button>
            </div>
          </div>
        ) : <button type="button" onClick={() => setPayment({ ids: owed.map(row => row.entry.id), amount: owedTotal, pieces: owed.reduce((sum, row) => sum + row.entry.quantity, 0) })} className="h-11 w-full rounded-xl bg-primary text-sm font-bold text-primary-foreground">Mark paid · {naira(owedTotal)}</button>
      )}
      {canPay && unassigned.length > 0 && (
        <details className="rounded-xl border border-border bg-card p-3">
          <summary className="cursor-pointer text-sm font-bold">Needs review · {unassigned.length} {unassigned.length === 1 ? 'order' : 'orders'} with unassigned pieces</summary>
          <ul className="mt-2 divide-y divide-border">
            {unassigned.map(({ bundle, remaining }) => (
              <li key={bundle.clientRef} className="flex items-center justify-between gap-2 py-2 text-sm">
                <span>{bundle.tagCode} · {bundle.customerName}<span className="block text-xs text-muted-foreground">{remaining.reduce((sum, item) => sum + item.quantity, 0)} pieces unassigned</span></span>
                <button type="button" onClick={() => setAssign(bundle)} className="min-h-10 shrink-0 rounded-lg border border-border px-2 text-xs font-bold">Confirm ironer</button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {canPay && undated.length > 0 && (
        <details className="rounded-xl border border-border bg-card p-3">
          <summary className="cursor-pointer text-sm font-bold">Needs review · {undated.length} without a Ready date</summary>
          <p className="mt-2 text-xs text-muted-foreground">These older orders have no recorded Ready date and sit outside the selected period.</p>
          <ul className="mt-1 divide-y divide-border text-sm">
            {undated.map(bundle => <li key={bundle.clientRef} className="py-2">{bundle.tagCode} · {bundle.customerName}</li>)}
          </ul>
        </details>
      )}
      {assign && <ConfirmIroning store={store} worker={worker} bundle={assign} canAssign onUpdate={onUpdate} onClose={() => setAssign(null)} />}
    </section>
  );
}
