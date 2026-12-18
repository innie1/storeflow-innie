import { useMemo } from 'react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { StoreData } from '@/types/store';
import { useShopLaundryVersion } from '@/hooks/use-shop-laundry';
import { shopLaundryRecords } from '@/lib/shop-laundry';
import { laundryFlow, type FlowBundle, type FlowPoint, type FlowRange } from '@/lib/laundry-flow';

/**
 * Clothes coming in and money coming in, on one line graph, and what that
 * means in words. First on a laundry's Analysis page, whose range buttons and
 * day-by-day list it shares rather than repeats.
 */

const naira = (value: number) => `₦${Math.round(value).toLocaleString()}`;

function shortNaira(value: number): string {
  if (value >= 1000000) return `₦${Number((value / 1000000).toFixed(2))}M`;
  // ₦2,500 is ₦2.5k: rounded to ₦3k, the scale would disagree with the figures.
  if (value >= 1000) return `₦${Number((value / 1000).toFixed(1))}k`;
  return `₦${Math.round(value)}`;
}

/** Money in the page's own colour; the clothes line stays quiet beside it. */
const COLORS = { clothes: 'hsl(var(--muted-foreground))', money: 'hsl(var(--primary))' };

function useBundles(store: StoreData): FlowBundle[] {
  const version = useShopLaundryVersion();
  return useMemo(() => {
    try {
      return shopLaundryRecords(String(store.accessCode || '')) as unknown as FlowBundle[];
    } catch {
      return [];
    }
    // The version says when the shop's bundles arrived or changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, version]);
}

function FlowTooltip({ active, payload }: { active?: boolean; payload?: { payload: FlowPoint }[] }) {
  const point = payload?.[0]?.payload;
  if (!active || !point) return null;
  return (
    <div className="rounded-lg border border-border bg-popover px-3 py-2 text-[11px] text-popover-foreground shadow-card">
      <p className="font-display font-bold">{point.label}</p>
      <p>Clothes in: {naira(point.broughtIn)} ({point.bundles} {point.bundles === 1 ? 'bundle' : 'bundles'}, {point.pieces} {point.pieces === 1 ? 'piece' : 'pieces'})</p>
      <p>Money received: {naira(point.moneyIn)}</p>
    </div>
  );
}

function ShareRow({ label, count, of, tone }: { label: string; count: number; of: number; tone: string }) {
  const share = of > 0 ? Math.round((count / of) * 100) : 0;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-foreground">{label}</span>
        <span className="text-muted-foreground tabular-nums"><b className="text-foreground">{share}%</b> · {count}</span>
      </div>
      <div className="h-1.5 mt-1 rounded-full bg-surface-2 overflow-hidden">
        <div className={`h-full rounded-full ${tone}`} style={{ width: `${share}%` }} />
      </div>
    </div>
  );
}

const PERIOD_WORDS: Record<FlowRange, string> = { '7d': 'Last 7 days', '30d': 'Last 30 days', week: 'This week', month: 'This month', all: 'So far' };

function FlowBox({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-xl bg-surface-2 px-2.5 py-2 min-w-0">
      <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground truncate">{label}</p>
      <p className={`font-display font-black text-base tabular-nums truncate ${tone || 'text-foreground'}`}>{value}</p>
    </div>
  );
}

export default function LaundryFlowCard({ store, range, now }: { store: StoreData; range: FlowRange; now?: number }) {
  const bundles = useBundles(store);
  const flow = useMemo(() => laundryFlow(store, bundles, range, now), [store, bundles, range, now]);
  const colors = COLORS;
  const hasFlow = flow.broughtIn > 0 || flow.moneyIn > 0;
  // Over a short stretch each point is a day worth seeing, and a single point
  // has no line to draw at all.
  const dot = flow.points.length <= 14 ? { r: 3 } : false;

  return (
    <section className="p-4 rounded-2xl bg-card shadow-card space-y-3 text-left" aria-label="Clothes and money">
      <h3 className="font-display font-bold text-sm">Clothes and money</h3>

      {/* The figure an owner asks first: money in, said once and large. */}
      {hasFlow && <div>
        <p className="text-[11px] text-muted-foreground">Money received</p>
        <p className="font-display font-black text-3xl tabular-nums">{naira(flow.moneyIn)}</p>
        {flow.moneyIn > flow.paidOnThese && <p className="text-[11px] text-muted-foreground leading-snug">Includes {naira(flow.moneyIn - flow.paidOnThese)} paid for older work.</p>}
      </div>}

      <div className="space-y-2" data-testid="flow-story">
        {/* Three boxes in place of two long sentences. Who paid is in the bars below. */}
        {flow.bundles > 0 ? (
          <>
            <p className="text-[11px] text-muted-foreground">
              {PERIOD_WORDS[flow.range]} · {flow.bundles} {flow.bundles === 1 ? 'bundle' : 'bundles'} brought in · {flow.pieces} {flow.pieces === 1 ? 'piece' : 'pieces'}
            </p>
            <div className="grid grid-cols-3 gap-2">
              {flow.unknownBundles || flow.charges.total > flow.broughtIn ? <>
                <FlowBox label="Laundry work" value={naira(flow.broughtIn)} />
                <FlowBox label="Paid on verified orders" value={naira(flow.paidOnThese)} tone="text-success" />
                <FlowBox label="Confirmed unpaid" value={naira(flow.owedOnThese)} />
              </> : <>
                <FlowBox label="Brought in" value={naira(flow.broughtIn)} />
                <FlowBox label={`Paid · ${flow.paidShare}%`} value={naira(flow.paidOnThese)} tone="text-success" />
                <FlowBox label="Not paid" value={naira(flow.owedOnThese)} tone={flow.owedOnThese > 0 ? 'text-destructive' : undefined} />
              </>}
            </div>
            {flow.charges.total > flow.broughtIn && <p className="text-xs">
              {flow.charges.pickup > 0 && <>Pickup fees {naira(flow.charges.pickup)} · </>}
              {flow.charges.delivery > 0 && <>Delivery fees {naira(flow.charges.delivery)} · </>}
              {flow.charges.other > 0 && <>Other fees {naira(flow.charges.other)} · </>}
              Total charged {naira(flow.charges.total)}
            </p>}
            {flow.waived > 0 && <p className="text-xs">Written off · {naira(flow.waived)}</p>}
            {flow.unknownBundles > 0 && <p className="text-xs text-warning">
              Payment unknown · {flow.unknownBundles} {flow.unknownBundles === 1 ? 'order' : 'orders'} · {naira(flow.unknownAmount)}
            </p>}
          </>
        ) : (
          flow.story.slice(0, 1).map(line => <p key={line} className="text-sm text-foreground leading-snug">{line}</p>)
        )}
      </div>

      {hasFlow && (
        <div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground mb-1">
            <span className="flex items-center gap-1.5"><span className="w-3 h-0.5 rounded" style={{ background: colors.clothes }} />Value of clothes brought in</span>
            <span className="flex items-center gap-1.5"><span className="w-3 h-0.5 rounded" style={{ background: colors.money }} />Money received</span>
          </div>
          <div className="h-40" role="img" aria-label={`Line graph by ${flow.unit}. ${flow.story.join(' ')}`}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={flow.points} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke="hsl(var(--border))" strokeOpacity={0.5} />
                <XAxis dataKey="label" tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} minTickGap={28} />
                <YAxis width={40} tickFormatter={shortNaira} tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} allowDecimals={false} />
                <Tooltip content={<FlowTooltip />} cursor={{ stroke: 'hsl(var(--border))' }} />
                <Line type="linear" dataKey="broughtIn" name="Value of clothes brought in" stroke={colors.clothes} strokeWidth={2} dot={dot} activeDot={{ r: 4 }} isAnimationActive={false} />
                <Line type="linear" dataKey="moneyIn" name="Money received" stroke={colors.money} strokeWidth={2} dot={dot} activeDot={{ r: 4 }} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {flow.bundles > 0 && (
        <details className="rounded-xl border border-border px-3 text-xs">
          <summary className="cursor-pointer py-2.5 font-bold">Who has paid <span className="float-right font-normal text-muted-foreground">{flow.paidInFull} of {flow.bundles} paid in full ›</span></summary>
          <div className="space-y-2 pb-3">
          <ShareRow label="Bundles paid in full" count={flow.paidInFull} of={flow.bundles} tone="bg-success" />
          <ShareRow label="Bundles part paid" count={flow.partPaid} of={flow.bundles} tone="bg-warning" />
          <ShareRow label="Bundles with nothing paid" count={flow.nothingPaid} of={flow.bundles} tone="bg-destructive" />

          <ShareRow label="Customers who have paid" count={flow.customersPaid} of={flow.customersBrought} tone="bg-success" />
          </div>
        </details>
      )}

      {store.staffDevice && (
        <p className="text-[11px] text-muted-foreground leading-snug">
          On a worker's phone the money shown is only what this phone took. The owner's phone has the whole shop's money.
        </p>
      )}
    </section>
  );
}
