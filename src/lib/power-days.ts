import type { StoreData } from '@/types/store';

/**
 * What the shop ran on each day: the light, the generator, or both.
 *
 * A light bill and a fuel buy are both power, but only one of them is used up
 * on a day the shop runs on the other. Each is measured against the pieces
 * done on its own days, so buying fuel never makes the light look as if it
 * is running out. A day nobody set goes by the last one that was set.
 */
export type PowerSource = 'light' | 'generator' | 'both';
export interface PowerDay { id: string; source: PowerSource; by?: string; at: string }

export const POWER_SOURCES: { id: PowerSource; label: string }[] = [
  { id: 'light', label: 'Light' }, { id: 'generator', label: 'Generator' }, { id: 'both', label: 'Both' },
];

export function dayKey(time: number): string {
  const d = new Date(time);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Light and fuel are what a switch can say; water and the rest are used every day. */
export function powerSourceOn(days: PowerDay[] | undefined, time: number): PowerSource {
  const key = dayKey(time);
  let found: PowerDay | undefined;
  for (const day of days || []) if (day.id <= key && (!found || day.id > found.id)) found = day;
  return found?.source || 'both';
}

/** Whether a bill of this kind ('electricity', 'fuel', ...) was used on that day. */
export function powerUsed(days: PowerDay[] | undefined, time: number, key: string): boolean {
  const source = powerSourceOn(days, time);
  if (key === 'electricity') return source !== 'generator';
  if (key === 'fuel') return source !== 'light';
  return true;
}

/** Today's power set on this phone's own copy of the shop (the owner's). */
export function setPowerToday(store: StoreData, source: PowerSource, by?: string, now = Date.now()): StoreData {
  const id = dayKey(now);
  const rest = (store.powerDays || []).filter(day => day.id !== id);
  return { ...store, powerDays: [...rest, { id, source, by, at: new Date(now).toISOString() }].slice(-400) };
}

/** Today's power from a worker's phone, through its own door. Without a source it only reads. */
export async function workerPowerDay(source?: PowerSource): Promise<{ source?: PowerSource; error?: string }> {
  const [{ supabase }, { readWorkerSession, noteWorkerPassExpired }, { deviceKey }] = await Promise.all([
    import('@/integrations/supabase/client'), import('@/lib/staff-session'), import('@/lib/staff-join'),
  ]);
  const session = readWorkerSession();
  if (!session) return { error: 'Sign in again with your PIN.' };
  const { data, error } = await (supabase as any).rpc('staff_power_day', {
    p_token: session.token, p_device_key: deviceKey(), p_source: source || null,
  });
  if (error) return { error: 'Could not save it. Check the internet and try again.' };
  if (data?.ok === false && data.error === 'expired') noteWorkerPassExpired(session.token);
  if (!data?.ok) return { error: 'Sign in again with your PIN.' };
  return { source: data.day?.source };
}
