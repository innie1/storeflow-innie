/** Forecasts use the Nigerian shop day, independent of the phone timezone. */
export const FORECAST_DAY = 86_400_000;
export function forecastDay(value: Date | string | number): number {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return Date.parse(value + 'T00:00:00+01:00');
  const time = new Date(value).getTime();
  return Math.floor((time + 3_600_000) / FORECAST_DAY) * FORECAST_DAY - 3_600_000;
}
export function forecastDate(value: Date | string | number): string {
  return new Date(forecastDay(value) + 3_600_000).toISOString().slice(0, 10);
}
export function forecastWeekday(day: number): number { return new Date(day + 3_600_000).getUTCDay(); }
/** Inclusive first day, exclusive end. Today is never forecast as tomorrow. */
export function forecastWindow(now: Date, days: number) {
  const from = forecastDay(now) + FORECAST_DAY;
  return { from, to: from + Math.max(1, Math.floor(days)) * FORECAST_DAY };
}
