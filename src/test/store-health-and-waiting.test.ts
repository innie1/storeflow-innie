import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreData } from '@/types/store';
import { createLocalLaundryRecord, setLocalLaundryStage } from '@/lib/laundry-offline';
import { recordLaundryPayment } from '@/lib/laundry-money';
import { healthScore, storeHealthFigures } from '@/lib/manager-intel';
import { waitingToCollect } from '@/lib/money-figures';
import { laundryDayBoard } from '@/lib/laundry-day';
import { responseFor, understand } from '@/lib/flow-operating-engine';
import { readSource } from './helpers/source';

/**
 * Store Health says one thing, wherever it is asked.
 *
 * The card worked its figures out for itself and Flow made up its own - a
 * score from a few stock counts, profit before any costs - so asking Flow "how
 * is my store" gave a different answer from the card on the same screen.
 */

const CODE = 'HEALTH1';
const DAY = 86_400_000;
const at = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY).toISOString();

const laundry = (over: Partial<StoreData> = {}): StoreData => ({
  storeName: 'Shine', accessCode: CODE, storeType: 'laundry', businessType: 'laundry',
  products: [{ id: 'svc', name: 'Wash & Iron', category: 'Service', costPrice: 0, sellingPrice: 500, quantity: 999999, isService: true }],
  sales: [], customers: [], pendingPayments: [], expenses: [],
  createdAt: new Date(0).toISOString(),
  ...over,
} as unknown as StoreData);

const payment = (total: number, daysAgo: number) => ({
  id: `p${Math.random()}`, productId: 'svc', productName: 'Wash & Iron', quantity: 1,
  unitPrice: total, total, profit: total, date: at(daysAgo),
});

beforeEach(() => localStorage.clear());

describe('one set of Store Health figures', () => {
  const shop = () => laundry({
    sales: [payment(2_400, 1), payment(9_000, 10)] as any,
    expenses: [
      { id: 'e1', amount: 400, category: 'Rent', date: at(0) },
      { id: 'e2', amount: 5_000, category: 'Restock', date: at(0) },
    ] as any,
    pieceWork: [{ id: 'w1', approved: true, at: at(0), amount: 300 }] as any,
  });

  it('counts money received in the last seven days as revenue', () => {
    expect(storeHealthFigures(shop()).revenue).toBe(2_400);
  });

  it('takes running costs off profit, never stock bought', () => {
    const figures = storeHealthFigures(shop());
    expect(figures.expenses).toBe(700);
    expect(figures.profit).toBe(1_700);
  });

  it('is the same score the card and the breakdown show', () => {
    expect(storeHealthFigures(shop()).score).toBe(healthScore(shop()).overall);
  });
});

describe('Flow gives the same Store Health as the card', () => {
  it('for a laundry, which used to get no score at all', () => {
    const store = laundry({ sales: [payment(2_400, 1)] as any });
    const answer = responseFor(store, understand(store, 'how is my store'));
    expect(answer).toContain(`${healthScore(store).overall}/100`);
  });

  it('for a shop with stock, which used to get a made-up one', () => {
    const store = {
      storeName: 'Corner Shop', accessCode: 'RETAIL1', storeType: 'provision',
      products: [], sales: [payment(5_000, 1)], customers: [], pendingPayments: [], expenses: [],
      createdAt: new Date(0).toISOString(),
    } as unknown as StoreData;
    const answer = responseFor(store, understand(store, 'how is my store'));
    expect(answer).toContain(`${healthScore(store).overall}/100`);
    expect(answer).not.toContain('Your store is at about');
  });

  it('no longer invents a score from stock counts', () => {
    expect(readSource('src/lib/flow-operating-engine.ts')).not.toContain('72+(a.revenue7>0?8:-8)');
    expect(readSource('src/components/Manager.tsx')).toContain('storeHealthFigures(store)');
  });
});

/**
 * Money not realised yet: work still in the shop.
 */
describe('what is waiting to be collected', () => {
  const take = (store: StoreData, total: number, paid: number) => {
    const record = createLocalLaundryRecord({
      accessCode: CODE, customerName: 'Musa Bello', customerPhone: '08031234567',
      serviceId: 'svc', serviceName: 'Wash & Iron', pricing: 'per_piece', billingQuantity: 1, total,
      garments: [{ garmentType: 'Shirt', quantity: 1, unitPrice: total, subtotal: total }],
    });
    const next = recordLaundryPayment(store, {
      clientRef: record.clientRef, tagCode: record.tagCode, customerName: record.customerName,
      customerPhone: record.customerPhone, serviceId: 'svc', serviceName: 'Wash & Iron', total, amountPaid: paid,
    });
    return { store: next, record };
  };

  it('counts bundles not yet handed back, their price, and what is not paid on them', () => {
    let store = laundry();
    ({ store } = take(store, 1_000, 1_000));
    ({ store } = take(store, 2_000, 500));
    const collected = take(store, 3_000, 0);
    store = collected.store;
    setLocalLaundryStage(CODE, collected.record.clientRef, 'collected');

    expect(waitingToCollect(store)).toEqual({ count: 2, value: 3_000, unpaid: 1_500 });
  });

  it('agrees with the home screen board on the same bundles', () => {
    const board = laundryDayBoard([
      { stage: 'washing', total: 1_000, balance: 0, overdue: false, promisedAt: null },
      { stage: 'ready', total: 2_000, balance: 1_500, overdue: false, promisedAt: null },
      { stage: 'collected', total: 3_000, balance: 3_000, overdue: false, promisedAt: null },
    ] as any);
    expect(board.waitingCount).toBe(2);
    expect(board.waitingValue).toBe(3_000);
    expect(board.waitingUnpaid).toBe(1_500);
    // Owed is the bundle that left unpaid, and only that one: the ₦1,500 on
    // the bundle still on the shelf is to be paid on collection.
    expect(board.owed).toBe(3_000);
  });

  it('is shown on the home screen and on Analysis', () => {
    // Said as what it is: ready to collect, and the rest still being washed.
    const board = readSource('src/components/laundry/LaundryDayBoard.tsx');
    expect(board).toContain('ready to collect');
    expect(board).toContain('more still being washed');
    expect(readSource('src/components/analytics/BusinessAnalytics.tsx')).toContain('waiting: waitingToCollect(store)');
  });
});

describe('Store Health in a test laundry', () => {
  const monday = new Date('2026-12-14T12:00:00+01:00');
  afterEach(() => vi.useRealTimers());

  it('waits for activity and excludes a missing savings goal', () => {
    expect(healthScore(laundry(), +monday)).toMatchObject({ learning: true, label: 'Still learning', hasSavings: false });
    const store = laundry({ sales: [{...payment(1000, 0), date:monday.toISOString()}] as any });
    const health = healthScore(store, +monday);
    expect(health.learning).toBe(false);
    expect(health.overall).toBe(Math.round((65*25 + 100*25 + 100*15 + 100*10)/75));
  });

  it('credits Friday readiness before and after a Monday pickup', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T10:00:00+01:00'));
    const record = createLocalLaundryRecord({
      accessCode: CODE, customerName: 'Test', customerPhone: '08010000000',
      serviceId:'svc', serviceName:'Laundry', pricing:'per_piece', billingQuantity:1,
      total:500, promisedFor:'2026-12-11T16:00:00+01:00',
      garments:[{garmentType:'Shirt',quantity:1,unitPrice:500,subtotal:500}],
    });
    vi.setSystemTime(new Date('2026-12-11T15:00:00+01:00'));
    setLocalLaundryStage(CODE, record.clientRef, 'ready');
    vi.setSystemTime(monday);
    expect(healthScore(laundry())).toMatchObject({inventory:100,scoredJobs:1,waiting:1});
    setLocalLaundryStage(CODE, record.clientRef, 'collected');
    expect(healthScore(laundry())).toMatchObject({inventory:100,scoredJobs:1,waiting:0});
  });

  it('counts the first Lagos midnight and excludes tomorrow and later today', () => {
    const times = ['2026-12-07T22:59:59Z','2026-12-07T23:00:00Z', monday.toISOString(),
      '2026-12-14T11:00:01Z','2026-12-15T11:00:01Z'];
    const store = laundry({sales:times.map(date=>({...payment(1000,0),date})) as any});
    expect(storeHealthFigures(store,+monday)).toMatchObject({revenue:2000,profit:2000});
  });

  it('charges approved ironing once across profit and expense control even after payday', () => {
    const date=monday.toISOString();
    const store=laundry({sales:[{...payment(10000,0),date}] as any,
      pieceWork:[{id:'iron',at:date,approved:true,amount:3000}] as any});
    const before=storeHealthFigures(store,+monday);
    expect(before).toMatchObject({expenses:3000,profit:7000,health:{expense:82}});
    store.expenses.push({id:'paid',category:'Piece work',amount:3000,date});
    expect(storeHealthFigures(store,+monday)).toEqual(before);
  });
});
