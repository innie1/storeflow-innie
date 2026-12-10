import { StoreData } from '@/types/store';
import { isStockPurchase } from '@/lib/store-data';
import { startOfDay, daysBetween } from './dates';
import { FORECAST_DAY, forecastDay, forecastWeekday, forecastWindow } from '@/lib/forecast-calendar';
import { forecastExpenses } from '@/lib/forecast-expenses';

// ─── Daily series ─────────────────────────────────────────────────────────────
export interface DailyPoint {
  ts: number; label: string;
  /** Running costs only — stock purchases are tracked separately below. */
  revenue: number; profit: number; expenses: number; stockPurchases: number; salesCount: number;
}

export function dailySeries(store: StoreData, days: number, now: Date = new Date()): DailyPoint[] {
  const today = startOfDay(now);
  const buckets: DailyPoint[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today); d.setDate(today.getDate() - i);
    buckets.push({ ts: d.getTime(), label: d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), revenue: 0, profit: 0, expenses: 0, stockPurchases: 0, salesCount: 0 });
  }
  const minTs = buckets[0].ts;
  store.sales.forEach(s => {
    const d = startOfDay(new Date(s.date)).getTime();
    if (d < minTs) return;
    const b = buckets.find(x => x.ts === d);
    if (b) { b.revenue += s.total; b.profit += s.profit; b.salesCount += 1; }
  });
  (store.expenses || []).forEach(e => {
    const d = startOfDay(new Date(e.date)).getTime();
    if (d < minTs) return;
    const b = buckets.find(x => x.ts === d);
    // Paying a supplier is not overhead. Keeping it out of `expenses` is what
    // stops "your expenses are outstripping your sales" firing on a restock.
    if (b) {
      if (isStockPurchase(e)) b.stockPurchases += e.amount;
      else b.expenses += e.amount;
    }
  });
  return buckets;
}

export function lifetimeSeries(store: StoreData): DailyPoint[] {
  const start = startOfDay(new Date(store.createdAt));
  const days = Math.max(7, daysBetween(new Date(), start));
  return dailySeries(store, Math.min(days, 365));
}

// ─── Linear Regression ────────────────────────────────────────────────────────
export function linReg(values: number[]) {
  const n = values.length;
  if (n < 2) return { slope: 0, intercept: values[0] || 0 };
  const xs = values.map((_, i) => i);
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = values.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  xs.forEach((x, i) => { num += (x - meanX) * (values[i] - meanY); den += (x - meanX) ** 2; });
  const slope = den ? num / den : 0;
  const intercept = meanY - slope * meanX;
  return { slope, intercept };
}

/** Robust weekday baseline. One exceptional receipt cannot create a growth trend. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length ? (sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2) : 0;
}
function project(series: DailyPoint[], from: number, days: number, key: 'revenue' | 'profit'): number {
  let total = 0;
  for (let i = 0; i < days; i++) {
    const weekday = forecastWeekday(from + i * FORECAST_DAY);
    const same = series.filter(p => forecastWeekday(p.ts) === weekday);
    const sample = same.length >= 2 ? same : series;
    // With less than two weeks, a median can erase all sparse trading.
    total += series.length < 14
      ? sample.reduce((sum, p) => sum + p[key], 0) / Math.max(1, sample.length)
      : median(sample.map(p => p[key]));
  }
  return total;
}
export const MIN_BAND = 0.08;
export const MAX_BAND = 2;
/** All residuals count, including the newest days and exceptional receipts. */
export function projectionBand(daily: number[], horizonDays: number, totalSales: number): number {
  if (!daily.length || !daily.some(v => v !== 0)) return MAX_BAND;
  const centre = median(daily);
  const meanAbsolute = daily.reduce((sum, v) => sum + Math.abs(v), 0) / daily.length;
  const deviation = daily.reduce((sum, v) => sum + Math.abs(v - centre), 0) / daily.length;
  return Math.min(MAX_BAND, Math.max(MIN_BAND, deviation / Math.max(1, meanAbsolute),
    totalSales < 10 ? 0.8 : 0, daily.length < 14 ? 0.5 : 0,
    horizonDays > daily.length ? Math.sqrt(horizonDays / daily.length) * 0.25 : 0));
}
export interface Forecast {
  horizonDays: number; label: string;
  expectedRevenue: number;
  /** Gross margin, retained for existing saved prediction rows. */
  expectedProfit: number;
  expectedExpenses: number;
  expectedNetProfit: number;
  confidencePct: number;
  confidence: 'High' | 'Medium' | 'Low';
  historicalAccuracyPct: number | null;
  revenueLow: number; revenueHigh: number;
  profitLow: number; profitHigh: number;
  daysObserved: number;
  hasHistory: boolean;
  caveat?: string;
}
function history(store: StoreData, today: number): DailyPoint[] {
  const dates = [store.createdAt, ...(store.sales || []).map(s => s.date)].map(forecastDay).filter(d => Number.isFinite(d) && d < today);
  if (!dates.length) return [];
  const first = Math.max(today - 30 * FORECAST_DAY, dates.reduce((first, date) => Math.min(first, date), Infinity));
  const points: DailyPoint[] = [];
  for (let ts = first; ts < today; ts += FORECAST_DAY) points.push({ ts, label: '', revenue: 0, profit: 0, expenses: 0, stockPurchases: 0, salesCount: 0 });
  const byDay = new Map(points.map(p => [p.ts, p]));
  for (const sale of store.sales || []) {
    const p = byDay.get(forecastDay(sale.date));
    if (!p || !Number.isFinite(sale.total)) continue;
    p.revenue += sale.total;
    p.profit += Number.isFinite(sale.profit) ? sale.profit : 0;
    p.salesCount++;
  }
  return points;
}
/** Rolling checks train only on preceding completed days, with the same one-day gap as a live forecast. */
function calibration(series: DailyPoint[], days: number) {
  const errors: number[] = [];
  const absolute: number[] = [];
  for (let cut = 14; cut + 1 + days <= series.length; cut++) {
    const train = series.slice(0, cut);
    const target = series.slice(cut + 1, cut + 1 + days);
    const predicted = project(train, target[0].ts, days, 'revenue');
    const actual = target.reduce((s, p) => s + p.revenue, 0);
    if (!predicted && !actual) continue;
    absolute.push(Math.abs(predicted - actual));
    errors.push(Math.abs(predicted - actual) / Math.max(1, Math.abs(actual), Math.abs(predicted)));
  }
  return {
    accuracy: errors.length >= 3 ? Math.round(100 * (1 - errors.reduce((a, b) => a + b, 0) / errors.length)) : null,
    // Empirical 80th percentile error, a planning range rather than a probability guarantee.
    error: absolute.length ? [...absolute].sort((a, b) => a - b)[Math.min(absolute.length - 1, Math.ceil(absolute.length * 0.8) - 1)] : 0,
  };
}
export function forecastHorizon(store: StoreData, horizonDays: number, now: Date = new Date()): Forecast {
  const days = Number.isFinite(horizonDays) ? Math.max(1, Math.min(365, Math.floor(horizonDays))) : 7;
  const today = forecastDay(now);
  const series = history(store, today);
  const { from, to } = forecastWindow(now, days);
  const count = series.reduce((sum, p) => sum + p.salesCount, 0);
  const hasHistory = count > 0;
  const expectedRevenue = Math.max(0, project(series, from, days, 'revenue'));
  const expectedProfit = project(series, from, days, 'profit');
  const expectedExpenses = forecastExpenses(store, from, to, series[0]?.ts ?? today, today);
  const checked = calibration(series, days);
  // Compare residuals to the weekday pattern so regular closing days aren't treated as noise.
  const residuals = (key: 'revenue' | 'profit') => series.map(p => p[key] - project(series, p.ts, 1, key));
  const residualBand = (key: 'revenue' | 'profit') => {
    const residual = residuals(key);
    const scale = series.reduce((sum, p) => sum + Math.abs(p[key]), 0) / Math.max(1, series.length);
    return residual.reduce((sum, x) => sum + Math.abs(x), 0) / Math.max(1, series.length) / Math.max(1, scale);
  };
  const revenueBand = projectionBand(series.map(p => p.revenue), days, count);
  const profitBand = projectionBand(series.map(p => p.profit), days, count);
  const floor = Math.max(MIN_BAND, count < 10 ? 0.8 : 0, series.length < 14 ? 0.5 : 0, days > series.length ? Math.sqrt(days / Math.max(1, series.length)) * 0.25 : 0);
  const revenueSpread = Math.max(expectedRevenue * Math.max(floor, Math.min(revenueBand, residualBand('revenue'))), checked.error,
    residuals('revenue').reduce((sum, x) => sum + Math.abs(x), 0) / Math.max(1, series.length) * days);
  const profitSpread = Math.max(Math.abs(expectedProfit) * Math.max(floor, Math.min(profitBand, residualBand('profit'))),
    residuals('profit').reduce((sum, x) => sum + Math.abs(x), 0) / Math.max(1, series.length) * days);
  const confidencePct = checked.accuracy === null || !hasHistory ? 0 : Math.min(92, count < 10 ? 40 : 92, checked.accuracy);
  const label = ({1:'Tomorrow',7:'7 Days',14:'14 Days',30:'1 Month',90:'3 Months',180:'6 Months',365:'1 Year'} as Record<number,string>)[days] ?? `${days}d`;
  return {
    horizonDays: days, label, expectedRevenue, expectedProfit, expectedExpenses,
    expectedNetProfit: expectedProfit - expectedExpenses,
    confidencePct, confidence: confidencePct >= 80 ? 'High' : confidencePct >= 60 ? 'Medium' : 'Low',
    historicalAccuracyPct: hasHistory ? checked.accuracy : null,
    revenueLow: Math.max(0, expectedRevenue - revenueSpread), revenueHigh: expectedRevenue + revenueSpread,
    profitLow: expectedProfit - profitSpread, profitHigh: expectedProfit + profitSpread,
    daysObserved: hasHistory ? series.length : 0, hasHistory,
    caveat: !hasHistory ? 'Not enough completed sales history to forecast yet.' :
      `Based on your last ${series.length} days of activity, using completed days in Nigeria time. Only records available on this device are included; sync all shop devices first. ` +
      (days > series.length ? 'This horizon is longer than the observed history and cannot be checked yet. ' : '') +
      'Ranges are planning estimates. Known bills are included; costs without a due date are spread over time.',
  };
}
export interface ForecastCheck { from: number; to: number; predicted: number; low: number; high: number; actual: number; withinRange: boolean; errorPct: number; }
export interface ForecastTrackRecord { checks: ForecastCheck[]; accuracyPct: number | null; hits: number; }
/** Retrospective simulation from available records, NOT the saved prediction history. */
export function forecastTrackRecord(store: StoreData, horizonDays: number, now: Date = new Date(), rounds = 4): ForecastTrackRecord {
  const days = Math.max(1, Math.min(365, Math.floor(horizonDays) || 1));
  const today = forecastDay(now);
  const first = (store.sales || []).reduce((first, s) => { const date = forecastDay(s.date); return Number.isFinite(date) ? Math.min(first, date) : first; }, Infinity);
  const checks: ForecastCheck[] = [];
  for (let k = 1; k <= rounds; k++) {
    const from = today - k * days * FORECAST_DAY;
    const to = from + days * FORECAST_DAY;
    const madeOn = from - FORECAST_DAY;
    if (madeOn - first < 7 * FORECAST_DAY) break;
    const before = (date: string) => forecastDay(date) < madeOn;
    const then = { ...store, sales: store.sales.filter(s => before(s.date)), expenses: (store.expenses || []).filter(e => before(e.date)) };
    const made = forecastHorizon(then, days, new Date(madeOn));
    const actual = store.sales.filter(s => { const t = forecastDay(s.date); return t >= from && t < to; }).reduce((s, x) => s + (Number(x.total) || 0), 0);
    if (!made.hasHistory) continue;
    const errorPct = Math.abs(actual - made.expectedRevenue) / Math.max(1, Math.abs(actual), Math.abs(made.expectedRevenue)) * 100;
    checks.push({from,to,predicted:made.expectedRevenue,low:made.revenueLow,high:made.revenueHigh,actual,withinRange:actual >= made.revenueLow && actual <= made.revenueHigh,errorPct});
  }
  return { checks, accuracyPct: checks.length ? Math.round(checks.reduce((s,c) => s + Math.max(0,100-c.errorPct),0)/checks.length) : null, hits:checks.filter(c => c.withinRange).length };
}
export function forecast(store: StoreData, horizonDays: number) { return forecastHorizon(store, horizonDays); }
