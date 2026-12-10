import { useMemo, useState } from 'react';
import { forecastHorizon, forecastTrackRecord } from '@/lib/manager-intel';
import { Check, AlertCircle, ChevronDown } from 'lucide-react';
import RepaymentPredictionsCard from './RepaymentPredictionsCard';
import type { ManagerState } from './useManager';

const naira = (value: number) => `₦${Math.round(value).toLocaleString()}`;
/** Short money for small spaces: ₦77.5k, ₦1.2m. */
const short = (value: number) => {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}₦${+(abs / 1_000_000).toFixed(1)}m`;
  if (abs >= 1_000) return `${sign}₦${+(abs / 1_000).toFixed(1)}k`;
  return `${sign}₦${Math.round(abs)}`;
};
const day = (time: number) => new Date(time).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/** One figure: a small label, the amount, and one short line under it. */
function Figure({ label, value, note, tone }: { label: string; value: number; note: string; tone: string }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className={`font-display font-black text-lg leading-tight ${tone}`}>{naira(value)}</p>
      <p className="text-[10px] text-muted-foreground truncate">{note}</p>
    </div>
  );
}

/**
 * Flow's Forecast tab: one small card with what is likely to come in and how
 * close past forecasts came. The week-by-week list and the notes stay folded
 * under "Details" so the card stays short.
 */
export default function PredictionsTab({ s }: { s: ManagerState }) {
  const { store, setPredictionHistoryOpen, settings, horizons, forecastHorizonDays, setForecastHorizonDays, FORECAST_LABELS } = s;
  const [open, setOpen] = useState(false);
  const f = useMemo(() => forecastHorizon(store, forecastHorizonDays), [store, forecastHorizonDays]);
  const record = useMemo(() => forecastTrackRecord(store, forecastHorizonDays), [store, forecastHorizonDays]);
  const label = (FORECAST_LABELS[forecastHorizonDays] ?? `${forecastHorizonDays} days`).toLowerCase();
  const title = forecastHorizonDays === 1 ? 'Tomorrow' : `Next ${label.replace(/^1 /, '')}`;
  const unit = forecastHorizonDays === 1 ? 'days' : forecastHorizonDays === 7 ? 'weeks' : forecastHorizonDays === 30 ? 'months' : 'checks';
  // What is left once the shop's usual running costs are paid.
  const leftOver = f.expectedNetProfit;
  const closePct = record.accuracyPct ?? f.historicalAccuracyPct;
  const closeTone = closePct === null ? 'bg-surface-2 text-muted-foreground'
    : closePct >= 75 ? 'bg-success/15 text-success' : closePct >= 50 ? 'bg-warning/15 text-warning' : 'bg-destructive/15 text-destructive';
  // Oldest on the left, newest on the right, like a calendar.
  const ticks = [...record.checks].reverse();

  if (!settings.revenueForecasts && !settings.profitForecasts) {
    return (
      <div className="space-y-4 animate-fade-in">
        <p className="text-xs text-muted-foreground p-4 rounded-2xl bg-card shadow-card">Forecasts are turned off in Settings.</p>
        <RepaymentPredictionsCard store={store} />
      </div>
    );
  }

  return (
    <div className="space-y-4 animate-fade-in">
      {/* How far ahead, chosen once for the whole tab. */}
      <div className="flex gap-1.5 overflow-x-auto no-scrollbar -mx-1 px-1">
        {horizons.map(h => {
          const active = forecastHorizonDays === h;
          return (
            <button
              key={h}
              type="button"
              onClick={() => setForecastHorizonDays(h)}
              aria-pressed={active}
              className={`shrink-0 px-3 py-1.5 rounded-full border text-xs font-display font-bold whitespace-nowrap transition-all ${active ? 'border-primary text-primary bg-primary/10' : 'border-border/60 text-muted-foreground bg-card'}`}
            >
              {FORECAST_LABELS[h] ?? `${h}d`}
            </button>
          );
        })}
      </div>

      <div className="p-3.5 rounded-2xl bg-card shadow-card space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-display font-bold text-base">{title}</h3>
          <span className={`shrink-0 text-[11px] font-display font-bold px-2 py-0.5 rounded-full ${closeTone}`}>
            {closePct === null ? 'Too new to score' : `${closePct}% close`}
          </span>
        </div>

        {f.hasHistory ? (
          <div className="grid grid-cols-2 gap-3">
            {settings.revenueForecasts && (
              <Figure label="Money in" value={f.expectedRevenue} note={`${short(f.revenueLow)} – ${short(f.revenueHigh)}`} tone="text-primary" />
            )}
            {settings.profitForecasts && (
              <Figure label="After costs" value={leftOver} note="rent, staff, bills off" tone={leftOver < 0 ? 'text-destructive' : 'text-success'} />
            )}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Sell for a few days and a forecast will show here.</p>
        )}

        <button
          type="button"
          onClick={() => setOpen(o => !o)}
          aria-expanded={open}
          className="w-full flex items-center gap-1.5 pt-2 border-t border-border text-[11px]"
        >
          {ticks.length ? (
            <>
              <span className="text-muted-foreground">Last {ticks.length} {unit}</span>
              {ticks.map(check => check.withinRange
                ? <Check key={check.from} className="w-3.5 h-3.5 text-success" aria-label="close" />
                : <AlertCircle key={check.from} className="w-3.5 h-3.5 text-warning" aria-label="off" />)}
            </>
          ) : (
            <span className="text-muted-foreground">Not enough days to check yet</span>
          )}
          <span className="ml-auto flex items-center gap-0.5 font-display font-semibold text-primary">
            Details <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
          </span>
        </button>

        {open && (
          <div className="space-y-2">
            {record.checks.length > 0 && (
              <div>
                <p className="text-xs font-display font-bold mb-1">How close past forecasts came</p>
                <ul className="divide-y divide-border">
                  {record.checks.map(check => {
                    const diff = check.actual - check.predicted;
                    const pct = check.predicted > 0 ? Math.round(Math.abs(diff) / check.predicted * 100) : 100;
                    const when = forecastHorizonDays === 1 ? day(check.from) : `${day(check.from)} – ${day(check.to - 1)}`;
                    return (
                      <li key={check.from} className="py-1.5 flex items-center gap-2 text-[11px]">
                        <span className="flex-1 min-w-0 truncate">{when} · {short(check.predicted)} → took {short(check.actual)}</span>
                        <span className={`font-display font-bold shrink-0 ${check.withinRange ? 'text-success' : 'text-warning'}`}>
                          {check.withinRange ? 'Close' : `${pct}% ${diff > 0 ? 'more' : 'less'}`}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            <p className="text-[11px] text-muted-foreground">
              From your last {f.daysObserved} {f.daysObserved === 1 ? 'day' : 'days'}. Sync all phones first so every sale counts.
              {f.hasHistory && forecastHorizonDays > f.daysObserved ? ' This is longer than your history, so treat it as a rough guess.' : ''}
            </p>
            <button type="button" onClick={() => setPredictionHistoryOpen(true)} className="text-[11px] font-display font-semibold text-primary">
              See forecasts saved each day
            </button>
          </div>
        )}
      </div>

      <RepaymentPredictionsCard store={store} />
    </div>
  );
}
