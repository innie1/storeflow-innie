import { describe, expect, it } from 'vitest';
import { recordLaundryPayment, takeBackLaundry, laundryBalance } from '@/lib/laundry-money';
import type { StoreData } from '@/types/store';

const base = { id: 's', storeId: 'SF-L', storeName: 'L', accessCode: 'TB1', storeType: 'laundry', products: [], sales: [], expenses: [], restocks: [], pendingPayments: [] } as unknown as StoreData;
const paid = recordLaundryPayment(base, { clientRef: 'r1', tagCode: 'W-1', serviceId: 'svc', serviceName: 'Wash', customerName: 'Ada', customerPhone: '', total: 3000, amountPaid: 3000, method: 'cash' } as any);

describe('a customer takes the clothes back before the work is done', () => {
  it('gives back what was paid, leaves nothing to collect, and keeps the payment on record', () => {
    const next = takeBackLaundry(paid, { clientRef: 'r1', tagCode: 'W-1', serviceName: 'Wash', keep: 0, refundFrom: 'cash' });
    expect(laundryBalance(next, 'r1')).toBe(0);
    expect(next.sales.reduce((sum, sale) => sum + sale.total, 0)).toBe(0);
    expect(next.sales).toHaveLength(2);
    expect(next.sales[1].paymentAllocation).toEqual({ cash: -3000, bank: 0 });
    const entry = next.pendingPayments!.find(item => item.id === 'laundry-r1')!;
    expect(entry.events!.reduce((sum, event) => sum + event.amount, 0)).toBe(entry.paid);
  });

  it('keeps the part for work already done', () => {
    const next = takeBackLaundry(paid, { clientRef: 'r1', tagCode: 'W-1', serviceName: 'Wash', keep: 1000, refundFrom: 'bank' });
    expect(next.sales.reduce((sum, sale) => sum + sale.total, 0)).toBe(1000);
    expect(laundryBalance(next, 'r1')).toBe(0);
  });

  it('gives nothing back when nothing was paid', () => {
    const next = takeBackLaundry(base, { clientRef: 'r2', tagCode: 'W-2', serviceName: 'Wash', keep: 0, refundFrom: 'cash' });
    expect(next.sales).toHaveLength(0);
  });
});
