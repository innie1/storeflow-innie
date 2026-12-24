import { describe, expect, it } from 'vitest';
import { peekLine, peekLines } from '@/components/mascot/MascotPeek';
import type { StoreData } from '@/types/store';

const store = { id: 's', storeId: 'SF-P', storeName: 'P', accessCode: 'PEEK1', storeType: 'provision', products: [], sales: [], expenses: [], restocks: [] } as unknown as StoreData;

describe('the mascot that slides in', () => {
  it('tells a worker about the work and never a naira figure', () => {
    expect(peekLine(store, false).text).not.toContain('₦');
  });
  it('has a line for the owner even on a quiet shop', () => {
    expect(peekLine(store, true).text.length).toBeGreaterThan(0);
  });
});

describe('what the mascot says', () => {
  it('names the item running low in a product shop', () => {
    const shop = { ...store, products: [{ id: 'p1', name: 'Peak Milk', quantity: 2, price: 500 }] } as unknown as StoreData;
    expect(peekLines(shop, false).map(line => line.text)).toContain('Peak Milk is running low.');
  });
  it('never gives a worker a naira figure, whatever the shop', () => {
    const laundry = { ...store, storeType: 'laundry' } as unknown as StoreData;
    for (const line of peekLines(laundry, false)) expect(line.text).not.toContain('₦');
  });
});
