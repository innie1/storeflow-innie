import { useMemo, useState } from 'react';
import { reconcileClothes } from '@/lib/clothes-reconciliation';
import type { PeriodBundle } from '@/lib/period-report';

export default function ClothesReconciliation({ bundles, from, to, current, unavailable }: {
  bundles: PeriodBundle[]; from: number; to: number; current: boolean; unavailable: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState('');
  const data = useMemo(() => reconcileClothes(bundles, from, to), [bundles, from, to]);
  const difference = Number(count) - data.expected;
  const incomplete = data.uncertain.length > 0;
  const row = 'flex justify-between gap-2 py-1';
  if (unavailable) return <p>Clothes count unavailable. Could not read orders.</p>;
  return <section className="rounded-xl border border-border px-3 text-sm">
    <button type="button" className="w-full py-3 font-bold text-left" aria-expanded={open}
      onClick={() => setOpen(value => !value)}>Clothes in the shop
      <span className="float-right">{incomplete ? 'Check records' : data.expected + ' pieces'}<span aria-hidden> ›</span></span>
    </button>
    {open && <div className="pb-3 space-y-1">
      <div className={row}>Opening balance <b>{data.opening}</b></div>
      <div className={row}>Received <b>+{data.received}</b></div>
      <div className={row}>Handed back <b>−{data.handed}</b></div>
      {data.dispatched > 0 && <div className={row}>Sent for delivery <b>−{data.dispatched}</b></div>}
      <div className={row + ' border-t border-border font-bold'}>{incomplete ? 'Confirmed pieces only' : 'Expected in shop'} <b>{data.expected}</b></div>
      {incomplete ? <div className="text-warning">
        Check missing or conflicting dates and quantities before comparing.
        {data.uncertain.map((name,i) => <p key={i}>{name}</p>)}
      </div> : current && <>
        <label className={row + ' items-center'}>Physical count
          <input type="text" inputMode="numeric" className="w-24 bg-surface-2 border border-border rounded-lg p-2 text-right"
            value={count} onChange={e => { if (/^[0-9]{0,9}$/.test(e.target.value)) setCount(e.target.value); }} />
        </label>
        {count !== '' && <p role="status" className={row}>Difference <strong>{difference === 0 ? 'Matches' : Math.abs(difference) + (difference < 0 ? ' short' : ' extra')}</strong></p>}
        <p className="text-xs text-muted-foreground">Using orders on this device. Check sync before comparing. This count is temporary.</p>
      </>}
      <details><summary className="cursor-pointer py-2 text-primary">See orders to check</summary>
        {!data.orders.length && <p>No confirmed pieces remaining.</p>}
        {data.orders.map(order => <div key={order.ref} className={row}><span>{order.name}</span><b>{order.pieces}</b></div>)}
      </details>
    </div>}
  </section>;
}
