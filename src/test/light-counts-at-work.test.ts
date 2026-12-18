import { expect, it, vi } from 'vitest';
import type { StoreData } from '@/types/store';
import { utilityPace } from '@/lib/cost-estimator';

const { records } = vi.hoisted(() => ({ records: [] as any[] }));
vi.mock('@/lib/shop-laundry', async orig => ({ ...await orig<typeof import('@/lib/shop-laundry')>(), shopLaundryRecords: () => records }));

const DAY = 86400000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const bundle = (pieces: number, created: number, steps: [string, number][] = []) => ({
  clientRef: 'b' + Math.random(), createdAt: ago(created), pieceCount: pieces, total: pieces * 500, serviceName: 'Full Service',
  stageHistory: [['received', created] as [string, number], ...steps].map(([stage, at]) => ({ stage, at: ago(at) })),
});

it('counts light when the work starts, or on day 3, never at the counter', () => {
  records.push(
    bundle(10, 10, [['washing', 9]]), // washed the next day
    bundle(20, 10, [['ready', 2]]),   // tapped Ready at collection: counted on day 3
    bundle(5, 1),                     // still waiting
  );
  const store = { accessCode: 'LIGHT', storeType: 'laundry', businessType: 'laundry',
    expenses: [{ id: 'a', category: 'Utilities', note: 'Light bill', amount: 5000, date: ago(12) },
      { id: 'b', category: 'Utilities', note: 'Light bill', amount: 5000, date: ago(8) }] } as unknown as StoreData;
  const lots = utilityPace(store).find(p => p.key === 'electricity')!.lots;
  expect(lots.map(lot => lot.washed)).toEqual([10, 20]);
});
