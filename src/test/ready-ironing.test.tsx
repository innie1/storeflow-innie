import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StaffMember, StoreData } from '@/types/store';
import { confirmIroning, firstReadyAt, includesIroning, ironingRemaining, readyIroning, settleReadyIroning, type IroningBundle } from '@/lib/ready-ironing';
import { workerEarnings } from '@/lib/piece-work';
import ConfirmIroning from '@/components/laundry/ConfirmIroning';
import { commitIroningPayment } from '@/lib/commit-ironing-payment';
import { shopStorage } from '@/lib/shop-storage';
import { laundryLocalStorageKey } from '@/lib/laundry-offline';
import ReadyIroningEarnings from '@/components/laundry/ReadyIroningEarnings';
import { useState } from 'react';
import { leavingPay, workerLeaves } from '@/lib/worker-leaving';
import { monthlySpending } from '@/lib/where-money-goes';

const monday = new Date(2026, 10, 23, 9);
const friday = new Date(2026, 10, 27, 9);
const from = new Date(2026, 10, 23).getTime();
const to = new Date(2026, 10, 30).getTime();
const destiny = { id: 'destiny', name: 'Destiny', payType: 'salary_piece', pieceRates: [{ task: 'ironing', garmentType: '*', rate: 100 }] } as StaffMember;
const alex = { id: 'alex', name: 'Alex', payType: 'per_piece', pieceRates: [{ task: 'ironing', garmentType: '*', rate: 80 }] } as StaffMember;
const bundle: IroningBundle = {
  clientRef: 'order-a', tagCode: 'EXAMPLE', customerName: 'Test customer', serviceId: 'wash-iron', serviceName: 'Full Service',
  garments: [{ garmentType: 'Shirt', quantity: 4 }, { garmentType: 'shirt', quantity: 6 }], workflowStage: 'ready',
  stageHistory: [{ stage: 'ready', at: monday.toISOString(), by: 'Packer' }, { stage: 'ready', at: friday.toISOString(), by: 'Destiny' }],
};
const shop = () => ({
  accessCode: 'IRON-TEST', storeType: 'laundry', storeName: 'Test laundry', staffMembers: [destiny, alex],
  products: [], sales: [], pieceWork: [], workerPayments: [], expenses: [], cashBalance: 5000, bankBalance: 2000,
}) as unknown as StoreData;
const claim = (store: StoreData, who: StaffMember, quantity: number) => confirmIroning(store, who, bundle, [{ garmentType: 'Shirt', quantity }]);

afterEach(() => { cleanup(); vi.restoreAllMocks(); shopStorage.removeItem('storeflow_IRON-TEST'); shopStorage.removeItem(laundryLocalStorageKey('IRON-TEST')); });

describe('ready ironing payroll in a test shop', () => {
  it('recognizes Full service and Iron only, and excludes Wash only and unknown services', () => {
    expect(includesIroning(bundle)).toBe(true);
    expect(includesIroning({ serviceId: 'custom-2', serviceName: 'Ironing Only' })).toBe(true);
    expect(includesIroning({ serviceId: 'wash-only', serviceName: 'Full Service' })).toBe(false);
    expect(includesIroning({ serviceId: 'custom', serviceName: 'Express bag' })).toBe(false);
    const store = shop();
    expect(confirmIroning(store, destiny, { ...bundle, serviceId: 'wash-only' }, bundle.garments)).toBe(store);
  });

  it('uses actual ironers, caps shared pieces, and uses the first ready date', () => {
    const first = claim(shop(), destiny, 6);
    expect(ironingRemaining(first, bundle)).toEqual([{ garmentType: 'Shirt', quantity: 4 }]);
    expect(claim(first, alex, 5)).toBe(first);
    expect(claim(first, destiny, 6)).toBe(first);
    const both = claim(first, alex, 4);
    expect(ironingRemaining(both, bundle)).toEqual([]);
    expect(firstReadyAt(bundle)).toBe(monday.getTime());
    expect(readyIroning(both, destiny, [bundle], from, to).rows).toMatchObject([{ status: 'owed', amount: 600, at: monday.getTime() }]);
    expect(readyIroning(both, alex, [bundle], from, to).rows).toMatchObject([{ status: 'owed', amount: 320 }]);
    expect(readyIroning(both, alex, [{ ...bundle, workflowStage: 'ironing' }], from, to).rows).toEqual([]);
    expect(readyIroning(both, destiny, [bundle], friday.getTime(), to).rows).toEqual([]);
  });

  it('holds absent attribution, missing rates and conflicting counts for review', () => {
    const store = shop();
    expect(readyIroning(store, destiny, [bundle], from, to).unassigned).toHaveLength(1);
    const worker = { ...destiny, pieceRates: [] };
    const missing = claim(store, worker, 6);
    expect(readyIroning(missing, worker, [bundle], from, to).rows[0].status).toBe('missing-rate');
    const damaged = { ...missing, ironingClaims: [{ clientRef: bundle.clientRef, garmentType: 'shirt', quantity: 5 }] };
    expect(readyIroning(damaged, destiny, [bundle], from, to).rows[0].status).toBe('conflict');
    expect(ironingRemaining({ pieceWork: [], ironingClaims: damaged.ironingClaims }, bundle)[0].quantity).toBe(5);
  });

  it('records a payout for the exact work and cannot pay it a second time', async () => {
    const store = claim(claim(shop(), destiny, 6), alex, 4);
    const ids = readyIroning(store, destiny, [bundle], from, to).rows.map(row => row.entry.id);
    const saved = settleReadyIroning(store, destiny, [bundle], ids, from, to, 'bank');
    expect(saved.workerPayments).toMatchObject([{ amount: 600, pieceWorkIds: ids }]);
    expect(saved.expenses).toMatchObject([{ amount: 600, paidFrom: 'bank' }]);
    expect(saved.bankBalance).toBe(1400);
    expect(workerEarnings(saved, destiny.id)).toMatchObject({ piecesPaid: 6, piecesOwed: 0 });
    expect(settleReadyIroning(saved, destiny, [bundle], ids, from, to, 'bank')).toBe(saved);
    expect(readyIroning(saved, destiny, [], from, to).rows[0].status).toBe('paid');
    expect(readyIroning(saved, alex, [bundle], from, to).rows[0].status).toBe('owed');
    const committed = await commitIroningPayment(store, destiny, [bundle], ids, from, to, 'bank');
    expect(committed.workerPayments).toHaveLength(1);
    await expect(commitIroningPayment(committed, destiny, [bundle], ids, from, to, 'bank')).rejects.toThrow();
  });

  it('shows the Ready week in Earnings and updates the paid amount after a transfer', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(to + 60_000);
    const store = claim(shop(), destiny, 6);
    shopStorage.setItem(laundryLocalStorageKey(store.accessCode), JSON.stringify([{ ...bundle, accessCode: store.accessCode, createdAt: monday.toISOString(), syncStatus: 'pending' }]));
    function TestShop() {
      const [current, setCurrent] = useState(store);
      return <ReadyIroningEarnings store={current} worker={destiny} canPay onUpdate={setCurrent} />;
    }
    render(<TestShop />);
    const earnings = within(screen.getByRole('region', { name: 'Ready ironing earnings' }));
    expect(earnings.queryByRole('button', { name: /Mark paid/ })).toBeNull();
    fireEvent.change(earnings.getByRole('combobox', { name: 'Earnings period' }), { target: { value: 'last-week' } });
    fireEvent.click(earnings.getByRole('button', { name: 'Mark paid · ₦600' }));
    fireEvent.change(earnings.getByRole('combobox', { name: 'Worker payment method' }), { target: { value: 'bank' } });
    fireEvent.click(earnings.getByRole('button', { name: 'Confirm paid' }));
    expect(await earnings.findByText('Paid', { selector: 'span' })).toBeInTheDocument();
    expect(earnings.queryByRole('button', { name: /Mark paid/ })).toBeNull();
  });

  it('lists older bundles without a Ready date in review and excludes them from payroll', () => {
    const store = claim(shop(), destiny, 6);
    const early = { ...bundle, stageHistory: [] };
    const report = readyIroning(store, destiny, [early], from, to);
    expect(report.undated).toEqual([early]);
    expect(report.rows).toEqual([]);
  });

  it('uses the same ready ironing in final pay and in current-month commitments', () => {
    const store = claim(shop(), destiny, 6);
    shopStorage.setItem(laundryLocalStorageKey(store.accessCode), JSON.stringify([{ ...bundle, accessCode: store.accessCode, createdAt: monday.toISOString() }]));
    const previous = new Date(2026, 9, 31, 17);
    store.expenses = [{ id: 'fixed-ex', category: 'Utilities', amount: 500, date: previous.toISOString() }];
    expect(monthlySpending(store, friday.getTime())).toMatchObject({ paid: 0, expectedTotal: 600 });
    expect(leavingPay(store, destiny, friday.getTime())).toMatchObject({ pieces: 600, readyIroningAmount: 600, total: 600, piecesWaiting: 0 });
    const closed = workerLeaves(store, destiny.id, { lastDay: friday.getTime(), amount: 600, paidFrom: 'cash', now: friday.getTime() });
    expect(closed.workerPayments).toMatchObject([{ amount: 600, pieceWorkIds: [store.pieceWork![0].id] }]);
    expect(readyIroning(closed, destiny, [bundle], from, to).rows[0].status).toBe('paid');
    expect(monthlySpending(closed, friday.getTime())).toMatchObject({ paid: 600, expectedTotal: 0 });
  });

  it('prefills exactly the unclaimed pieces and allows the worker to confirm only their share', async () => {
    const store = claim(shop(), destiny, 6);
    const update = vi.fn();
    render(<ConfirmIroning store={store} worker={alex} bundle={bundle} onUpdate={update} onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Confirm 4 pieces' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Choose some pieces' }));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Pieces of Shirt ironed' }), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 2 pieces' }));
    await screen.findByRole('button', { name: 'Confirm 2 pieces' });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ pieceWork: expect.arrayContaining([expect.objectContaining({ workerId: alex.id, quantity: 2 })]) }));
  });
});
