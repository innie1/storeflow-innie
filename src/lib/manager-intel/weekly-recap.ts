import { StoreData } from '@/types/store';
import { periodStart, shiftPeriod } from '@/lib/period-report';
import { unitsCounter } from '@/lib/inventory-sale-math';

// ─── Weekly Recap ──────────────────────────────────────────────────────────
// A short "how last week went" summary — gated behind Settings > Flow >
// Weekly Recaps, since it was previously a toggle with nothing behind it.
export interface WeeklyRecap {
  weekLabel: string;
  revenue: number;
  profit: number;
  salesCount: number;
  revenuePctVsPrevWeek: number | null;
  bestSeller: string | null;
}

export function generateWeeklyRecap(store: StoreData, now: number = Date.now()): WeeklyRecap | null {
  if (store.sales.length === 0) return null;

  /*
   * The last whole week, Monday to Sunday, against the whole week before it.
   * Two finished weeks are a fair comparison as they stand. It used to run
   * Sunday to Saturday while Clothes and money ran Monday to Sunday, so the
   * shop had two different figures both called "last week".
   */
  const thisWeek = periodStart('week', now);
  const weekStart = new Date(shiftPeriod('week', thisWeek, -1));
  const weekEnd = new Date(thisWeek);
  const prevWeekStart = new Date(shiftPeriod('week', thisWeek, -2));

  const lastWeekSales = store.sales.filter(s => {
    const d = new Date(s.date);
    return d >= weekStart && d < weekEnd;
  });
  if (lastWeekSales.length === 0) return null;

  const prevWeekSales = store.sales.filter(s => {
    const d = new Date(s.date);
    return d >= prevWeekStart && d < weekStart;
  });

  const revenue = lastWeekSales.reduce((sum, s) => sum + s.total, 0);
  const profit = lastWeekSales.reduce((sum, s) => sum + s.profit, 0);
  const prevRevenue = prevWeekSales.reduce((sum, s) => sum + s.total, 0);
  const revenuePctVsPrevWeek = prevRevenue > 0 ? Math.round(((revenue - prevRevenue) / prevRevenue) * 100) : null;

  // By product, in its own unit: single pieces and cartons of one product are one product.
  const units = unitsCounter(store.products);
  const names = new Map(store.products.map(p => [p.id, p.name]));
  const tally = new Map<string, number>();
  lastWeekSales.forEach(s => {
    const name = names.get(s.productId) || s.productName;
    tally.set(name, (tally.get(name) || 0) + units(s));
  });
  const best = [...tally.entries()].sort((a, b) => b[1] - a[1])[0];

  return {
    weekLabel: `${weekStart.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} – ${new Date(weekEnd.getTime() - 86400000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`,
    revenue,
    profit,
    // Customers served, not item lines.
    salesCount: new Set(lastWeekSales.map(s => s.transactionId || s.id)).size,
    revenuePctVsPrevWeek,
    bestSeller: best ? best[0] : null,
  };
}
