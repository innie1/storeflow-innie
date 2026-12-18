import { hoursInWords } from '@/lib/manager-intel/service-figures';
import type { debtAges, lateOrders, monthlyPieceProfit, workInProgress } from '@/lib/laundry-analysis-details';

const stamp = (time: number) => new Date(time).toLocaleString('en-GB', {
  day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true,
});
const money = (amount: number) => (amount < 0 ? '−' : '') + '₦' + Math.round(Math.abs(amount)).toLocaleString();

export function LateDetails({ data, period }: { data: ReturnType<typeof lateOrders>; period: string }) {
  return <div className="mt-4 space-y-4">
    {[{ title: 'Still overdue · right now', rows: data.overdue }, { title: 'Finished late · ' + period, rows: data.finished }].map(group =>
      <section key={group.title}>
        <h4 className="font-bold mb-2">{group.title} ({group.rows.length})</h4>
        {group.rows.map(row => <div key={row.id} className="border-t border-border py-3 text-sm">
          <strong>{row.name}</strong>
          <p>Due {stamp(row.due)} · {hoursInWords((row.end - row.due) / 3600000)} late</p>
          {row.stage && <p>{row.stage} {stamp(row.end)}</p>}
          {row.by && <p className="text-muted-foreground">Marked ready by {row.by}</p>}
        </div>)}
      </section>)}
  </div>;
}

export function DebtDetails({ data }: { data: ReturnType<typeof debtAges> }) {
  return <div className="space-y-3">
    <p>Right now · <strong>{money(data.total)}</strong></p>
    {data.groups.map(group => <details key={group.label} className="rounded-xl bg-surface-2 px-3 text-sm">
      <summary className="cursor-pointer py-4"><strong className="float-right">{money(group.total)}</strong>{group.label}</summary>
      {!group.rows.length && <p className="pb-3">No orders</p>}
      {group.rows.map(({ payment, code, due }) => <div key={payment.id} className="py-3 border-t border-border break-words">
        <strong className="float-right">{money(payment.balance)}</strong>{payment.customerName}
        <p className="text-muted-foreground">{code}{due && ' · Due ' + due.toLocaleDateString('en-GB')}</p>
      </div>)}
    </details>)}
    {data.held > 0 && <p className="text-sm">{money(data.held)} due on collection is excluded.</p>}
  </div>;
}

export function ProfitDetails({ data }: { data: ReturnType<typeof monthlyPieceProfit> }) {
  if (data.perPiece == null) return <p>This month · {data.reason}</p>;
  return <div className="space-y-3 text-sm">
    <p className="text-lg font-bold">This month · {money(data.perPiece)} estimated</p>
    {[['Work taken in', money(data.value)], ['Running costs', money(data.variable)], ['Pieces taken in', data.pieces]].map(([label, value]) =>
      <div key={label} className="flex justify-between border-b border-border pb-2"><span>{label}</span><strong>{value}</strong></div>)}
    <p className="font-bold">{money(data.value - data.variable)} ÷ {data.pieces} ≈ {money(data.perPiece)} per piece</p>
    <section className="space-y-2">
      <h4 className="font-bold">By service · estimated</h4>
      {data.byService.length === 0 ? <p>Could not match costs to services.</p> : <>
        <div className="grid grid-cols-4 gap-1 text-xs text-right text-muted-foreground">
          <span className="text-left">Service</span><span>Work</span><span>Cost</span><span>Profit</span>
        </div>
        {data.byService.map(row => <details key={row.key} className="border-b border-border">
          <summary className="grid grid-cols-4 items-center gap-1 cursor-pointer py-3 text-right text-xs tabular-nums [overflow-wrap:anywhere]">
            <strong className="text-left">{row.name} ›</strong>
            <span>{money(row.value)}</span><span>{money(row.cost)}</span>
            <strong className={row.profit < 0 ? 'text-destructive' : ''}>{money(row.profit)}</strong>
          </summary>
          <div className="rounded-xl bg-surface-2 p-3 mb-2 space-y-1">
            <strong>{pieceLabel(row.pieces)} · {money(row.profit / row.pieces)} profit per piece</strong>
            <p>Running costs · {money(row.cost)}</p>
            {row.parts.map(part => <p className="text-xs" key={part.label}>{part.label} · {money(part.perPiece * row.pieces)}{part.assumed && ' (estimated)'}</p>)}
          </div>
        </details>)}
        <div className="grid grid-cols-4 gap-1 text-xs text-right font-bold tabular-nums [overflow-wrap:anywhere]">
          <span className="text-left">Total</span><span>{money(data.value)}</span><span>{money(data.variable)}</span><span>{money(data.value - data.variable)}</span>
        </div>
        <p className="text-xs text-muted-foreground">Soap applies only to washed clothes. Power is split by washing and ironing steps.</p>
      </>}
    </section>
    <section className="space-y-2">
      <h4 className="font-bold">Month · after rent and wages</h4>
      {[['Rent and wages, full month', money(data.fixed)], ['Estimated profit', money(data.profit)]].map(([label, value]) =>
        <div key={label} className="flex justify-between border-b border-border pb-2"><span>{label}</span><strong>{value}</strong></div>)}
    </section>
    <p>Rent and wages come off the month’s total, not off each piece. Includes unpaid orders. Uses work taken in so far.</p>
    {!data.fixed && <p>No fixed costs recorded.</p>}
    {data.guessed && <p>Soap uses a starter estimate.</p>}
    {data.missing.length > 0 && <p>Still learning usage for {data.missing.join(', ')}. Costs may be incomplete.</p>}
  </div>;
}

function elapsed(minutes: number | null) {
  if (minutes === null) return 'Time unknown';
  const hours = Math.floor(minutes / 60);
  return [hours ? hours + 'h' : '', minutes % 60 || !hours ? minutes % 60 + 'm' : ''].filter(Boolean).join(' ');
}

const pieceLabel = (n: number) => n + (n === 1 ? ' piece' : ' pieces');

export function StageDetails({ data }: { data: ReturnType<typeof workInProgress> }) {
  return <section className="my-4 space-y-2 text-sm">
    <h4 className="font-bold">Work in progress</h4>
    <p>Right now · {pieceLabel(data.total)}</p>
    {data.groups.map(group => <details key={group.id} className="rounded-xl bg-surface-2 px-3">
      <summary className="cursor-pointer py-3">
        <span className="float-right text-xs">{group.rows[0].minutes !== null && 'Longest '}{elapsed(group.rows[0].minutes)}</span>
        <strong>{group.label}</strong> · {pieceLabel(group.pieces)}
      </summary>
      {group.rows.map(row => <div key={row.id} className="flex justify-between gap-2 border-t border-border py-3">
        <span className="min-w-0 break-words">{row.name}<br/>{pieceLabel(row.pieces)}</span>
        <span className="shrink-0">{elapsed(row.minutes)}</span>
      </div>)}
    </details>)}
  </section>;
}
