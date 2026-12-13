import { savingsPlans } from '@/lib/savings-book';
import { StoreData } from '@/types/store';
import { shopLaundryRecords } from '@/lib/shop-laundry';
import { receivedBetween, runningCostsBetween } from '@/lib/money-figures';
import { isServiceFirstBusiness } from '@/lib/business-runtime';
import { getPendingSummary } from '@/lib/store-data';
import { daysAgo } from './dates';
import { forecastDay, FORECAST_DAY } from '@/lib/forecast-calendar';
import { computeStockForecasts } from './stock';


// ─── Store Health (6-factor per spec) ─────────────────────────────────────────
export interface HealthScore {
  overall: number;
  learning: boolean;
  waiting: number;
  scoredJobs: number;
  hasSavings: boolean;
  revenue: number;     // 25%
  profit: number;      // 25%
  inventory: number;   // 15%
  expense: number;     // 15%
  savings: number;     // 10%
  debt: number;        // 10%
  // legacy compat
  sales: number;
  label: string;
  details: Record<string, string>;
}

/** Work taken in, for the shops that keep no stock. */
export function serviceRecords(store: StoreData) {
  const accessCode = String((store as { accessCode?: string }).accessCode || '');
  if (!accessCode) return [];
  try {
    return shopLaundryRecords(accessCode);
  } catch {
    return [];
  }
}

/**
 * Store Health as a shop sees it: the score, and the last seven days' money.
 *
 * The card worked these out for itself and Flow worked out its own - a score
 * made up from a few stock counts, and profit before any costs - so asking
 * Flow how the store was doing gave a different number from the card on the
 * same screen. Both read this now.
 */
export interface StoreHealthFigures {
  health: HealthScore;
  score: number;
  label: string;
  /** Money received, last 7 days. */
  revenue: number;
  /** Running costs, last 7 days, with piece work counted when approved. */
  expenses: number;
  /** Sales profit less those costs. */
  profit: number;
}

export function storeHealthFigures(store: StoreData, now: number = Date.now()): StoreHealthFigures {
  const money = weeklyMoney(store, now);
  const health = healthScore(store, now, money);
  return { ...money, health, score: health.overall, label: health.label };
}

function weeklyMoney(store: StoreData, now: number) {
  const from = forecastDay(now) - 6 * FORECAST_DAY;
  const to = now + 1;
  const revenue = receivedBetween(store, from, to);
  const expenses = runningCostsBetween(store, from, to);
  const gross = store.sales.reduce((sum, sale) => {
    const at = Date.parse(sale.date);
    return at >= from && at < to ? sum + (Number(sale.profit) || 0) : sum;
  }, 0);
  return { from, to, revenue, expenses, profit: gross - expenses };
}

export function healthScore(store: StoreData, now = Date.now(), money = weeklyMoney(store, now)): HealthScore {
  const { revenue: rev7, expenses: exp7, profit: netProfit7 } = money;
  const revPrev = receivedBetween(store, money.from - 7 * FORECAST_DAY, money.to - 7 * FORECAST_DAY);

  // 25%: Revenue Performance
  let revenueScore = 50;
  if (revPrev > 0) {
    const growth = (rev7 - revPrev) / revPrev;
    revenueScore = Math.max(0, Math.min(100, 60 + growth * 150));
  } else if (rev7 > 0) revenueScore = 65;
  const revDetail = revPrev > 0
    ? `Revenue ${rev7 >= revPrev ? '↑' : '↓'} ${Math.abs(((rev7 - revPrev) / revPrev) * 100).toFixed(1)}% vs the same days last week`
    : rev7 > 0 ? `₦${rev7.toLocaleString()} this week` : 'No sales this week';

  // 25%: Profit Performance
  /*
   * After running costs - the same profit Store Health shows on its card.
   * Sales profit alone is the whole payment for a laundry, so the margin read
   * 100% for every service shop whatever it spent.
   */
  let profitScore = 50;
  if (rev7 > 0) { const margin = netProfit7 / rev7; profitScore = Math.max(0, Math.min(100, margin * 200)); }
  const profDetail = rev7 > 0 ? `${((netProfit7 / rev7) * 100).toFixed(1)}% margin after costs` : 'No sales data';

  // 15%: Inventory Health
  // Previously: healthy = quantity > threshold, score = healthy/total. This
  // treated a dead product sitting fully stocked the same as your best
  // seller, and a store with 20 stocked-but-unsold SKUs could show ~100%
  // "health" while its 2 actual best sellers were completely out of stock.
  // Now: reuses the same velocity-aware urgency data as the restock
  // suggestions (so the two features can't disagree), and weights each
  // product by how much of your recent sales it actually represents —
  // a fast seller going critical hurts the score much more than a slow
  // mover being low, and a slow mover being low barely moves it at all.
  const activeProducts = store.products.filter(p => !p.discontinued);
  const total = activeProducts.length;
  let inventoryScore = 100;
  let invDetail = 'No products in catalog yet';

  // A shop that keeps no stock cannot be scored on it. A laundry was having
  // 15% of its health decided by an inventory it does not have, and told
  // "All 0 products well-stocked". What it lives or dies by is whether work
  // goes back on the day it was promised, so that is what is measured here.
  const serviceShop = isServiceFirstBusiness(store);
  let waiting = 0;
  let scoredJobs = 0;
  if (serviceShop) {
    const records = serviceRecords(store);
    let onTime = 0;
    for (const record of records) {
      if (record.runStatus === 'awaiting_pickup') continue;
      if (record.workflowStage === 'ready') waiting++;
      const due = Date.parse(record.promisedFor || '');
      if (!(due >= money.from && due <= now)) continue;
      const ready = (record.stageHistory || []).filter(step => step.stage === 'ready').slice(-1)[0];
      const readyAt = Date.parse(ready?.at || (!record.stageTimeFromOrderEdit && record.workflowStage === 'ready' ? record.stageUpdatedAt || '' : ''));
      if (!Number.isFinite(readyAt) && (record.workflowStage === 'ready' || record.workflowStage === 'collected')) continue;
      scoredJobs++;
      if (readyAt <= due) onTime++;
    }
    inventoryScore = scoredJobs ? Math.round(100 * onTime / scoredJobs) : 0;
    invDetail = scoredJobs ? `${onTime} of ${scoredJobs} ready on time` : records.length ? 'No measurable deadlines this week' : 'Nothing taken in yet';
  } else if (total > 0) {
    const forecasts = computeStockForecasts(store);
    const last30 = store.sales.filter(s => new Date(s.date) >= daysAgo(30));
    const sold30ByProduct = new Map<string, number>();
    last30.forEach(s => sold30ByProduct.set(s.productId, (sold30ByProduct.get(s.productId) || 0) + s.quantity));

    // Additive smoothing so untested/new products still count a little,
    // instead of being invisible to the score until they've sold something.
    const SMOOTHING = 1;
    const weighted = forecasts.map(f => {
      const unitsSold30 = sold30ByProduct.get(f.product.id) || 0;
      const weight = unitsSold30 * f.product.sellingPrice + SMOOTHING;
      const points = f.product.quantity === 0 ? 0 : f.urgency === 'critical' ? 25 : f.urgency === 'soon' ? 65 : 100;
      return { weight, points, urgency: f.urgency, isOut: f.product.quantity === 0 };
    });
    const totalWeight = weighted.reduce((s, w) => s + w.weight, 0) || 1;
    inventoryScore = Math.round(weighted.reduce((s, w) => s + w.points * (w.weight / totalWeight), 0));

    const outOfStock = weighted.filter(w => w.isOut).length;
    const critical = forecasts.filter(f => f.urgency === 'critical' && f.product.quantity > 0).length;
    const soon = forecasts.filter(f => f.urgency === 'soon').length;
    if (outOfStock > 0) invDetail = `${outOfStock} product${outOfStock === 1 ? '' : 's'} out of stock right now`;
    else if (critical > 0) invDetail = `${critical} fast-moving product${critical === 1 ? '' : 's'} about to run out`;
    else if (soon > 0) invDetail = `${soon} product${soon === 1 ? '' : 's'} running low, none urgent yet`;
    else invDetail = `All ${total} products well-stocked`;
  }

  // 15%: Expense Control
  let expenseScore = 80;
  if (rev7 > 0) { const ratio = exp7 / rev7; expenseScore = Math.max(0, Math.min(100, 100 - ratio * 60)); }
  const expDetail = rev7 > 0 ? `Expenses = ${((exp7 / rev7) * 100).toFixed(0)}% of revenue` : exp7 > 0 ? `₦${exp7.toLocaleString()} expenses this week` : 'No expenses recorded';

  // 10%: Savings Progress
  let savingsScore = 50;
  const plans = savingsPlans(store).filter(g => !g.archivedAt && g.amount > 0);
  const sg = plans.length ? { amount: plans.reduce((n,g) => n + g.amount, 0), saved: plans.reduce((n,g) => n + Math.min(g.saved,g.amount), 0) } : undefined;
  if (sg && sg.amount > 0) { savingsScore = Math.min(100, Math.round((sg.saved / sg.amount) * 100)); }
  const savDetail = sg ? `₦${sg.saved.toLocaleString()} / ₦${sg.amount.toLocaleString()} saved` : 'No savings goal set';

  // 10%: Customer Debt Management
  let debtScore = 80;
  const pendSum = getPendingSummary(store);
  if (pendSum.totalOwed > 0 && rev7 > 0) {
    const debtRatio = pendSum.totalOwed / (rev7 * 4);
    debtScore = Math.max(0, Math.min(100, 100 - debtRatio * 80));
  } else if (pendSum.totalOwed === 0) debtScore = 100;
  const debtDetail = pendSum.totalOwed > 0 ? `₦${pendSum.totalOwed.toLocaleString()} outstanding · ${pendSum.overdue.length} overdue` : 'No outstanding debts';

  const hasSavings = !!sg && sg.amount > 0;
  const workWeight = !serviceShop || scoredJobs ? 15 : 0;
  const savingsWeight = hasSavings ? 10 : 0;
  const learning = rev7 <= 0 && revPrev <= 0 && scoredJobs === 0;
  const overall = learning ? 0 : Math.round((revenueScore * 25 + profitScore * 25 + inventoryScore * workWeight +
    expenseScore * 15 + savingsScore * savingsWeight + debtScore * 10) / (75 + workWeight + savingsWeight));
  const label = learning ? 'Still learning' : overall >= 80 ? 'Great Performance' : overall >= 60 ? 'Healthy' : overall >= 40 ? 'Average' : 'Needs Attention';

  return {
    overall, learning, waiting, scoredJobs, hasSavings,
    revenue: Math.round(revenueScore),
    profit: Math.round(profitScore),
    inventory: inventoryScore,
    expense: Math.round(expenseScore),
    savings: savingsScore,
    debt: debtScore,
    sales: Math.round(revenueScore), // legacy compat
    label,
    details: { revenue: revDetail, profit: profDetail, inventory: invDetail, expense: expDetail, savings: savDetail, debt: debtDetail },
  };
}
