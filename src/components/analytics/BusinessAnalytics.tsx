import { laundryCharges } from '@/lib/laundry-charges';
import { debtAges, lateOrders, monthlyPieceProfit, workInProgress } from '@/lib/laundry-analysis-details';
import { DebtDetails, LateDetails, ProfitDetails, StageDetails } from './LaundryDetails';
import { useAnalysisClock } from '@/hooks/use-analysis-clock';
import { collectionTime } from '@/lib/period-report';
import { useEffect, useMemo, useState } from 'react';
import { useShopLaundryVersion } from '@/hooks/use-shop-laundry';
import { shopLaundryRecords } from '@/lib/shop-laundry';

import { isServiceFirstBusiness } from '@/lib/business-runtime';
import { ArrowLeft, BarChart3, CheckCircle2, ChevronRight, Clock, Eye, Globe2, RefreshCw, ShoppingBag, UserPlus, UserRound, Users, X, XCircle, type LucideIcon } from 'lucide-react';
import HandoverList from '@/components/laundry/HandoverList';
import { speedWindow, customerOf } from '@/lib/manager-intel';
import { CustomersCard, TopCustomersCard } from '@/components/manager/ServiceFiguresCards';
import { uncollectedBundles } from '@/lib/uncollected';
import { IssueSheet } from '@/components/laundry/LaundryIssues';
import { receivedBetween, receivedByChannel, waitingToCollect } from '@/lib/money-figures';
import { dayKey, describeDay, getDayHistory, recordDays, type DayRecord } from '@/lib/day-records';
import type { StoreData } from '@/types/store';
import LaundryFlowCard from '@/components/laundry/LaundryFlowCard';
import PeriodCompare from '@/components/laundry/PeriodCompare';
import AverageJobCard from '@/components/manager/AverageJobCard';
import DateField from '@/components/DateField';
import { useHeaderHeight } from '@/hooks/use-header-height';

// Calendar stretches, the same as the Revenue card: Monday to now, the 1st to now.
type Range = 'week' | 'month' | 'all';

function rangeStart(range: Range, now: number = Date.now()): number {
  if (range === 'all') return 0;
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  if (range === 'month') date.setDate(1);
  else date.setDate(date.getDate() - (date.getDay() + 6) % 7);
  return date.getTime();
}

type AnyRecord = Record<string, any>;

/** A figure, and - for anything measured over time - the stretch it covers. */
/** `onOpen` makes the figure a button: tapping it opens what is behind the number. */
type Card = { label: string; value: string | number; icon: LucideIcon; period?: string; onOpen?: () => void; openLabel?: string; note?: string };

/**
 * One figure on one line: name on the left, number on the right, a tap where
 * there is more. The value comes first in the markup so it stays the label's
 * neighbour; the grid puts it on the right.
 */
function FigureRow({ card, period }: { card: Card; period: string }) {
  const { label, value, period: stretch, onOpen, openLabel, note } = card;
  // The section heading already names the stretch; say only what it adds.
  const said = !stretch || stretch === period || stretch === 'Right now' || stretch.endsWith(period.toLowerCase());
  const extra = note || (label === 'Waiting to be collected' ? openLabel : said ? '' : stretch!.replace(period + ' · ', ''));
  const inside = <>
    <p className={`col-start-2 row-start-1 text-right font-display font-black text-base tabular-nums ${label === 'Waiting to be collected' ? 'text-primary' : ''}`}>{value}</p>
    <p className="col-start-1 row-start-1 text-sm">{label}</p>
    {extra && <p className="col-start-1 row-start-2 col-span-2 text-[11px] text-muted-foreground leading-snug">{extra}</p>}
    {onOpen && <ChevronRight className="col-start-3 row-start-1 w-4 h-4 text-muted-foreground" aria-hidden />}
  </>;
  const className = 'w-full grid grid-cols-[1fr_auto_1rem] items-center gap-x-2 px-4 py-3 text-left';
  return onOpen
    ? <button type="button" onClick={onOpen} className={className + ' active:bg-surface-2 transition-colors'}>{inside}</button>
    : <div className={className}>{inside}</div>;
}

function listFromStore(store: StoreData, names: string[]): AnyRecord[] {
  const root = store as any;
  const data = root.data || {};
  for (const name of names) {
    if (Array.isArray(root[name])) return root[name];
    if (Array.isArray(data[name])) return data[name];
  }
  return [];
}

function dateOf(row: AnyRecord): number {
  const value = row.created_at || row.createdAt || row.date || row.timestamp || row.updated_at;
  const t = value ? new Date(value).getTime() : NaN;
  return Number.isFinite(t) ? t : 0;
}



function isSuccessfulOrder(order: AnyRecord): boolean {
  const status = String(order.status || order.order_status || '').toLowerCase();
  return ['completed', 'complete', 'successful', 'success', 'delivered', 'collected', 'paid'].includes(status);
}

function customerKey(order: AnyRecord): string {
  return String(order.customer_uuid || order.customer_id || order.customerId || order.customer_phone || order.customerPhone || order.customer_name || order.customerName || `guest:${order.id || order.order_number || Math.random()}`);
}

/**
 * Work taken in over the counter, as order-shaped rows.
 *
 * This page read the online storefront and nothing else: QR scans, and orders
 * placed through the customer app. A laundry doing real business over a
 * counter saw seven of its eight cards read zero - no customers, no returning
 * buyers, no orders - because every walk-in bundle lives in its own record
 * store that nothing here ever opened.
 */
function walkInOrders(store: StoreData): AnyRecord[] {
  const accessCode = String((store as AnyRecord).accessCode || '');
  if (!accessCode) return [];
  let records: AnyRecord[] = [];
  try { records = shopLaundryRecords(accessCode) as unknown as AnyRecord[]; } catch { return []; }
  return records.map(record => ({
    id: record.clientRef,
    pieceCount: record.pieceCount,
    order_number: record.tagCode,
    customer_name: record.customerName,
    customer_phone: record.customerPhone,
    // The customer's own id first: one customer, one id, however many
    // numbers or spellings their bundles carry.
    customer_id: record.customerId || record.customerPhone || record.customerName,
    total: laundryCharges(record).laundry,
    // A bundle handed back is this trade's completed order.
    status: record.workflowStage === 'collected' ? 'collected' : String(record.workflowStage || 'received'),
    created_at: record.createdAt,
    collected_at: collectionTime(record),
    walkIn: true,
  }));
}

export default function BusinessAnalytics({ store, onBack }: { store: StoreData; onBack?: () => void }) {
  // The back arrow stays in reach while the page scrolls, just under the
  // app's own top bar: no scrolling all the way up to leave.
  const pinTop = useHeaderHeight();
  const [range, setRange] = useState<Range>('month');
  const isLaundry = String(store.businessType || store.storeType || '').toLowerCase() === 'laundry';
  // A laundry opens on its weeks: this week against last, and any week before.
  const [tab, setTab] = useState<'overview' | 'weeks' | 'days' | 'customers' | 'scans'>(isLaundry ? 'weeks' : 'overview');

  /*
   * The laundry's days, each recorded by its date. Brought up to date on
   * opening, so today is current and any day worked but never recorded is in.
   */
  const [days, setDays] = useState<DayRecord[]>(() => getDayHistory(String(store.accessCode || '')));
  const [pickedDay, setPickedDay] = useState('');
  // The Average job figure opens its weeks and months; it used to do nothing when tapped.
  const [detail, setDetail] = useState<'owed' | 'profit' | null>(null);
  const [showPickup, setShowPickup] = useState(false);
  const [showAverage, setShowAverage] = useState(false);
  // Ready on time and New customers open what is behind them the same way.
  const [sheet, setSheet] = useState<null | 'speed' | 'customers'>(null);
  // A long-running shop has hundreds of days: show a month, then more on a tap.
  const [dayCount, setDayCount] = useState(30);
  const laundryVersion = useShopLaundryVersion();
  // A bundle recorded while the page is open shows on its day straight away.
  useEffect(() => {
    if (isLaundry) setDays(recordDays(store));
  }, [store, isLaundry, laundryVersion]);

  const now = useAnalysisClock();
  const analytics = useMemo(() => {
    const scans = listFromStore(store, ['scanEvents', 'scan_events', 'qrScans', 'qr_scans']);
    const storefront = listFromStore(store, ['orders', 'customerOrders', 'customer_orders']);
    const online = isLaundry ? storefront.filter(order => {
      const status = String(order.status || order.order_status || '').trim().toLowerCase();
      return ['accepted', 'confirmed', 'preparing', 'processing', 'in progress', 'ready', 'out for delivery'].includes(status) || isSuccessfulOrder(order);
    }) : storefront;
    const walkIns = walkInOrders(store);
    // Both count. A shop can take work at the counter, through the storefront,
    // or both, and the page should describe the whole business either way.
    const orders = [...online, ...walkIns];
    const customers = listFromStore(store, ['customers']);
    const sales = Array.isArray((store as any).sales) ? (store as any).sales : [];

    const windowFrom = rangeStart(range, now);
    const windowTo = now + 1;
    const within = (t: number) => t >= windowFrom && t < windowTo;
    const filteredScans = scans.filter(s => within(dateOf(s)));
    const filteredOrders = orders.filter(o => (!isLaundry || dateOf(o) > 0) && within(dateOf(o)));
    const successful = filteredOrders.filter(isSuccessfulOrder);
    const guests = filteredOrders.filter(o => o.is_guest === true || o.isGuest === true || (!o.customer_uuid && !o.customer_id));

    /*
     * Each order's customer, worked out once. customerKey falls back to a
     * random id for an order with nothing to key on, so asking twice would
     * give two different people.
     */
    const keys = new Map<AnyRecord, string>();
    const keyFor = (order: AnyRecord) => {
      let key = keys.get(order);
      if (!key) { key = customerKey(order); keys.set(order, key); }
      return key;
    };

    // The stretch the buttons choose, so every money figure reads the same time.


    const customerMap = new Map<string, AnyRecord>();
    for (const order of orders) {
      if (dateOf(order) <= 0 || dateOf(order) > now) continue;
      const key = keyFor(order);
      const existing = customerMap.get(key) || {
        key,
        name: order.customer_name || order.customerName || 'Guest buyer',
        phone: order.customer_phone || order.customerPhone || '',
        guest: order.is_guest === true || order.isGuest === true || (!order.customer_uuid && !order.customer_id),
        orders: 0,
        successful: 0,
        spent: 0,
        lastPurchase: 0,
      };
      existing.orders += 1;
      if (isSuccessfulOrder(order)) existing.successful += 1;
      existing.lastPurchase = Math.max(existing.lastPurchase, dateOf(order));
      customerMap.set(key, existing);
    }

    /*
     * What each customer actually paid, from the payments themselves: a
     * laundry payment names its bundle and a storefront payment names its
     * order. This used to add up order prices, so a customer who owed for a
     * bundle was listed as having spent it.
     */
    const payerOf = new Map<string, string>();
    for (const order of orders) {
      if (order.walkIn) payerOf.set(`laundry-${order.id}`, keyFor(order));
      else if (order.id) payerOf.set(`order-${order.id}`, keyFor(order));
    }
    for (const sale of sales as AnyRecord[]) {
      if (dateOf(sale) > now) continue;
      const payer = payerOf.get(String(sale.pendingPaymentId || sale.transactionId || ''));
      const row = payer ? customerMap.get(payer) : undefined;
      if (row) row.spent += Number(sale.total) || 0;
    }

    const customerRows = [...customerMap.values()].sort((a, b) => b.spent - a.spent);
    const outstanding = (store.pendingPayments || [])
      .filter(payment => payment.status === 'pending')
      .reduce((sum, payment) => sum + Math.max(0, Number(payment.balance) || 0), 0);
    const seen = new Set<string>();
    const returning = new Set<string>();
    for (const order of orders.filter(o => dateOf(o) > 0 && dateOf(o) <= now &&
      !['cancelled','canceled','rejected'].includes(String(o.status).toLowerCase())).sort((a,b) => dateOf(a) - dateOf(b))) {
      const key = keyFor(order);
      if (within(dateOf(order)) && seen.has(key)) returning.add(key);
      seen.add(key);
    }
    const handbacks = orders.filter(order => {
      const at = order.walkIn ? order.collected_at : Date.parse(order.collected_at || order.delivered_at || '');
      return within(at);
    }).length;
    /*
     * Money received: payments in the window, by the day they were paid - the
     * same figure as the dashboard's Revenue card. This used to add up the
     * price of bundles handed back, paid or not, so it counted money that was
     * also sitting in "Still owed".
     */
    const revenue = receivedBetween(store, windowFrom, windowTo);
    // The price of the work taken in over the same window, paid or not.
    const workTakenIn = filteredOrders.reduce((sum, order) => sum + Number(order.total ?? order.amount ?? order.subtotal ?? 0), 0);
    const byChannel = receivedByChannel(store, windowFrom, windowTo);

    return {
      scans: filteredScans.length,
      uniqueScanners: new Set(filteredScans.map(s => String(s.visitor_id || s.visitorId || s.session_id || s.sessionId || s.ip_hash || s.id || 'unknown'))).size,
      averageJobs: orders.filter(o => dateOf(o) > 0 && dateOf(o) <= now).map(o => ({
        at: new Date(dateOf(o)).toISOString(), value: Number(o.total ?? o.amount ?? o.subtotal ?? 0), pieces: Number(o.pieceCount || 0),
      })),
      orders: filteredOrders.length,
      successful: isLaundry ? handbacks : successful.length,
      guests: guests.length,
      revenue,
      workTakenIn,
      // Work still in the shop and the money on it not realised yet - right
      // now, whichever stretch is chosen.
      waiting: waitingToCollect(store),
      pickup: isLaundry ? uncollectedBundles(store, now) : null,
      /*
       * Customers by their id. Over all time this is the customer book, the
       * same number the dashboard shows; over 7 or 30 days it is the
       * customers who brought work in during that stretch. It used to count
       * distinct phone numbers and names, and ignored the buttons.
       */
      customers: !isLaundry && range === 'all' ? customers.length : new Set(filteredOrders.map(keyFor)).size,
      returning: returning.size,
      customerRows,
      outstanding,
      // Merging the two sources answered "how much work came in" and lost
      // "where from" - which is the question an owner running a storefront
      // alongside a counter actually needs.
      counter: {
        orders: filteredOrders.filter(order => order.walkIn).length,
        revenue: byChannel.counter,
      },
      online: {
        orders: filteredOrders.filter(order => !order.walkIn).length,
        revenue: byChannel.online,
      },
      recentScans: [...filteredScans].sort((a, b) => dateOf(b) - dateOf(a)).slice(0, 20),
    };
  }, [store, range, laundryVersion, now, isLaundry]);

  // Ready on time and new customers, from the bundles as they stand.
  const service = useMemo(() => {
    if (!isLaundry) return null;
    let bundles: ReturnType<typeof shopLaundryRecords> = [];
    try { bundles = shopLaundryRecords(String(store.accessCode || '')); } catch { /* none readable */ }
    const from = rangeStart(range, now);
    const customers = new Map<string, { name: string; first: number; last: number }>();
    for (const bundle of bundles) {
      const at = new Date(bundle.createdAt).getTime();
      if (!Number.isFinite(at) || at > now) continue;
      const key = customerOf(bundle);
      const previous = customers.get(key);
      customers.set(key, { name: bundle.customerName || 'Customer', first: Math.min(previous?.first ?? at, at), last: Math.max(previous?.last ?? at, at) });
    }
    const active = [...customers.values()].filter(c => c.last >= from);
    return { bundles, from, speed: speedWindow(bundles, from, now + 1), fresh: active.filter(c => c.first >= from), returning: active.filter(c => c.first < from) };
  }, [store, isLaundry, laundryVersion, range, now]);

  const figures = useMemo(() => {
    if (!service) return null;
    try {
      return { owed: debtAges(store, service.bundles, now), profit: monthlyPieceProfit(store, service.bundles, now) };
    } catch { return null; } // Keep the rest of Analysis usable if local records cannot be read.
  }, [service, store, now]);

  const isService = isServiceFirstBusiness(store);
  // Said on every figure measured over time, so no number is read as a different stretch.
  const period = range === 'week' ? 'This week' : range === 'month' ? 'This month' : 'All time';
  const money = (value: number) => `₦${Math.round(value).toLocaleString()}`;
  // What a job is priced at: the work taken in, over the jobs it came from.
  const average = analytics.orders > 0 ? analytics.workTakenIn / analytics.orders : 0;

  /**
   * A shop that never uses the storefront has nothing to say about scans, and
   * eight cards of zero say only that the app is not watching the right thing.
   * The storefront cards appear once there is storefront activity to report.
   */
  const storefrontCards: Card[] = [
    { label: 'QR / Storefront scans', value: analytics.scans, icon: Eye },
    { label: 'Unique visitors', value: analytics.uniqueScanners, icon: Globe2 },
  ];

  const pickup = analytics.pickup;
  const remaining = pickup?.list.reduce((n,b) => n + b.pieceCount, 0) || 0;
  const serviceCards: Card[] = [
    { label: 'Jobs taken in', value: analytics.orders, icon: ShoppingBag },
    { label: 'Handed back', value: analytics.successful, icon: CheckCircle2, period: 'Collected ' + period.toLowerCase() },
    { label: 'Customers served', value: analytics.customers, icon: Users, period },
    { label: 'Came back again', value: analytics.returning, period: 'Returned ' + period.toLowerCase(), icon: RefreshCw },
    { label: 'Money received', value: money(analytics.revenue), icon: BarChart3, period },
    { label: 'Work taken in', value: money(analytics.workTakenIn), icon: BarChart3, period },
    pickup ? {
      label: 'Waiting to be collected',
      value: remaining + (remaining === 1 ? ' piece' : ' pieces') + (pickup.list.some(b => !b.originalPieces) ? ' + unknown' : ''),
      icon: ShoppingBag,
      period: 'Ready for pickup now',
      openLabel: 'Balance owed on ' + (pickup.count === 1 ? 'this order' : 'these orders') + ' · ' +
        (pickup.list.some(b => b.balanceUnknown) ? (pickup.toPay ? money(pickup.toPay) + ' + unknown' : 'Unknown') : money(pickup.toPay)),
      onOpen: () => setShowPickup(true),
    } : {
      label: 'Waiting to be collected',
      value: money(analytics.waiting.value),
      icon: ShoppingBag,
      period: analytics.waiting.unpaid > 0 ? `Right now · ${money(analytics.waiting.unpaid)} not paid yet` : 'Right now',
    },
    { label: 'Average job', value: money(average), icon: BarChart3, period, ...(isLaundry ? { onOpen: () => setShowAverage(true), openLabel: 'See weeks and months' } : {}) },
    ...(service ? [
      {
        label: 'Ready on time',
        value: service.speed.onTimeShare !== null ? `${service.speed.onTimeShare}%` : '—',
        icon: Clock,
        period: service.speed.promised > 0 ? `${period} · ${service.speed.onTime} of ${service.speed.promised}` : period + ' · no measured deadlines',
        onOpen: () => setSheet('speed'),
        openLabel: 'See late orders',
      },
      {
        label: 'New customers',
        value: service.fresh.length,
        icon: UserPlus,
        period,
        onOpen: () => setSheet('customers'),
        openLabel: 'See new and returning',
      },
    ] as Card[] : []),
    // A balance, not a flow: what is owed right now, whichever stretch is chosen.
    ...(figures ? [
      { label: 'Money owed', value: money(figures.owed.total), icon: UserRound, period: 'Right now', note: 'By customers who have taken their clothes',
        onOpen: () => setDetail('owed'), openLabel: 'See by due date' },
      { label: 'Profit per piece', value: figures.profit.perPiece == null ? '—' : money(figures.profit.perPiece),
        icon: BarChart3, period: 'This month · estimated', onOpen: () => setDetail('profit'), openLabel: 'See calculation' },
    ] : []),
    { label: 'Still owed', value: money(analytics.outstanding), icon: UserRound, period: 'Right now' },
  ];

  const retailCards: Card[] = [
    { label: 'Orders received', value: analytics.orders, icon: ShoppingBag },
    { label: 'Successful orders', value: analytics.successful, icon: CheckCircle2 },
    { label: 'Guest buyers', value: analytics.guests, icon: UserRound },
    { label: 'Customers', value: analytics.customers, icon: Users, period },
    { label: 'Returning buyers', value: analytics.returning, icon: RefreshCw },
    // All money received, in the shop and online - it used to be online order totals only.
    { label: 'Revenue', value: money(analytics.revenue), icon: BarChart3, period },
  ];

  /*
   * Clothes and money, at the top of a laundry's page, already says what came
   * in, what was paid, what is owed and what was collected. Only what it does
   * not say stays here.
   */
  const saidInClothesAndMoney = ['Jobs taken in', 'Work taken in', 'Still owed', 'Money received'];
  const laundryCards = serviceCards.filter(card => !saidInClothesAndMoney.includes(card.label));

  const cards = [
    ...(analytics.scans > 0 || !isService ? storefrontCards : []),
    ...(isLaundry ? laundryCards : isService ? serviceCards : retailCards),
  ];

  const whereTheWorkComesFrom = (analytics.online.orders > 0 || analytics.scans > 0) && (
          <section className="rounded-2xl border border-border bg-card p-5">
            <h2 className="font-display font-bold">Where the work comes from</h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              {isService ? 'Brought to the counter, or booked through your storefront.' : 'Sold in the shop, or ordered through your storefront.'}
            </p>
            <div className="space-y-3 mt-4">
              {([
                [isService ? 'At the counter' : 'In the shop', analytics.counter.orders, analytics.counter.revenue],
                ['Through your storefront', analytics.online.orders, analytics.online.revenue],
              ] as [string, number, number][]).map(([label, count, revenue]) => {
                const total = analytics.counter.orders + analytics.online.orders;
                const share = total > 0 ? Math.round((count / total) * 100) : 0;
                return (
                  <div key={label}>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-sm text-foreground">{label}</span>
                      <span className="text-xs text-muted-foreground">
                        <b className="text-foreground">{count}</b> · {money(revenue)}
                      </span>
                    </div>
                    <div className="h-1.5 mt-1.5 rounded-full bg-surface-2 overflow-hidden">
                      <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${share}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
            {analytics.scans > 0 && (
              <p className="text-[11px] text-muted-foreground mt-4 leading-snug">
                {analytics.scans} scan{analytics.scans === 1 ? '' : 's'} turned into {analytics.online.orders} order
                {analytics.online.orders === 1 ? '' : 's'}
                {analytics.scans > 0 ? ` — ${Math.round((analytics.online.orders / analytics.scans) * 100)}% of the people who looked.` : '.'}
              </p>
            )}
          </section>
        );

  return (
    <div className="animate-fade-in space-y-4 pb-8">
      {onBack && (
        <div className="sticky z-20 w-fit py-1.5 -mt-2 -mb-2" style={{ top: pinTop }} data-back-bar>
          <button onClick={onBack} aria-label="Back to home" className="w-8 h-8 rounded-lg border border-border bg-card shadow-sm flex items-center justify-center active:scale-95 transition">
            <ArrowLeft className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {([['week', 'This week'], ['month', 'This month'], ['all', 'Lifetime']] as [Range, string][]).map(([id, label]) => <button key={id} onClick={() => setRange(id)} className={`px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap border ${range === id ? 'bg-primary text-primary-foreground border-primary' : 'bg-card border-border'}`}>{label}</button>)}
      </div>
      <p className="text-xs text-muted-foreground">{range === 'all' ? 'Lifetime' : new Date(rangeStart(range, now)).toLocaleDateString('en-GB', {weekday:'short',day:'numeric',month:'short'})} – {new Date(now).toLocaleDateString('en-GB', {weekday:'short',day:'numeric',month:'short'})} · so far</p>


      {isLaundry && <LaundryFlowCard store={store} range={range} now={now} />}

      {isLaundry ? <>
        {/* What needs the owner today, apart from the stretch picked above. */}
        <section className="rounded-2xl border border-border bg-card divide-y divide-border" aria-label="Right now">
          <h3 className="px-4 pt-3 pb-2 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Right now</h3>
          {cards.filter(card => card.period === 'Right now' || card.label === 'Waiting to be collected').map(card => <FigureRow key={card.label} card={card} period={period} />)}
        </section>
        <section className="rounded-2xl border border-border bg-card divide-y divide-border" aria-label={period}>
          <h3 className="px-4 pt-3 pb-2 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">{period}</h3>
          {cards.filter(card => card.period !== 'Right now' && card.label !== 'Waiting to be collected').map(card => <FigureRow key={card.label} card={card} period={period} />)}
        </section>
      </> : <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {cards.map(({ label, value, icon: Icon, period: stretch, onOpen, openLabel }) => {
          if (pickup && label === 'Waiting to be collected') {
            return <button key={label} type="button" onClick={onOpen}
              className="col-span-2 rounded-2xl border border-primary bg-card p-4 text-left">
              <h3 className="font-display text-base font-bold">{label}</h3>
              <span className="mt-2 flex items-center justify-between text-2xl font-black text-primary">{value}<ChevronRight aria-hidden /></span>
              <p className="text-sm text-muted-foreground">{stretch}</p>
              <p className="mt-3 border-t border-border pt-3 text-sm font-bold">{openLabel}</p>
            </button>;
          }
          const inside = (
            <>
              <span className="flex items-center justify-between">
                <Icon className="w-4 h-4 text-primary" />
                {onOpen && <ChevronRight className="w-4 h-4 text-muted-foreground" />}
              </span>
              <p className="font-display font-black text-2xl mt-2">{value}</p>
              <p className="text-[11px] text-muted-foreground mt-1 leading-tight">{label}</p>
              {stretch && <p className="text-[10px] text-muted-foreground/70 mt-0.5">{stretch}</p>}
              {onOpen && <p className="text-[10px] text-primary font-bold mt-1">{openLabel || 'See more'}</p>}
            </>
          );
          return onOpen
            ? <button key={label} type="button" onClick={onOpen} className="rounded-2xl border border-border bg-card p-4 text-left active:bg-surface-2 transition-colors">{inside}</button>
            : <div key={label} className="rounded-2xl border border-border bg-card p-4">{inside}</div>;
        })}
      </div>}

      {figures && detail && <IssueSheet title={detail === 'owed' ? 'Money owed' : 'Profit per piece'} onClose={() => setDetail(null)}>
        {detail === 'owed' ? <DebtDetails data={figures.owed} /> : <ProfitDetails data={figures.profit} />}
      </IssueSheet>}
      {showPickup && pickup && <IssueSheet title="Waiting to be collected" onClose={() => setShowPickup(false)}>
        {!pickup.count && <p>No orders waiting for pickup.</p>}
        {pickup.list.map(bundle => <article key={bundle.clientRef} className="rounded-xl border border-border bg-surface-2 p-4 space-y-2">
          <h4 className="font-bold">{bundle.customerName} · Order {bundle.tagCode || bundle.clientRef}</h4>
          {bundle.shelfLocation && <p className="text-primary">Shelf {bundle.shelfLocation}</p>}
          {bundle.items?.length && bundle.items.reduce((n,item) => n + item.remaining, 0) === bundle.pieceCount
            ? bundle.items.map(item => <div key={item.garment}><b>{item.garment}</b>
              <p>Ready originally · {item.total}</p><p>Already collected · {item.collected}</p><p>Still here · {item.remaining}</p></div>)
            : <div><p>Ready originally · {bundle.originalPieces || 'Unknown'}</p><p>Already collected · {bundle.collectedPieces}</p><p>Still here · {bundle.pieceCount || 'Unknown'}</p></div>}
          <p className="border-t border-border pt-2 font-bold">Order balance · {bundle.balanceUnknown ? 'Unknown' : money(bundle.balance)}</p>
        </article>)}
      </IssueSheet>}

      {showAverage && (
        <div className="fixed inset-0 z-[60] bg-background/80 backdrop-blur-sm flex items-end sm:items-center justify-center" onClick={() => setShowAverage(false)}>
          <div className="w-full max-w-md max-h-[85vh] overflow-y-auto bg-card border border-border rounded-t-3xl sm:rounded-3xl p-4 pb-8 animate-slide-up" onClick={event => event.stopPropagation()}>
            <div className="flex justify-end -mb-1">
              <button type="button" onClick={() => setShowAverage(false)} aria-label="Close" className="p-1.5 text-muted-foreground"><X className="w-5 h-5" /></button>
            </div>
            <AverageJobCard store={store} acceptedJobs={analytics.averageJobs} startWith={range === 'week' ? 'week' : 'month'} bare />
          </div>
        </div>
      )}

      {sheet && (
        <div className="fixed inset-0 z-[60] bg-background/80 backdrop-blur-sm flex items-end sm:items-center justify-center" onClick={() => setSheet(null)}>
          <div className="w-full max-w-md max-h-[85vh] overflow-y-auto bg-card border border-border rounded-t-3xl sm:rounded-3xl p-4 pb-8 animate-slide-up space-y-5" onClick={event => event.stopPropagation()} data-figure-sheet={sheet}>
            <div className="flex justify-end -mb-3">
              <button type="button" onClick={() => setSheet(null)} aria-label="Close" className="p-1.5 text-muted-foreground"><X className="w-5 h-5" /></button>
            </div>
            {service && (sheet === 'speed' ? <section><h3>Ready on time · {period}</h3>
              <p>{service.speed.onTime} on time · {service.speed.late} late</p><p>{service.speed.finished - service.speed.promised} finished without a recorded deadline</p>
              {service.speed.hoursToReady !== null && <p>Median time to ready · {Math.round(service.speed.hoursToReady)} hours</p>}
              <StageDetails data={workInProgress(service.bundles, now)} />
              <LateDetails data={lateOrders(service.bundles, service.from, now)} period={period} />
            </section> :
              <section><h3>Customers · {period}</h3><p>{service.fresh.length} new · {service.returning.length} returning</p>
                {service.fresh.map((c,i) => <p key={i}>{c.name} · First visit {new Date(c.first).toLocaleDateString()}</p>)}</section>)}

          </div>
        </div>
      )}

      {isLaundry && whereTheWorkComesFrom}

      {/* A laundry's overview is Clothes and money, and it has no scans to list until somebody scans. */}
      <div className={`grid gap-2 ${isLaundry && analytics.scans > 0 ? 'grid-cols-4' : 'grid-cols-3'}`}>
        {([
          ...(isLaundry ? [['weeks', 'Week & month'] as const, ['days', 'Day by day'] as const] : [['overview', 'Overview'] as const]),
          ['customers', 'Customers'],
          ...(isLaundry && analytics.scans === 0 ? [] : [['scans', 'Scan activity'] as const]),
        ] as const).map(([id, label]) => <button key={id} onClick={() => setTab(id)} className={`p-3 rounded-xl border text-xs font-bold ${tab === id ? 'border-primary bg-primary/10 text-primary' : 'border-border bg-card'}`}>{label}</button>)}
      </div>

      {tab === 'overview' && <div className="grid md:grid-cols-2 gap-3">
        <section className="rounded-2xl border border-border bg-card p-5">
          <h2 className="font-display font-bold">Customer journey</h2>
          <div className="space-y-3 mt-4">
            {[[isService ? 'Found you online' : 'Scanned storefront', analytics.scans], [isService ? 'Brought work in' : 'Placed an order', analytics.orders], [isService ? 'Handed back' : 'Successful purchase', analytics.successful], ['Bought more than once', analytics.returning]].map(([label, value]) => <div key={label as string} className="flex items-center justify-between gap-3"><span className="text-sm text-muted-foreground">{label}</span><b className="font-display">{value as number}</b></div>)}
          </div>
        </section>
        {whereTheWorkComesFrom}

        <section className="rounded-2xl border border-border bg-card p-5">
          <h2 className="font-display font-bold">What this means</h2>
          <div className="space-y-3 mt-4 text-sm text-muted-foreground">
            <p><b className="text-foreground">Guest buyers:</b> customers who ordered without a linked customer account.</p>
            <p><b className="text-foreground">Returning buyers:</b> customers who placed another order during the selected period.</p>
            <p><b className="text-foreground">Successful orders:</b> orders that reached a completed/paid/delivered state.</p>
            <p><b className="text-foreground">Unique visitors:</b> best-effort distinct visitor/session identifiers from recorded scan events.</p>
          </div>
        </section>
      </div>}

      {tab === 'weeks' && isLaundry && <PeriodCompare store={store} now={now} />}

      {tab === 'days' && isLaundry && (() => {
        const today = dayKey(new Date());
        const naira = (value: number) => `₦${Math.round(value).toLocaleString()}`;
        const shown = pickedDay ? days.filter(day => day.key === pickedDay) : days.slice(0, dayCount);
        const more = pickedDay ? 0 : days.length - shown.length;
        return (
          <section className="rounded-2xl border border-border bg-card overflow-hidden">
            <div className="p-4 border-b border-border space-y-3">
              <h2 className="font-display font-bold">Day by day</h2>
              <DateField
                value={pickedDay}
                max={today}
                onChange={setPickedDay}
                placeholder="Go to a date"
                ariaLabel="Go to a date"
                clearable
              />
            </div>
            {shown.length === 0 ? (
              <div className="p-8 text-center text-sm text-muted-foreground">
                {pickedDay ? `Nothing was recorded on ${describeDay(pickedDay)}.` : 'No days recorded yet.'}
                {pickedDay && <button type="button" onClick={() => setPickedDay('')} className="block mx-auto mt-2 text-primary font-bold text-xs">Show every day</button>}
              </div>
            ) : (
              <div className="divide-y divide-border">
                {shown.map(day => (
                  <div key={day.key}><div className="p-4 flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-bold text-sm">{describeDay(day.key)}{day.key === today ? ' · so far' : ''}</p>
                      <p className="text-xs text-muted-foreground">
                        {day.bundlesIn} {day.bundlesIn === 1 ? 'bundle' : 'bundles'} in · {day.piecesIn} {day.piecesIn === 1 ? 'piece' : 'pieces'}
                        {day.workTakenIn > 0 ? ` · ${naira(day.workTakenIn)} of work` : ''}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-display font-black text-sm text-success">{naira(day.received)}</p>
                      <p className="text-[11px] text-muted-foreground">
                        received{day.owedOnDay > 0 ? ` · ${naira(day.owedOnDay)} not paid` : ''}
                      </p>
                    </div>
                  </div>
                    {!!day.handovers?.length && <details className="px-4 pb-3"><summary className="cursor-pointer text-sm font-semibold">{day.handovers.reduce((n,v) => n + (v.count ?? 0), 0)} pieces handed back{day.handovers.some(v => v.count === null) ? ' · some quantities unknown' : ''}</summary><HandoverList visits={day.handovers} /></details>}
                  </div>
                ))}
                {pickedDay && (
                  <button type="button" onClick={() => setPickedDay('')} className="w-full p-3 text-xs font-bold text-primary">Show every day</button>
                )}
                {more > 0 && (
                  <button type="button" onClick={() => setDayCount(count => count + 30)} className="w-full p-3 text-xs font-bold text-primary">
                    Show {Math.min(30, more)} more {Math.min(30, more) === 1 ? 'day' : 'days'}
                  </button>
                )}
              </div>
            )}
          </section>
        );
      })()}

      {tab === 'customers' && isLaundry && (
        <div className="grid md:grid-cols-2 gap-3 items-start">
          <section className="rounded-2xl border border-border bg-card p-4"><CustomersCard store={store} bare /></section>
          <section className="rounded-2xl border border-border bg-card p-4"><TopCustomersCard store={store} bare /></section>
        </div>
      )}
      {tab === 'customers' && <section className="rounded-2xl border border-border bg-card overflow-hidden">
        <div className="p-4 border-b border-border"><h2 className="font-display font-bold">Customer purchase history</h2><p className="text-xs text-muted-foreground mt-1">See how often each buyer successfully purchased.</p></div>
        {analytics.customerRows.length === 0 ? <div className="p-8 text-center text-sm text-muted-foreground">No order customer history is available yet.</div> : <div className="divide-y divide-border">{analytics.customerRows.slice(0, 50).map(c => <div key={c.key} className="p-4 flex items-center gap-3"><div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center text-primary font-black">{c.guest ? 'G' : String(c.name).slice(0, 1).toUpperCase()}</div><div className="flex-1 min-w-0"><p className="font-bold text-sm truncate">{c.name}</p><p className="text-xs text-muted-foreground truncate">{c.guest ? 'Guest buyer' : c.phone || 'Customer'} · {c.orders} order{c.orders === 1 ? '' : 's'}</p></div><div className="text-right"><p className="font-display font-black text-sm">{c.successful} successful</p><p className="text-xs text-primary">₦{Math.round(c.spent).toLocaleString()}</p></div></div>)}</div>}
      </section>}

      {tab === 'scans' && <section className="rounded-2xl border border-border bg-card overflow-hidden">
        <div className="p-4 border-b border-border"><h2 className="font-display font-bold">QR / storefront activity</h2><p className="text-xs text-muted-foreground mt-1">Recorded visits to the customer storefront.</p></div>
        {analytics.recentScans.length === 0 ? <div className="p-8 text-center text-sm text-muted-foreground">No scan events have been recorded yet.</div> : <div className="divide-y divide-border">{analytics.recentScans.map((s, i) => <div key={s.id || i} className="p-4 flex items-center justify-between"><div><p className="font-bold text-sm">{s.purpose === 'storefront_visit' ? 'Storefront visit' : s.kind === 'qr' ? 'QR scan' : 'Store visit'}</p><p className="text-xs text-muted-foreground">{dateOf(s) ? new Date(dateOf(s)).toLocaleString() : 'Unknown time'}</p></div><span className="text-xs font-bold text-primary">{s.matched === false ? 'Not matched' : 'Matched'}</span></div>)}</div>}
      </section>}
    </div>
  );
}
