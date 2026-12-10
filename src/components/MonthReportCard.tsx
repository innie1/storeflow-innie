import { useMemo, useState } from 'react';
import { useShopLaundryVersion } from '@/hooks/use-shop-laundry';
import { ChevronDown } from 'lucide-react';
import type { StoreData } from '@/types/store';
import {
  monthHistory,
  monthReport,
  type MonthReport,
} from '@/lib/service-month-report';

/**
 * How the month went, and the months before it.
 *
 * A shop that never closes its books cannot tell a good month from a busy one.
 * The summary is a sentence rather than a table, because the figures only
 * matter once somebody knows what they add up to - the table is there
 * underneath for anyone who wants it.
 */

interface Props {
  store: StoreData;
  canSeeMoney: boolean;
}

const money = (value: number) => `₦${Math.round(value).toLocaleString()}`;

function Row({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <span className={`text-xs font-display font-black ${tone || ''}`}>{value}</span>
    </div>
  );
}

export default function MonthReportCard({ store, canSeeMoney }: Props) {
  const [open, setOpen] = useState(false);
  const [showing, setShowing] = useState<string | null>(null);

  const laundryVersion = useShopLaundryVersion();
  const thisMonth = useMemo(() => monthReport(store), [store, laundryVersion]);

  /*
   * Past months, worked out again from the shop's records with today's rules
   * (monthHistory), so a fix reaches last month too and a new phone sees the
   * shop's whole history. Only a month whose records are gone falls back to
   * the copy filed earlier.
   */
  const history = useMemo<MonthReport[]>(() => monthHistory(store), [store, laundryVersion]);

  if (!canSeeMoney) return null;

  const shown = showing ? history.find(entry => entry.key === showing) || thisMonth : thisMonth;
  const isCurrent = shown.key === thisMonth.key;
  /*
   * A month filed before revenue meant money received. Its `revenue` was the
   * price of the work, and a closed month is never rewritten, so it is shown
   * under the name of what it actually counted.
   */
  const legacy = typeof (shown as Partial<MonthReport>).workTakenIn !== 'number';

  return (
    <div className="rounded-2xl border border-border bg-card p-4 text-left">
      <button onClick={() => setOpen(value => !value)} className="w-full flex items-start justify-between gap-3 text-left">
        <div className="min-w-0">
          <p className="text-[10px] uppercase font-black text-muted-foreground">
            {isCurrent ? 'This month so far' : shown.label}
          </p>
          <p className={`font-display font-black text-xl mt-1 ${!shown.costsLearning && shown.profit < 0 ? 'text-destructive' : 'text-foreground'}`}>
            {shown.costsLearning ? 'Still learning costs' : shown.profit < 0 ? `−${money(Math.abs(shown.profit))}` : money(shown.profit)}
          </p>
        </div>
        <ChevronDown className={`w-4 h-4 text-muted-foreground shrink-0 mt-1 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {/* The sentence first. The figures only mean something once somebody
          knows what they add up to. */}
      {shown.costsLearning ? (
        <div className="mt-2">
          <Row label="Received" value={money(shown.revenue)} />
          <Row label="Recorded spending" value={money(shown.recordedSpending ?? 0)} />
          <Row label="Estimated profit" value="Still learning costs" />
        </div>
      ) : (
        <p className="text-[11px] text-muted-foreground mt-1.5 leading-relaxed">{shown.summary}</p>
      )}

      {open && (
        <div className="mt-3 pt-3 border-t border-border">
          <Row label={legacy ? 'Work taken in' : 'Money received'} value={money(shown.revenue)} />
          <Row label="Running the shop" value={`−${money(shown.fixedCosts)}`} />
          <Row label="Doing the washing" value={shown.costsLearning ? 'Still learning costs' : `−${money(shown.variableCosts)}`} />
          <Row
            label={shown.costsLearning ? 'Estimated profit' : shown.profit < 0 ? 'Short by' : 'Kept'}
            value={shown.costsLearning ? 'Still learning costs' : money(Math.abs(shown.profit))}
            tone={shown.costsLearning ? 'text-muted-foreground' : shown.profit < 0 ? 'text-destructive' : 'text-success'}
          />

          <div className="mt-2 pt-2 border-t border-border/60">
            <Row label="Drop-offs" value={String(shown.jobs)} />
            <Row label="Pieces" value={String(shown.pieces)} />
            <Row label="Average drop-off" value={money(shown.averageJob)} />
            {!legacy && <Row label="Work taken in" value={money(shown.workTakenIn)} />}
            {!legacy && shown.owed > 0 && <Row label="Not paid yet" value={money(shown.owed)} tone="text-warning" />}
            <Row
              label="Costs covered on"
              value={shown.targetUncertain ? 'Full target still uncertain' : shown.breakEvenOn ? new Date(shown.breakEvenOn).toLocaleDateString() : 'Not yet'}
            />
          </div>

          {history.length > 0 && (
            <div className="mt-3 pt-3 border-t border-border">
              <p className="text-[10px] uppercase font-black text-muted-foreground mb-1.5">Earlier months</p>
              <div className="flex flex-wrap gap-1.5">
                <button
                  onClick={() => setShowing(null)}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-display font-bold border ${
                    showing === null ? 'bg-primary text-primary-foreground border-primary' : 'bg-surface-2 border-border text-muted-foreground'
                  }`}
                >
                  This month
                </button>
                {history.map(entry => (
                  <button
                    key={entry.key}
                    onClick={() => setShowing(entry.key)}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-display font-bold border ${
                      showing === entry.key ? 'bg-primary text-primary-foreground border-primary' : 'bg-surface-2 border-border text-muted-foreground'
                    }`}
                  >
                    {entry.label.split(' ')[0]}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
