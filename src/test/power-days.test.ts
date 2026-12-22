import { beforeEach, expect, it, vi } from 'vitest';
import type { StoreData } from '@/types/store';
import { consumablePace, estimateUnitCost, utilityPace } from '@/lib/cost-estimator';
import { dayKey, powerSourceOn, setPowerToday } from '@/lib/power-days';
import { mergeStoreSnapshot } from '@/lib/store-sync-guard';

const { records } = vi.hoisted(() => ({ records: [] as any[] }));
vi.mock('@/lib/shop-laundry', async orig => ({ ...await orig<typeof import('@/lib/shop-laundry')>(), shopLaundryRecords: () => records }));

const DAY = 86400000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const job = (pieces: number, day: number) => ({
  clientRef: 'j' + Math.random(), createdAt: ago(day), pieceCount: pieces, total: pieces * 500, serviceName: 'Full Service',
  stageHistory: [{ stage: 'washing', at: ago(day) }],
});
const bill = (note: string, amount: number, day: number, category = 'Utilities') => ({ id: note + day, category, note, amount, date: ago(day) });
const day = (daysAgo: number, source: string) => ({ id: dayKey(Date.now() - daysAgo * DAY), source, at: ago(daysAgo) });
const shop = (over: Partial<StoreData>) => ({ accessCode: 'PWR', storeType: 'laundry', businessType: 'laundry', expenses: [], ...over }) as unknown as StoreData;

beforeEach(() => { records.length = 0; });

it('a day nobody set goes by the last one set, and both before any', () => {
  const days = [day(5, 'light'), day(2, 'generator')] as any;
  expect(powerSourceOn(days, Date.now() - 6 * DAY)).toBe('both');
  expect(powerSourceOn(days, Date.now() - 3 * DAY)).toBe('light');
  expect(powerSourceOn(days, Date.now())).toBe('generator');
  expect(setPowerToday(shop({ powerDays: days }), 'both').powerDays?.at(-1)).toMatchObject({ id: dayKey(Date.now()), source: 'both' });
});

it('fuel saved as a supply is power, and generator days do not use up the light', () => {
  records.push(job(20, 9), job(20, 8), job(30, 4), job(30, 3));
  const store = shop({
    expenses: [bill('Light bill', 4000, 10), bill('Light bill', 4000, 1),
      bill('Fuel × 4 Litres', 5200, 5, 'Consumables'), bill('Fuel × 2 Litres', 3000, 1, 'Consumables')] as any,
    powerDays: [day(10, 'light'), day(5, 'generator')] as any,
  });
  expect(consumablePace(store).map(p => p.key)).not.toContain('fuel');
  const paces = utilityPace(store);
  const light = paces.find(p => p.key === 'electricity')!;
  const fuel = paces.find(p => p.key === 'fuel')!;
  expect(light.lots[0].washed).toBe(40);  // only the light days
  expect(fuel.lots[0].washed).toBe(60);   // only the generator days
  expect(light.perPiece).toBe(100);
  expect(fuel.perPiece).toBeCloseTo(86.67, 1);
  // Each piece carries the power of its own day, not both.
  const est = estimateUnitCost(store);
  expect(est.breakdown.find(b => b.category === 'Utilities')?.amount).toBeCloseTo(40 * 100 + 60 * 5200 / 60, 0);
});

it('two phones setting different days both keep theirs', () => {
  const merged = mergeStoreSnapshot({ powerDays: [] }, { powerDays: [day(0, 'generator')] }, { powerDays: [day(1, 'light')] });
  expect((merged.powerDays as any[]).map(d => d.source).sort()).toEqual(['generator', 'light']);
});
