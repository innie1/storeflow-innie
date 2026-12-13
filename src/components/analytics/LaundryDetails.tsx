import { hoursInWords } from '@/lib/manager-intel/service-figures';
import type { debtAges, lateOrders, monthlyPieceProfit } from '@/lib/laundry-analysis-details';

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
    {[['Work taken in', money(data.value)], ['Running costs', money(data.variable)], ['Full month fixed costs', money(data.fixed)],
      ['Estimated costs', money(data.total)], ['Estimated profit', money(data.profit)], ['Pieces taken in', data.pieces]].map(([label, value]) =>
      <div key={label} className="flex justify-between border-b border-border pb-2"><span>{label}</span><strong>{value}</strong></div>)}
    <p className="font-bold">{money(data.profit)} ÷ {data.pieces} ≈ {money(data.perPiece)} per piece</p>
    <p>Includes unpaid orders and the full month’s fixed costs. Uses work taken in so far.</p>
    {!data.fixed && <p>No fixed costs recorded.</p>}
    {data.guessed && <p>Soap uses a starter estimate.</p>}
    {data.missing.length > 0 && <p>Still learning usage for {data.missing.join(', ')}. Costs may be incomplete.</p>}
  </div>;
}
