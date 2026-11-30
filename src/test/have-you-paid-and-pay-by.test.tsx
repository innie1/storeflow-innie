import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { StoreData } from '@/types/store';
import {
  closeCostAsk, costPlan, notPaidYet, paydaySetLater, paydaysToSet, payByDue, recordCostPaid, startOfDay, unpaidAsks,
} from '@/lib/cost-plan';
import { getPendingSummary, setPendingPayBy } from '@/lib/store-data';
import CostReminderPrompt, { paidQuestion } from '@/components/CostReminderPrompt';
import SheetHandle from '@/components/SheetHandle';
import { readSource } from './helpers/source';

const CODE = 'PAID01';
const DAY = 86400000;
const NOW = new Date(2026, 10, 30, 12, 0).getTime();

const shop = (over: Partial<StoreData> = {}): StoreData => ({
  id: 's', storeId: 'SF-Q', storeName: 'Washlie', accessCode: CODE,
  storeType: 'laundry', businessType: 'laundry',
  products: [], sales: [], customers: [], expenses: [], recurringBills: [], staffMembers: [], pendingPayments: [],
  createdAt: new Date(2026, 0, 1).toISOString(),
  ...over,
} as unknown as StoreData);

const bisi = { id: 'b', name: 'Bisi Ola', role: 'manager', pin: 'x', monthlySalary: 50_000, payType: 'monthly', permissions: {} };

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('pay day, set once', () => {
  it('asks for anyone on a salary with no pay day, and "Later" waits until tomorrow', () => {
    const store = shop({ staffMembers: [bisi] as any });
    expect(paydaysToSet(store, NOW).map(member => member.id)).toEqual(['b']);
    paydaySetLater(store, 'b', NOW);
    expect(paydaysToSet(store, NOW)).toHaveLength(0);
    expect(paydaysToSet(store, startOfDay(NOW) + DAY + 3_600_000)).toHaveLength(1);
    expect(paydaysToSet(shop({ staffMembers: [{ ...bisi, payDay: 28 }] as any }), NOW)).toHaveLength(0);
  });

  it('the reminder saves the day and how they are paid on the person', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // Mid-month, away from the payday question, which goes first.
    vi.setSystemTime(new Date(2026, 10, 20, 12));
    const onUpdate = vi.fn();
    render(<CostReminderPrompt store={shop({ staffMembers: [{ ...bisi, addedAt: new Date(2026, 10, 1).toISOString() }] as any })} onUpdate={onUpdate} />);
    expect(screen.getByRole('dialog', { name: 'When do you pay Bisi?' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Pay day'), { target: { value: '28' } });
    fireEvent.click(screen.getByRole('radio', { name: /Transfer/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const saved = onUpdate.mock.calls[0][0] as StoreData;
    expect(saved.staffMembers?.[0]).toMatchObject({ payDay: 28, payMethod: 'bank' });
  });
});

describe('"Have you paid?"', () => {
  const light = { id: 'l', label: 'Light bill', amount: 4_000, category: 'Utilities', frequency: 'monthly', nextDueDate: new Date(2026, 10, 30).toISOString(), active: true };

  it('asks in its own words', () => {
    expect(paidQuestion({ kind: 'supply', label: 'Soap' })).toBe('Have you bought soap?');
    expect(paidQuestion({ kind: 'rent', label: 'Rent' })).toBe('Have you paid the rent?');
    expect(paidQuestion({ kind: 'salary', label: 'Salary · Bisi' })).toBe("Have you paid Bisi's salary?");
    expect(paidQuestion({ kind: 'bill', label: 'Light bill' })).toBe('Have you paid the light bill?');
  });

  it('"Not yet" asks again tomorrow, and keeps asking after the day has passed', () => {
    const store = shop({ recurringBills: [light] as any });
    const line = costPlan(store, NOW).lines[0];
    notPaidYet(store, line, NOW);
    expect(unpaidAsks(store, NOW)).toHaveLength(0);
    const tomorrow = startOfDay(NOW) + DAY + 3_600_000;
    expect(unpaidAsks(store, tomorrow).map(ask => ask.label)).toEqual(['Light bill']);
    // A week on, it is let go.
    expect(unpaidAsks(store, NOW + 8 * DAY)).toHaveLength(0);
    closeCostAsk(store, line.cycle, tomorrow);
    expect(unpaidAsks(store, tomorrow)).toHaveLength(0);
  });

  it('"Yes, paid" saves the expense under the right heading, with what was really paid', () => {
    const store = shop({ recurringBills: [light] as any });
    const line = costPlan(store, NOW).lines[0];
    const next = recordCostPaid(store, line, { amount: 4_500, paidFrom: 'bank', now: NOW });
    expect(next.expenses.at(-1)).toMatchObject({ amount: 4_500, category: 'Utilities', note: 'Light bill', paidFrom: 'bank' });
  });

  it('on the day, the reminder asks, and "Yes, paid" records it', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW));
    const onUpdate = vi.fn();
    render(<CostReminderPrompt store={shop({ recurringBills: [light] as any })} onUpdate={onUpdate} />);
    expect(screen.getByRole('dialog', { name: 'Have you paid the light bill?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, paid' }));
    expect((onUpdate.mock.calls[0][0] as StoreData).expenses).toHaveLength(1);
  });
});

describe('pay by: when an order should be paid', () => {
  const owed = (over: object = {}) => ({
    id: 'laundry-r1', customerName: 'Joyce', items: [], total: 5_000, paid: 2_500, balance: 2_500,
    createdAt: new Date(2026, 10, 20).toISOString(), status: 'pending', ...over,
  });

  it('is written on the balance, apart from the ready-by date, and can be cleared', () => {
    const store = shop({ pendingPayments: [owed({ dueDate: new Date(2026, 10, 25).toISOString() })] as any });
    const set = setPendingPayBy(store, 'laundry-r1', new Date(2026, 11, 5).toISOString());
    expect(set.pendingPayments[0].payBy).toBe(new Date(2026, 11, 5).toISOString());
    expect(set.pendingPayments[0].dueDate).toBe(new Date(2026, 10, 25).toISOString());
    expect(setPendingPayBy(set, 'laundry-r1', null).pendingPayments[0].payBy).toBeUndefined();
  });

  it('counts as late once the day has passed, and reminds on the day and for three days after', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW));
    const late = shop({ pendingPayments: [owed({ payBy: new Date(2026, 10, 28).toISOString() })] as any });
    expect(getPendingSummary(late).overdue.map(p => p.id)).toEqual(['laundry-r1']);
    expect(payByDue(late, NOW).map(item => item.name)).toEqual(['Joyce']);
    const later = shop({ pendingPayments: [owed({ payBy: new Date(2026, 11, 5).toISOString() })] as any });
    expect(payByDue(later, NOW)).toHaveLength(0);
    expect(getPendingSummary(later).overdue).toHaveLength(0);
  });

  it('Money owed has the Pay by box on every open balance', () => {
    const source = readSource('src/components/PendingPayments.tsx');
    expect(source).toContain('data-pay-by');
    expect(source).toContain('setPendingPayBy(store, p.id, fromDateBox(event.target.value))');
  });
});

describe('the screens', () => {
  it('Back is only the button: no bar across the screen', () => {
    const index = readSource('src/pages/Index.tsx');
    expect(index).toContain('className="sticky z-20 w-fit py-1 -mb-2" style={{ top: headerHeight }} data-back-bar');
    const analytics = readSource('src/components/analytics/BusinessAnalytics.tsx');
    expect(analytics).toContain('className="sticky z-20 w-fit py-1.5 -mt-2 -mb-2" style={{ top: pinTop }} data-back-bar');
  });

  it('every sheet with a bar on top closes when the bar is pulled down', () => {
    for (const file of ['src/components/NotificationDrawer.tsx', 'src/components/settings/ContactOptionsSheet.tsx', 'src/components/settings/ExportSheet.tsx', 'src/pages/index/MoreMenuSheet.tsx']) {
      expect(readSource(file)).toContain('<SheetHandle onClose=');
    }
  });

  it('pulled far enough, it closes; a small pull springs back', () => {
    // jsdom has no PointerEvent: a mouse event carrying a pointer id stands in.
    if (typeof window.PointerEvent === 'undefined') {
      class TestPointerEvent extends MouseEvent {
        pointerId: number;
        constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; }
      }
      (window as unknown as { PointerEvent: typeof TestPointerEvent }).PointerEvent = TestPointerEvent;
    }
    vi.useFakeTimers();
    const onClose = vi.fn();
    const { container } = render(<div><SheetHandle onClose={onClose} /></div>);
    const handle = container.querySelector('[data-sheet-handle]') as HTMLElement;
    fireEvent.pointerDown(handle, { clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientY: 110, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientY: 110, pointerId: 1 });
    vi.advanceTimersByTime(300);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(handle, { clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientY: 260, pointerId: 1 });
    vi.advanceTimersByTime(300);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
