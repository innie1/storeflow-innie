import { describe, expect, it } from 'vitest';
import { dailySummary, jobAlert, storeChangeAlerts } from '../../supabase/functions/notify-owner/alerts';

const now = Date.parse('2026-12-31T15:00:00Z');
const all = { paymentIn: true, paymentUndo: true, stockLoss: true, stockExpenses: true, staff: true };
const sale = (id: string, total: number, date = '2026-12-31T14:28:51.601+00:00') =>
  ({ id, date, total, productName: 'Ironing Only · UR4DV2', paymentMethod: 'cash', recordedByName: 'Profit', customerName: 'Mr James' });

describe('owner phone alerts', () => {
  it('sends nothing while every switch is off', () => {
    expect(storeChangeAlerts({ sales: [] }, { sales: [sale('a', 300)] }, {}, 'Africa/Lagos', now)).toEqual([]);
  });

  it('tells of new payments only, never old ones or returns', () => {
    const before = { sales: [sale('old', 500)] };
    const after = { sales: [sale('old', 500), sale('new', 300), sale('ret', -300), sale('stale', 900, '2026-12-01T10:00:00Z')] };
    const [alert, ...rest] = storeChangeAlerts(before, after, { paymentIn: true }, 'Africa/Lagos', now);
    expect(rest).toEqual([]);
    expect(alert.title).toBe('💰 ₦300 received');
    expect(alert.body).toBe('₦300 Mr James (cash) by Profit');
  });

  it('tells of an undo with who and why', () => {
    const u = { saleId: 's1', date: '2026-12-31T10:00:00Z', amount: 1500, undoneAt: '2026-12-31T14:50:00Z', undoneBy: 'Profit', reason: 'wrong_amount', customerName: 'Ada' };
    const [alert] = storeChangeAlerts({ undone: [] }, { undone: [u] }, all, 'Africa/Lagos', now);
    expect(alert).toMatchObject({ key: 'paymentUndo', critical: true, title: '↩️ ₦1,500 payment undone' });
    expect(alert.body).toBe('Profit took back ₦1,500 from Ada. Reason: wrong amount.');
  });

  it('only tells of stock when it first goes low', () => {
    const p = (quantity: number) => ({ id: 'soap', name: 'Soap', quantity, reorderLevel: 3 });
    expect(storeChangeAlerts({ products: [p(5)] }, { products: [p(2)] }, all, 'Africa/Lagos', now)[0].body).toBe('Soap: 2 left');
    expect(storeChangeAlerts({ products: [p(2)] }, { products: [p(1)] }, all, 'Africa/Lagos', now)).toEqual([]);
  });

  it('tells of short counts, expenses and shifts', () => {
    const alerts = storeChangeAlerts(
      { shifts: [{ id: 'sh', staffName: 'Profit', startTime: '2026-12-31T07:00:00Z' }] },
      {
        stockCountAudits: [{ id: 'c', date: '2026-12-31T14:00:00Z', product: 'Starch', variance: -2 }],
        expenses: [{ id: 'e', date: '2026-12-31T13:00:00Z', amount: 3000, category: 'Fuel' }],
        shifts: [{ id: 'sh', staffName: 'Profit', startTime: '2026-12-31T07:00:00Z', endTime: '2026-12-31T14:55:00Z', salesMade: 4, revenue: 6000 },
          { id: 'sh2', staffName: 'Destiny', startTime: '2026-12-31T14:58:00Z' }],
      }, all, 'Africa/Lagos', now);
    expect(alerts.map(a => a.title)).toEqual(['⚠️ Stock count came up short', '🧾 Money spent', '🕘 Destiny clocked in', '🔒 Profit closed their shift']);
    expect(alerts[1].body).toBe('₦3,000 Fuel');
    expect(alerts[2].body).toBe('Started at 3:58 pm.');
  });

  it('words clothes ready and handed out, with what is still owed', () => {
    const order = { id: 'o', customer_name: 'Mr James', order_number: 'UR4DV2' };
    expect(jobAlert('ready', order, 0)?.body).toBe('The bundle (UR4DV2) is ready for pick-up.');
    expect(jobAlert('collected', order, 2000)?.title).toBe('🤝 Handed out, still owes ₦2,000');
    expect(jobAlert('washing', order, 0)).toBeNull();
  });

  it('sums the day for the evening summary', () => {
    const data = {
      sales: [sale('a', 300), sale('b', 1200), sale('y', 999, '2026-12-30T12:00:00Z')],
      expenses: [{ id: 'e', date: '2026-12-31T09:00:00Z', amount: 500 }],
      pendingPayments: [{ id: 'p', balance: 700 }, { id: 'q', balance: 0 }],
    };
    expect(dailySummary(data, 'Washlie', 'Africa/Lagos', now)).toMatchObject({
      title: '📊 Washlie today: ₦1,500', body: '2 payments · ₦500 spent · 1 customer owes ₦700',
    });
  });
});
