import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { StoreData } from '@/types/store';
import { bringBackWorker, leavingPay, workerLeaves } from '@/lib/worker-leaving';
import { notPaidYet, unpaidAsks, costPlan } from '@/lib/cost-plan';
import { workerEarnings } from '@/lib/piece-work';
import StaffManagement from '@/components/StaffManagement';

vi.mock('@/components/Toast', () => ({ showToast: vi.fn() }));

/**
 * A worker who leaves or is let go.
 *
 * Asked by the owner: "what if we fire a worker, or a worker quits?" Deleting
 * lost what the shop still owed them. Now: pick the last day, see what is
 * owed, pay it, and they move to Past workers - unable to sign in, never
 * reminded about again, and able to be brought back.
 */

const CODE = 'LEFT01';
const DAY = 86_400_000;

const bisi = {
  id: 'b', name: 'Bisi Ola', role: 'manager', pin: '1234', monthlySalary: 50_000, payType: 'monthly', payDay: 28,
  addedAt: new Date(2026, 0, 5).toISOString(), permissions: { sales: true, inventory: false, reports: false, settings: false },
};

const piece = (amount: number, approved = true) => ({
  id: `pw${amount}${approved}`, workerId: 'b', workerName: 'Bisi Ola', clientRef: 'r', tagCode: 't', customerName: 'Joy',
  task: 'iron', garmentType: 'Shirt', quantity: 1, rate: amount, amount, at: new Date(2026, 10, 10).toISOString(),
  approved, ...(approved ? { approvedAt: new Date(2026, 10, 10).toISOString() } : {}),
});

const shop = (over: Partial<StoreData> = {}): StoreData => ({
  id: 's', storeId: 'SF-L', storeName: 'Washlie', accessCode: CODE, storeType: 'laundry', businessType: 'laundry',
  products: [], sales: [], customers: [], expenses: [], pendingPayments: [], staffMembers: [bisi], cashBalance: 100_000,
  createdAt: new Date(2026, 0, 1).toISOString(),
  ...over,
} as unknown as StoreData);

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('what is still owed on leaving', () => {
  it('salary from the day after the last pay day, to the last day of work', () => {
    const owed = leavingPay(shop(), bisi as any, new Date(2026, 10, 15).getTime());
    // 29 Oct to 15 Nov is 18 days of a 31-day pay month.
    expect(owed.salary).toBe(Math.round(50_000 * 18 / 31));
    expect(owed.salaryFrom).toBe(new Date(2026, 9, 29).getTime());
    expect(owed.total).toBe(owed.salary);
  });

  it('leaving on the pay day itself is the whole month', () => {
    expect(leavingPay(shop(), bisi as any, new Date(2026, 10, 28).getTime()).salary).toBe(50_000);
  });

  it('somebody who started after the last pay day is owed from their first day', () => {
    const late = { ...bisi, addedAt: new Date(2026, 10, 5).toISOString() };
    expect(leavingPay(shop(), late as any, new Date(2026, 10, 15).getTime()).salary).toBe(Math.round(50_000 * 11 / 31));
  });

  it('no pay day picked: the salary is not guessed', () => {
    const noDay = { ...bisi, payDay: undefined };
    expect(leavingPay(shop(), noDay as any, new Date(2026, 10, 15).getTime()).salary).toBeNull();
  });

  it('approved pieces not yet paid count; pieces waiting for an OK do not', () => {
    const store = shop({ pieceWork: [piece(4_500), piece(700, false)] as any, staffMembers: [{ ...bisi, payType: 'salary_piece' }] as any });
    const owed = leavingPay(store, store.staffMembers![0], new Date(2026, 10, 15).getTime());
    expect(owed.pieces).toBe(4_500);
    expect(owed.piecesWaiting).toBe(700);
    expect(owed.total).toBe(Math.round(50_000 * 18 / 31) + 4_500);
  });
});

describe('leaving, and coming back', () => {
  it('pays the pieces first, the rest as salary, and moves them to Past workers with no PIN', () => {
    const store = shop({ pieceWork: [piece(4_500)] as any, staffMembers: [{ ...bisi, payType: 'salary_piece' }] as any });
    const next = workerLeaves(store, 'b', { lastDay: new Date(2026, 10, 15).getTime(), amount: 34_500, paidFrom: 'bank', now: new Date(2026, 10, 16, 10).getTime() });
    expect(next.staffMembers).toHaveLength(0);
    expect(next.pastStaff?.[0]).toMatchObject({ id: 'b', pin: '', leftAt: new Date(2026, 10, 15).toISOString(), lastPay: { amount: 34_500, paidFrom: 'bank' } });
    expect(next.expenses.map(e => [e.category, e.amount, e.paidFrom])).toEqual(expect.arrayContaining([
      ['Piece work', 4_500, 'bank'], ['Salaries', 30_000, 'bank'],
    ]));
    expect(workerEarnings(next, 'b').balance).toBe(0);
  });

  it('closing with nothing to pay records no expense', () => {
    const next = workerLeaves(shop(), 'b', { lastDay: Date.now(), amount: 0, paidFrom: 'cash' });
    expect(next.expenses).toHaveLength(0);
    expect(next.pastStaff?.[0].lastPay).toBeUndefined();
  });

  it('a "Not yet" salary ask stops once they have left', () => {
    const now = new Date(2026, 10, 28, 12).getTime();
    const store = shop();
    const line = costPlan(store, now).lines.find(item => item.kind === 'salary')!;
    notPaidYet(store, line, now);
    expect(unpaidAsks(store, now + DAY)).toHaveLength(1);
    const gone = workerLeaves(store, 'b', { lastDay: now, amount: 0, paidFrom: 'cash' });
    expect(unpaidAsks(gone, now + DAY)).toHaveLength(0);
  });

  it('brought back with a new PIN, starting again today', () => {
    const gone = workerLeaves(shop(), 'b', { lastDay: Date.now(), amount: 0, paidFrom: 'cash' });
    const now = new Date(2026, 11, 1, 9).getTime();
    const back = bringBackWorker(gone, 'b', { pin: '4321' }, now);
    expect(back.pastStaff).toHaveLength(0);
    expect(back.staffMembers?.[0]).toMatchObject({ id: 'b', pin: '4321', addedAt: new Date(now).toISOString() });
    expect(back.staffMembers?.[0].leftAt).toBeUndefined();
  });
});

describe('the staff screen', () => {
  it('opens the leaving box from worker actions and keeps the worker in Past workers', () => {
    const onUpdate = vi.fn();
    render(<StaffManagement store={shop()} onUpdate={onUpdate} currentUser={{ role: 'owner', name: 'Owner' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Manage Bisi Ola' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark as left' }));
    expect(screen.getByRole('dialog', { name: 'Bisi is leaving' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pay and close' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close without recording payment' }));
    const saved = onUpdate.mock.calls.at(-1)![0] as StoreData;
    expect(saved.pastStaff?.map(member => member.id)).toEqual(['b']);
  });

  it('Past workers is folded shut; Bring back opens the form to give a new PIN', () => {
    const gone = workerLeaves(shop(), 'b', { lastDay: new Date(2026, 10, 15).getTime(), amount: 0, paidFrom: 'cash' });
    render(<StaffManagement store={gone} onUpdate={vi.fn()} currentUser={{ role: 'owner', name: 'Owner' }} />);
    expect(screen.queryByRole('button', { name: 'Bring back Bisi Ola' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Past workers \(1\)/ }));
    expect(screen.getByText(/Left 15 Nov 2026/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Bring back Bisi Ola' }));
    expect(screen.getByText('Bring back Bisi Ola')).toBeTruthy();
  });

  it('no bin button: nobody is deleted by mistake', () => {
    render(<StaffManagement store={shop()} onUpdate={vi.fn()} currentUser={{ role: 'owner', name: 'Owner' }} />);
    expect(screen.queryByText('Remove Employee Account?')).toBeNull();
    expect(document.querySelector('.lucide-trash2, .lucide-trash-2')).toBeNull();
  });
});
