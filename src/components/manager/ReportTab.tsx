import { useMemo, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useShopLaundryVersion } from '@/hooks/use-shop-laundry';
import { change, monthInsights, verdict, type Compared } from '@/lib/month-insights';
import type { ManagerState } from './useManager';
import { beforeShopStarted, monthWindow } from '@/lib/service-breakeven';

/**
 * One month on one page, the way an accountant would go through it: what came
 * in, what it cost, what each piece earns, who the customers are, when they
 * come, and what is still on the shelf. Owner and manager only, like the rest
 * of this screen.
 */

const naira = (value: number) => `${value < 0 ? '−' : ''}₦${Math.abs(Math.round(value)).toLocaleString()}`;
const MAX_BACK = 11;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-border bg-card p-4">
      <h3 className="text-[10px] uppercase tracking-wide font-black text-muted-foreground mb-2">{title}</h3>
      {children}
    </section>
  );
}

function Row({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5 border-b border-border/50 last:border-0">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-right">
        <span className={`text-sm font-display font-bold tabular-nums ${tone || 'text-foreground'}`}>{value}</span>
        {sub && <span className="block text-[10px] text-muted-foreground">{sub}</span>}
      </span>
    </div>
  );
}

function versus(figure: Compared, label: string, money = true): string {
  const pct = change(figure);
  const before = money ? naira(figure.before) : String(figure.before);
  return pct === null ? `${label}: nothing yet` : `${pct >= 0 ? '+' : '−'}${Math.abs(pct)}% · ${label} ${before}`;
}

export default function ReportTab({ s }: { s: ManagerState }) {
  const { store } = s;
  const [back, setBack] = useState(0);
  const version = useShopLaundryVersion();
  const at = useMemo(() => { const now = new Date(); return new Date(now.getFullYear(), now.getMonth() - back, 15); }, [back]);
  const r = useMemo(() => monthInsights(store, at), [store, at, version]);
  // A month before the shop came into the app has nothing to count, so it shows no profit or loss.
  const notStarted = beforeShopStarted(store, monthWindow(at));

  const prev = r.sameDays ? `${r.previousLabel}, same days` : r.previousLabel;
  const unit = r.laundry ? 'pieces' : 'items';
  const busiest = Math.max(1, ...r.days.map(day => day.visits));
  const quietest = r.days.filter(day => day.visits > 0).sort((a, b) => a.visits - b.visits)[0];
  const totalIn = r.byMethod.cash + r.byMethod.transfer + r.byMethod.other;

  return (
    <div className="space-y-3 animate-fade-in text-left">
      <div className="flex items-center justify-between gap-2">
        <button aria-label="Earlier month" disabled={back >= MAX_BACK || notStarted} onClick={() => setBack(value => value + 1)}
          className="w-9 h-9 rounded-full border border-border bg-card flex items-center justify-center disabled:opacity-30">
          <ChevronLeft className="w-4 h-4" />
        </button>
        <div className="text-center">
          <p className="font-display font-black text-base text-foreground">{r.label}</p>
          <p className="text-[10px] text-muted-foreground">{r.isCurrent ? 'So far this month' : 'Whole month'}</p>
        </div>
        <button aria-label="Later month" disabled={back === 0} onClick={() => setBack(value => value - 1)}
          className="w-9 h-9 rounded-full border border-border bg-card flex items-center justify-center disabled:opacity-30">
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>

      {notStarted ? (
        <Section title="Shop not started yet">
          <p className="text-xs text-foreground leading-relaxed">Your shop wasn't in StoreFlow this month, so there is nothing to count: no sales, no rent, no wages.</p>
        </Section>
      ) : <>
      <Section title="In short">
        <p className={`font-display font-black text-2xl tabular-nums ${!r.report.costsLearning && r.profit < 0 ? 'text-destructive' : 'text-foreground'}`}>
          {r.report.costsLearning ? 'Costs still being learnt' : naira(r.profit)}
        </p>
        <p className="text-[11px] text-muted-foreground">Rough profit after rent, wages and supplies</p>
        <p className="text-xs text-foreground mt-2 leading-relaxed">{verdict(r)}</p>
      </Section>

      <Section title="Money">
        <Row label="Work taken in" value={naira(r.workTakenIn.now)} sub={versus(r.workTakenIn, prev)} />
        <Row label="Money received" value={naira(r.received.now)} sub={versus(r.received, prev)} />
        {r.report.owed > 0 && <Row label="Still owed on this month's work" value={naira(r.report.owed)} tone="text-warning" />}
        {totalIn > 0 && (
          <Row label="Paid by" value={`${Math.round((r.byMethod.transfer / totalIn) * 100)}% transfer`}
            sub={`Cash ${naira(r.byMethod.cash)} · Transfer ${naira(r.byMethod.transfer)}${r.byMethod.other ? ` · Not recorded ${naira(r.byMethod.other)}` : ''}`} />
        )}
        <Row label={r.laundry ? 'Drop-offs' : 'Checkouts'} value={String(r.visits.now)} sub={versus(r.visits, prev, false)} />
        <Row label={r.laundry ? 'Pieces' : 'Items sold'} value={String(r.units.now)} sub={versus(r.units, prev, false)} />
      </Section>

      <Section title="Costs">
        <Row label="Running the shop" value={naira(r.report.fixedCosts)} sub="Rent, wages and bills for the month" />
        {r.laundry && <Row label="Supplies used" value={r.report.costsLearning ? 'Still learning' : naira(r.report.variableCosts)} sub="Soap, nylon, light and fuel for these pieces" />}
        {r.spending.length > 0 && (
          <div className="mt-3">
            <p className="text-[10px] uppercase font-black text-muted-foreground mb-1">Money spent, by type</p>
            {r.spending.map(row => <Row key={row.label} label={row.label} value={naira(row.amount)} sub={row.note} />)}
          </div>
        )}
      </Section>

      {r.lines.length > 0 && (
        <Section title={r.laundry ? 'Each piece' : 'What sells'}>
          <div className="grid grid-cols-[1fr_auto_auto_auto] gap-x-3 gap-y-1.5 text-xs">
            <span className="text-[10px] text-muted-foreground">{r.laundry ? 'Service' : 'Item'}</span>
            <span className="text-[10px] text-muted-foreground text-right">{unit}</span>
            <span className="text-[10px] text-muted-foreground text-right">Price each</span>
            <span className="text-[10px] text-muted-foreground text-right">Keeps each</span>
            {r.lines.slice(0, 8).map(line => (
              <div key={line.name} className="contents">
                <span className="text-foreground truncate">{line.name}</span>
                <span className="text-right tabular-nums">{line.units}</span>
                <span className="text-right tabular-nums">{naira(line.price)}</span>
                <span className="text-right tabular-nums font-bold">{line.margin === null ? '—' : naira(line.margin)}</span>
              </div>
            ))}
          </div>
          {r.laundry && <p className="text-[10px] text-muted-foreground mt-2">Keeps each is the price less soap, nylon, light and fuel.</p>}
          {r.breakEvenUnits !== null && (
            <p className="text-[11px] text-muted-foreground mt-3 leading-relaxed">
              To cover rent, wages and bills the shop needs about <span className="font-bold text-foreground">{r.breakEvenUnits} {unit}</span> a month.
              {r.units.now >= r.breakEvenUnits ? ` ${r.label.split(' ')[0]} has passed that.` : ` ${r.units.now} so far.`}
            </p>
          )}
        </Section>
      )}

      {r.customers.total > 0 && (
        <Section title="Customers">
          <Row label="Customers this month" value={String(r.customers.total)}
            sub={`${r.customers.returning} came back · ${r.customers.total - r.customers.returning} new`} />
          <Row label="Spend per customer" value={naira(r.customers.spendEach)}
            sub={r.customers.spendEachBefore ? `${prev}: ${naira(r.customers.spendEachBefore)}` : undefined} />
          <Row label="All customers so far" value={String(r.customers.everTotal)} sub={`${r.customers.everOnce} came only once`} />
          {r.customers.quiet.length > 0 && (
            <div className="mt-3">
              <p className="text-[10px] uppercase font-black text-muted-foreground mb-1">Regulars who stopped coming</p>
              {r.customers.quiet.map(person => (
                <Row key={person.name + person.lastAt} label={person.name} value={new Date(person.lastAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
                  sub={`Last visit · ${person.visits} visits in all`} />
              ))}
            </div>
          )}
        </Section>
      )}

      {r.visits.now > 0 && (
        <Section title="Busy days">
          <div className="space-y-1.5">
            {r.days.map(day => (
              <div key={day.day} className="flex items-center gap-2 text-xs">
                <span className="w-9 text-muted-foreground">{day.day.slice(0, 3)}</span>
                <div className="flex-1 h-2.5 rounded-sm bg-surface-2 overflow-hidden">
                  <div className="h-full bg-primary/80" style={{ width: `${(day.visits / busiest) * 100}%` }} />
                </div>
                <span className="w-16 text-right tabular-nums text-muted-foreground">{naira(day.value)}</span>
              </div>
            ))}
          </div>
          <p className="text-[11px] text-muted-foreground mt-3 leading-relaxed">
            {r.topHours && <>Most {r.laundry ? 'drop-offs' : 'sales'} come between <span className="font-bold text-foreground">{r.topHours}</span>. </>}
            {quietest && <>{quietest.day} is the quietest day.</>}
          </p>
        </Section>
      )}

      {r.uncollected && r.uncollected.count > 0 && (
        <Section title="Ready, not collected">
          <Row label="Bundles waiting" value={String(r.uncollected.count)} sub={`${r.uncollected.pieces} pieces worth ${naira(r.uncollected.value)}`} />
          <Row label="Not paid on them" value={naira(r.uncollected.unpaid)} tone={r.uncollected.unpaid > 0 ? 'text-warning' : undefined} />
          <Row label="Waiting over 2 weeks" value={String(r.uncollected.over14)} sub={r.uncollected.over30 ? `${r.uncollected.over30} over a month` : undefined} />
        </Section>
      )}

      {r.gaps.length > 0 && (
        <Section title="Check these records">
          <ul className="space-y-1.5">
            {r.gaps.map(gap => <li key={gap} className="text-xs text-foreground leading-relaxed">{gap}</li>)}
          </ul>
          <p className="text-[10px] text-muted-foreground mt-2">The figures above are only as right as what was recorded.</p>
        </Section>
      )}
      </>}
    </div>
  );
}
