import { useMemo } from 'react';
import { useShopLaundryVersion } from '@/hooks/use-shop-laundry';
import { monthlySpending } from '@/lib/where-money-goes';
import type { StoreData } from '@/types/store';
import { ChevronDown, Wallet } from 'lucide-react';

const naira = (value: number) => `₦${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const date = (at: number | string) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

export default function WhereMoneyGoesCard({ store, compact = false }: { store: StoreData; compact?: boolean }) {
  const version = useShopLaundryVersion();
  const today = new Date().toDateString();
  const report = useMemo(() => monthlySpending(store), [store, version, today]);
  if (!report.rows.length && !report.expected.length) return (
    <section className="space-y-1 rounded-2xl bg-card p-4" data-where-money-goes>
      <h3 className="font-display text-sm font-bold">Where money is going</h3>
      <p className="text-xs text-muted-foreground">This month · {date(report.from)} – {date(report.to)}</p>
      <p className="text-sm text-muted-foreground">No shop expenses or expected costs recorded this month.</p>
    </section>
  );

  const paidRows = report.rows.map(row => (
    <details key={row.label} className="group border-t border-border" data-money-row={row.label}>
      <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between gap-2 text-sm [&::-webkit-details-marker]:hidden">
        <span>{row.label}</span>
        <span className="flex shrink-0 items-center gap-2 font-semibold">{naira(row.amount)}<ChevronDown className="h-4 w-4 text-muted-foreground group-open:rotate-180" /></span>
      </summary>
      <ul className="space-y-1 pb-2 text-xs text-muted-foreground">
        {row.entries.map(entry => <li key={entry.id} className="flex justify-between gap-2"><span>{date(entry.date)}{entry.note && ` · ${entry.note}`}</span><span className="shrink-0">{naira(Number(entry.amount))}</span></li>)}
      </ul>
    </details>
  ));

  return (
    <section className="space-y-3 rounded-2xl bg-card p-4 shadow-card" data-where-money-goes>
      <div>
        <h3 className="flex items-center gap-1.5 font-display text-sm font-bold"><Wallet className="h-4 w-4" /> Where money is going</h3>
        <p className="text-xs text-muted-foreground">This month · {date(report.from)} – {date(report.to)}</p>
      </div>
      <div className="space-y-1">
        <div className="flex justify-between gap-2 text-sm font-bold"><h4>Paid this month</h4><span>{naira(report.paid)}</span></div>
        {paidRows.slice(0, compact ? 3 : paidRows.length)}
        {compact && paidRows.length > 3 && <details><summary className="cursor-pointer py-2 text-xs font-bold text-primary">More paid expenses</summary>{paidRows.slice(3)}</details>}
      </div>
      <div className="space-y-1 border-t border-border pt-2">
        <div className="flex justify-between gap-2 text-sm font-bold"><h4>Still owed or expected</h4><span>{naira(report.expectedTotal)}</span></div>
        {report.expected.map(row => (
          <details key={row.label} className="group">
            <summary className="flex min-h-9 cursor-pointer list-none items-center justify-between gap-2 text-sm [&::-webkit-details-marker]:hidden">
              <span>{row.label}</span><span className="flex shrink-0 items-center gap-2">{naira(row.amount)}<ChevronDown className="h-4 w-4 text-muted-foreground group-open:rotate-180" /></span>
            </summary>
            <p className="pb-2 text-xs text-muted-foreground">{row.detail}</p>
          </details>
        ))}
      </div>
    </section>
  );
}
