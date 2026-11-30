import { beforeEach, describe, expect, it } from 'vitest';
import type { StoreData } from '@/types/store';
import { laundryLocalStorageKey } from '@/lib/laundry-offline';
import { answerCostReminder, comingUp, costPlan, costRemindersDue, daysAway, startOfDay } from '@/lib/cost-plan';
import { fairCostCheck, fairCostSentence, fairWindows } from '@/lib/fair-cost';
import { readSource } from './helpers/source';

const CODE = 'PLAN01';
const DAY = 86400000;
// A fixed day: Friday 20 November 2026, noon.
const NOW = new Date(2026, 10, 20, 12, 0).getTime();
const on = (month: number, day: number, hour = 10) => new Date(2026, month, day, hour).toISOString();
const daysBefore = (days: number) => new Date(NOW - days * DAY).toISOString();

const laundry = (over: Partial<StoreData> = {}): StoreData => ({
  id: 's', storeId: 'SF-P', storeName: 'Washlie', accessCode: CODE,
  storeType: 'laundry', businessType: 'laundry',
  products: [], sales: [], customers: [], expenses: [], recurringBills: [], staffMembers: [],
  createdAt: on(0, 1),
  ...over,
} as unknown as StoreData);

const soap = (amount: number, date: string) => ({ id: `e${Math.random()}`, amount, category: 'Consumables', note: 'Detergent', date });
const light = (amount: number, date: string) => ({ id: `e${Math.random()}`, amount, category: 'Utilities', note: 'Light token', date });

const bundles = (rows: { date: string; pieces: number }[]) => {
  localStorage.setItem(laundryLocalStorageKey(CODE), JSON.stringify(rows.map((row, index) => ({
    clientRef: `r${index}`, accessCode: CODE, tagCode: `PL-${index}`, customerName: 'A',
    serviceId: 'svc', serviceName: 'Full Service',
    garments: [{ garmentType: 'Shirt', quantity: row.pieces }], pieceCount: row.pieces,
    total: row.pieces * 500, createdAt: row.date, workflowStage: 'ready', syncStatus: 'synced',
  }))));
};

beforeEach(() => localStorage.clear());

describe('keep aside: every cost, not only the rent', () => {
  it('counts the rent, each salary and the bills from the settings', () => {
    const store = laundry({
      profile: { rent: { isRented: true, amount: 1_200_000, frequency: 'yearly', dueDate: on(0, 10) } } as any,
      staffMembers: [{ id: 'ada', name: 'Ada Obi', role: 'attendant', pin: 'x', monthlySalary: 40_000, payDay: 30, payType: 'monthly', permissions: {} }] as any,
      recurringBills: [
        { id: 'b1', label: 'Water', amount: 3_500, category: 'Utilities', frequency: 'weekly', nextDueDate: on(10, 2), active: true },
        // The rent is already on the profile: not counted twice.
        { id: 'b2', label: 'Shop rent', amount: 100_000, category: 'Rent', frequency: 'monthly', nextDueDate: on(10, 1), active: true },
      ] as any,
    });
    const plan = costPlan(store, NOW);
    expect(plan.lines.map(line => line.label).sort()).toEqual(['Rent', 'Salary · Ada', 'Water']);

    const rent = plan.lines.find(line => line.kind === 'rent')!;
    expect(rent.howOften).toBe('₦1,200,000 a year');
    expect(Math.round(rent.perDay)).toBe(3288);
    expect(new Date(rent.nextDue!).toDateString()).toBe(new Date(2027, 0, 10).toDateString());

    const salary = plan.lines.find(line => line.kind === 'salary')!;
    expect(new Date(salary.nextDue!).getDate()).toBe(30);
    expect(Math.round(salary.perDay)).toBe(1315);

    const water = plan.lines.find(line => line.label === 'Water')!;
    expect(water.perDay).toBe(500);
    // Weekly from the 2nd: the 23rd is the next one.
    expect(new Date(water.nextDue!).getDate()).toBe(23);
  });

  it("splits today's money into what to keep and what is free", () => {
    const store = laundry({
      profile: { rent: { isRented: true, amount: 91_250, frequency: 'monthly' } } as any,
      sales: [{ id: 's1', productId: 'p', productName: 'Wash', quantity: 1, unitPrice: 12_000, total: 12_000, profit: 0, date: new Date(NOW - 3_600_000).toISOString() }] as any,
    });
    const plan = costPlan(store, NOW);
    expect(plan.receivedToday).toBe(12_000);
    expect(plan.keepToday).toBe(3_000);
    expect(plan.freeToday).toBe(9_000);
  });
});

describe('soap and light: learned from the buys', () => {
  it('learns how often soap is bought and when it is next due', () => {
    bundles([
      { date: daysBefore(28), pieces: 60 }, { date: daysBefore(18), pieces: 60 }, { date: daysBefore(8), pieces: 30 },
      { date: daysBefore(5), pieces: 20 }, { date: daysBefore(2), pieces: 10 },
    ]);
    const store = laundry({ expenses: [soap(8_000, daysBefore(30)), soap(8_000, daysBefore(20)), soap(8_000, daysBefore(10))] as any });
    const line = costPlan(store, NOW).lines.find(entry => entry.kind === 'supply')!;
    expect(line.howOften).toBe('₦8,000 about every 10 days');
    expect(Math.round(line.perDay)).toBe(800);
    // 60 pieces is a lot; 60 already washed since the last buy: it is due now.
    expect(daysAway(line.nextDue!, NOW)).toBe(0);
  });

  it('moves the day back when fewer clothes than usual came in, and says why', () => {
    bundles([
      { date: daysBefore(28), pieces: 90 }, { date: daysBefore(18), pieces: 90 },
      // Since the last buy ten days ago: only 20 pieces, two a day.
      { date: daysBefore(9), pieces: 10 }, { date: daysBefore(3), pieces: 10 },
    ]);
    const store = laundry({ expenses: [soap(8_000, daysBefore(30)), soap(8_000, daysBefore(20)), soap(8_000, daysBefore(10))] as any });
    const line = costPlan(store, NOW).lines.find(entry => entry.kind === 'supply')!;
    // By days alone it was due today. 70 pieces are left at about 1.4 a day.
    expect(daysAway(line.nextDue!, NOW)).toBeGreaterThan(2);
    expect(line.moved).toMatch(/Fewer clothes than usual/);
  });

  it('is not learned from a single buy, and is dropped once the shop stops buying it', () => {
    expect(costPlan(laundry({ expenses: [light(5_000, daysBefore(3))] as any }), NOW).lines).toHaveLength(0);
    const stopped = laundry({ expenses: [light(5_000, daysBefore(200)), light(5_000, daysBefore(193))] as any });
    expect(costPlan(stopped, NOW).lines).toHaveLength(0);
  });

  it('calls electricity Light', () => {
    bundles([{ date: daysBefore(12), pieces: 40 }, { date: daysBefore(5), pieces: 40 }]);
    const store = laundry({ expenses: [light(5_000, daysBefore(14)), light(5_000, daysBefore(7))] as any });
    expect(costPlan(store, NOW).lines[0]).toMatchObject({ label: 'Light', howOften: '₦5,000 about every 7 days' });
  });
});

describe('reminders, two days before', () => {
  const shop = () => laundry({
    recurringBills: [
      { id: 'b1', label: 'Light bill', amount: 5_000, category: 'Utilities', frequency: 'monthly', nextDueDate: on(10, 22), active: true },
      { id: 'b2', label: 'Water', amount: 2_000, category: 'Utilities', frequency: 'monthly', nextDueDate: on(10, 28), active: true },
    ] as any,
  });

  it('asks about what is due within two days, soonest first', () => {
    const due = costRemindersDue(shop(), NOW);
    expect(due.map(line => line.label)).toEqual(['Light bill']);
    expect(comingUp(costPlan(shop(), NOW)).map(line => line.label)).toEqual(['Light bill', 'Water']);
  });

  it('"Got it" stops it for this round; "Remind me tomorrow" asks again tomorrow', () => {
    const [line] = costRemindersDue(shop(), NOW);
    answerCostReminder(CODE, line.cycle, 'later', NOW);
    expect(costRemindersDue(shop(), NOW)).toHaveLength(0);
    expect(costRemindersDue(shop(), startOfDay(NOW) + DAY + 3_600_000)).toHaveLength(1);
    answerCostReminder(CODE, line.cycle, 'seen', NOW);
    expect(costRemindersDue(shop(), startOfDay(NOW) + DAY + 3_600_000)).toHaveLength(0);
  });

  it('leaves a salary on its payday to the payday question', () => {
    const store = laundry({ staffMembers: [{ id: 'ada', name: 'Ada', role: 'attendant', pin: 'x', monthlySalary: 40_000, payDay: 20, payType: 'monthly', permissions: {} }] as any });
    expect(costRemindersDue(store, NOW)).toHaveLength(0);
    expect(costRemindersDue(store, NOW - 2 * DAY).map(line => line.label)).toEqual(['Salary · Ada']);
  });
});

describe('did costs grow fairly?', () => {
  it('compares this month so far with last month to the same day, or two whole months early on', () => {
    expect(fairWindows(NOW)).toMatchObject({ nowLabel: 'This month so far', beforeLabel: 'Last month to the same day' });
    expect(new Date(fairWindows(NOW).before.to).getDate()).toBe(20);
    expect(fairWindows(new Date(2026, 10, 3).getTime())).toMatchObject({ nowLabel: 'October', beforeLabel: 'September' });
  });

  it('judges each cost by the clothes it was used on', () => {
    // October's soap: ₦10,000 washed 300 pieces (₦33 a piece). November's: ₦12,000 washed 400 (₦30).
    bundles([
      { date: on(9, 5), pieces: 100 }, { date: on(9, 15), pieces: 100 }, { date: on(9, 25), pieces: 100 },
      { date: on(10, 5), pieces: 200 }, { date: on(10, 15), pieces: 200 },
    ]);
    const store = laundry({ expenses: [soap(10_000, on(9, 1)), soap(12_000, on(10, 1)), soap(12_000, on(10, 18))] as any });
    const check = fairCostCheck(store, NOW)!;
    expect(check.clothesBefore).toBe(200);
    expect(check.clothesNow).toBe(400);
    expect(check.clothesPct).toBe(100);
    expect(check.rows[0]).toMatchObject({ before: { cost: 6_667, pieces: 200 }, now: { cost: 12_000, pieces: 400 } });
    // At October's rate, 400 pieces would have cost ₦13,333.
    expect(check.saved).toBe(1_333);
    expect(fairCostSentence(check)).toBe('You washed 100% more clothes. Costs grew 80%. For the work done, you saved ₦1,333.');
  });

  it('says nothing without enough clothes on both sides', () => {
    bundles([{ date: on(10, 5), pieces: 200 }]);
    expect(fairCostCheck(laundry({ expenses: [soap(10_000, on(9, 1)), soap(12_000, on(10, 1))] as any }), NOW)).toBeNull();
  });
});

describe('the screens use them', () => {
  it('Analysis: Keep aside replaces the rent-only card, and the fair check sits beside it', () => {
    const source = readSource('src/components/manager/AnalysisTab.tsx');
    expect(source).toContain('<KeepAsideCard store={store} />');
    expect(source).toContain('<FairCostCard store={store} />');
    expect(source).not.toContain('Put aside a week');
  });

  it('Coming up lives in Flow, not on Home; and the reminder on the owner\'s phone after the payday question', () => {
    expect(readSource('src/components/manager/AnalysisTab.tsx')).toContain('<ComingUpCard store={store} />');
    expect(readSource('src/components/dashboards/BusinessOwnerDashboard.tsx')).not.toContain('ComingUpCard');
    expect(readSource('src/components/simple/BusinessSimpleHome.tsx')).not.toContain('ComingUpCard');
    expect(readSource('src/pages/Index.tsx')).toMatch(/currentUser\?\.role === 'owner' && !store\.staffDevice[^\n]*\n\s*<CostReminderPrompt store=\{store\} onUpdate=\{setStore\} \/>/);
    expect(readSource('src/components/CostReminderPrompt.tsx')).toContain('paydaysDue(store).length > 0');
  });
});

describe('no guessed dates', () => {
  it('a salary with no pay day chosen gets no date and no reminder, but still counts in Keep aside', () => {
    const store = laundry({ staffMembers: [{ id: 'm', name: 'Bisi Ola', role: 'manager', pin: 'x', monthlySalary: 50_000, payType: 'monthly', permissions: {} }] as any });
    // The 29th: the old stand-in, the last day of the month, was tomorrow.
    const late = new Date(2026, 10, 29, 12).getTime();
    const line = costPlan(store, late).lines.find(entry => entry.kind === 'salary')!;
    expect(line.nextDue).toBeNull();
    expect(Math.round(line.perDay)).toBe(1644);
    expect(costRemindersDue(store, late)).toHaveLength(0);
  });

  it('utility payments saved with no name are not turned into a date', () => {
    bundles([{ date: daysBefore(25), pieces: 40 }, { date: daysBefore(15), pieces: 40 }]);
    const store = laundry({ expenses: [
      { id: 'u1', amount: 5_000, category: 'Utilities', date: daysBefore(26) },
      { id: 'u2', amount: 5_000, category: 'Utilities', date: daysBefore(20) },
    ] as any });
    expect(costPlan(store, NOW).lines).toHaveLength(0);
    expect(costRemindersDue(store, NOW)).toHaveLength(0);
  });

  it('two buys are not yet a pattern, and a day long past is not "due today" every morning', () => {
    bundles([{ date: daysBefore(12), pieces: 40 }, { date: daysBefore(5), pieces: 40 }]);
    const twice = laundry({ expenses: [light(5_000, daysBefore(14)), light(5_000, daysBefore(7))] as any });
    expect(costPlan(twice, NOW).lines[0].nextDue).toBeNull();
    // Bought every 6 days, the last one 20 days ago: the next buy was not recorded.
    const overdue = laundry({ expenses: [light(5_000, daysBefore(32)), light(5_000, daysBefore(26)), light(5_000, daysBefore(20))] as any });
    expect(costPlan(overdue, NOW).lines[0].nextDue).toBeNull();
    expect(costRemindersDue(overdue, NOW)).toHaveLength(0);
  });
});
