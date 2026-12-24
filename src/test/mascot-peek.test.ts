import { describe, expect, it } from 'vitest';
import { peekLine } from '@/components/mascot/MascotPeek';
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
