import { expect, it, vi } from 'vitest';
import type { StoreData } from '@/types/store';
import { generateAdvice } from '@/lib/manager-intel/advice';

vi.mock('@/lib/shop-laundry', async orig => ({ ...await orig<typeof import('@/lib/shop-laundry')>(), shopLaundryRecords: () => [] }));

const DAY = 86400000;
const spend = (category: string, amount: number, daysAgo: number) => ({ id: category + daysAgo, category, amount, note: category, date: new Date(Date.now() - daysAgo * DAY).toISOString() });
const shop = (expenses: any[]) => ({
  storeName: 'Wash', accessCode: 'ADV1', storeType: 'laundry', businessType: 'laundry', products: [], sales: [], customers: [],
  staffMembers: [{ id: 'd', name: 'Destiny', monthlySalary: 50000, payType: 'salary_piece' }], expenses,
}) as unknown as StoreData;

it('a first recorded salary is not a 144% rise in salaries; it asks for the missing month', () => {
  const advice = generateAdvice(shop([
    spend('Consumables', 17000, 50), spend('Utilities', 17000, 40),
    spend('Salaries', 50000, 9), spend('Consumables', 21000, 10), spend('Utilities', 12000, 5),
  ]));
  expect(advice.find(a => a.id === 'exp-rise')?.title).toBe('Consumables spending up 24%');
  expect(advice.find(a => a.id === 'wages-missing')?.title).toBe('Last month\'s wages aren\'t recorded');
});

it('names the cost that rose, with its own rise', () => {
  const advice = generateAdvice(shop([
    spend('Utilities', 10000, 40), spend('Utilities', 25000, 5), spend('Consumables', 20000, 40), spend('Consumables', 21000, 5),
  ]));
  const card = advice.find(a => a.id === 'exp-rise')!;
  expect(card.title).toBe('Utilities spending up 150%');
  expect(card.detail).toContain('₦25,000');
});
