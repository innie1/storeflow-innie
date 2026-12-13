import type { StoreData } from '@/types/store';
import { repeatWorkCost } from '@/lib/repeat-work-cost';
import { useEffect, useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { IssueSheet } from './LaundryIssues';
import { LAUNDRY_ISSUES_CHANGED, periodIssueActivity, readLaundryIssueCache, syncLaundryIssues } from '@/lib/laundry-issues';
import HandoverList from './HandoverList';
import { handoverVisits } from '@/lib/laundry-handover-report';
import { type PeriodBundle } from '@/lib/period-report';

export default function LaundryActivity({ store, code, bundles, from, to, dates }: {
  store?: StoreData; code: string; bundles: PeriodBundle[]; from: number; to: number; dates: string;
}) {
  const [showCost, setShowCost] = useState(false);
  const [showIssues, setShowIssues] = useState(false);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const refresh = () => { void syncLaundryIssues(code, true).catch(() => {}); };
    const changed = (event: Event) => {
      if ((event as CustomEvent<string>).detail === code) setVersion(value => value + 1);
    };
    window.addEventListener(LAUNDRY_ISSUES_CHANGED, changed);
    window.addEventListener('online', refresh);
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', refresh);
      window.removeEventListener(LAUNDRY_ISSUES_CHANGED, changed);
    };
  }, [code]);
  // A durable issue update increments the version independently of shop data.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const issues = useMemo(() => readLaundryIssueCache(code).issues, [code, version]);
  const { orders, rewashed, reironed } = useMemo(() => periodIssueActivity(issues, from, to), [issues, from, to]);
  const cost = useMemo(() => {
    if (!showCost || !store) return null;
    try { return repeatWorkCost(store, issues, from, to); }
    catch { return null; }
  }, [store, issues, from, to, showCost]);
  const money = (value: number | null) => value === null ? 'Unknown' : '₦' + value.toLocaleString();
  const visits = useMemo(() => handoverVisits(bundles, from, to), [bundles, from, to]);
  const pickup = { pieces: visits.reduce((n,v) => n + (v.count ?? 0), 0), unknown: visits.filter(v => v.count === null).length };
  const row = 'flex min-h-11 w-full items-center justify-between gap-3 py-2 text-sm';
  return (
    <section aria-label="Laundry activity" className="divide-y divide-border rounded-xl border border-border px-3">
      <details><summary className={row + " cursor-pointer"}><span>Pieces handed back</span><strong>{pickup.pieces}{pickup.unknown > 0 && ' confirmed'} ›</strong></summary>{visits.length ? <HandoverList visits={visits} /> : <p>No pickups recorded.</p>}</details>
      {pickup.unknown > 0 && <p className="py-1 text-xs text-muted-foreground">Piece count missing on {pickup.unknown} collected {pickup.unknown === 1 ? 'order' : 'orders'}.</p>}
      <button type="button" className={row} onClick={() => setShowIssues(true)}>
        Orders with issues <strong className="flex items-center gap-1 text-primary">{orders.size}<ChevronRight size={16} aria-hidden /></strong>
      </button>
      <button type="button" className={row} onClick={() => setShowCost(true)}>
        <span>Repeat work</span><strong>{rewashed} rewashed · {reironed} re-ironed</strong><ChevronRight size={16} aria-hidden />
      </button>
      {showCost && <IssueSheet title="Repeat work" onClose={() => setShowCost(false)}>
        <p className="text-sm text-muted-foreground">Resolved {dates}</p>
        <div className={row}>Rewashed <b>{rewashed} pieces</b></div>
        <div className={row}>Re-ironed <b>{reironed} pieces</b></div>
        {!cost ? <p>Cost estimate unavailable.</p> : <>
          <div className={row}>Soap <b>{money(cost.soap)}</b></div>
          <div className={row}>Power <b>{money(cost.power)}</b></div>
          <div className={row}>Ironing labour <b>{money(cost.labour)}</b></div>
          <div className={row + ' border-t border-border font-bold'}>Estimated extra cost
            <span>{cost.complete ? money(cost.known) : cost.known ? money(cost.known) + ' + unknown' : 'Unknown'}</span>
          </div>
          <p className="text-xs text-muted-foreground">Uses measured soap use, power per washing or ironing step and average approved ironing pay per piece. No extra expense or wages are recorded.</p>
          {cost.orders.size > 0 && <details>
            <summary className="cursor-pointer py-3 text-primary">See affected orders</summary>
            {Array.from(cost.orders, ([ref, item]) => <p key={ref} className="py-2 text-sm">
              {item.code} · {item.washed} rewashed · {item.ironed} re-ironed
            </p>)}
          </details>}
        </>}
      </IssueSheet>}
      {showIssues && <IssueSheet title="Orders with issues" onClose={() => setShowIssues(false)}>
        <p className="text-sm text-muted-foreground">Reported {dates}</p>
        {orders.size === 0 && <p>No issues reported in this period.</p>}
        {Array.from(orders, ([ref, entries]) => <article key={ref} className="rounded-xl border border-border p-3">
          <h4 className="font-bold">Order {entries[0].orderCode}</h4>
          {entries.map(issue => <p className="mt-2 text-sm" key={issue.id}>{issue.type} · {issue.noticedAt} · {issue.resolvedAt ? 'Resolved' : 'Open'}</p>)}
        </article>)}
      </IssueSheet>}
    </section>
  );
}
