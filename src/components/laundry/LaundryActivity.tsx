import { useEffect, useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { IssueSheet } from './LaundryIssues';
import { LAUNDRY_ISSUES_CHANGED, periodIssueActivity, readLaundryIssueCache, syncLaundryIssues } from '@/lib/laundry-issues';
import { piecesHandedBack, type PeriodBundle } from '@/lib/period-report';

export default function LaundryActivity({ code, bundles, from, to, dates }: {
  code: string; bundles: PeriodBundle[]; from: number; to: number; dates: string;
}) {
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
  const pickup = useMemo(() => piecesHandedBack(bundles, from, to), [bundles, from, to]);
  const row = 'flex min-h-11 w-full items-center justify-between gap-3 py-2 text-sm';
  return (
    <section aria-label="Laundry activity" className="divide-y divide-border rounded-xl border border-border px-3">
      <div className={row}><span>Pieces handed back</span><strong>{pickup.pieces}{pickup.unknown > 0 && ' confirmed'}</strong></div>
      {pickup.unknown > 0 && <p className="py-1 text-xs text-muted-foreground">Piece count missing on {pickup.unknown} collected {pickup.unknown === 1 ? 'order' : 'orders'}.</p>}
      <button type="button" className={row} onClick={() => setShowIssues(true)}>
        Orders with issues <strong className="flex items-center gap-1 text-primary">{orders.size}<ChevronRight size={16} aria-hidden /></strong>
      </button>
      <div className={row}><span>Repeat work</span><strong>{rewashed} rewashed · {reironed} re-ironed</strong></div>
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
