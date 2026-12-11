import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { StoreData } from '@/types/store';
import type { LocalLaundryRecord } from '@/lib/laundry-offline';

vi.mock('@/lib/store-data', async importOriginal => ({ ...(await importOriginal<object>()), saveStoreDurably: vi.fn(async () => undefined) }));
vi.mock('@/lib/shop-laundry', async importOriginal => ({ ...(await importOriginal<object>()), shopLaundryRecords: () => [] }));

import {
  auditProblems, auditReportText, auditSteps, clothesInShop, codeMatches, expectedCash, saveSignedAudit, startShopAudit,
} from '@/lib/shop-audit';
import { staffPinHash } from '@/lib/staff-pin';
import ShopAudit from '@/components/ShopAudit';

afterEach(() => { cleanup(); localStorage.clear(); });

const owner = { name: 'Owner', role: 'owner' };
function laundryShop(extra: Partial<StoreData> = {}): StoreData {
  return {
    accessCode: 'TST123', storeName: 'Audit test laundry', storeType: 'laundry', category: 'other', createdAt: '2026-01-01',
    products: [], sales: [], expenses: [], customers: [], pendingPayments: [],
    staffMembers: [{ id: 'w1', name: 'Ada', pin: '4321', role: 'attendant' } as never],
    ...extra,
  } as StoreData;
}
const bag = (ref: string, extra: Partial<LocalLaundryRecord> = {}) => ({
  clientRef: ref, accessCode: 'TST123', tagCode: ref.toUpperCase(), customerName: `Customer ${ref}`, customerPhone: '',
  serviceId: 's', serviceName: 'Wash', pricing: 'per_item', billingQuantity: 1, total: 1000, notes: '',
  garments: [{ garmentType: 'Shirt', quantity: 4 }], pieceCount: 4, garmentSummary: '4 shirts', createdAt: '2026-12-01', syncStatus: 'synced',
  workflowStage: 'ready', ...extra,
}) as LocalLaundryRecord;

describe('what the audit expects', () => {
  it('lists only the bags whose clothes are in the shop, net of pieces already handed over', () => {
    const clothes = clothesInShop([
      bag('a1'),
      bag('a2', { workflowStage: 'collected' }),
      bag('a3', { runStatus: 'out_for_delivery' as never }),
      bag('a4', { pickups: [{ id: 'p', at: '2026-12-02', lines: [{ garment: 'Shirt', quantity: 3 }] } as never] }),
      bag('a5', { pickups: [{ id: 'p', at: '2026-12-02', lines: [{ garment: 'Shirt', quantity: 4 }] } as never] }),
    ]);
    expect(clothes.map(c => [c.tag, c.pieces])).toEqual([['A1', 4], ['A4', 1]]);
  });

  it('has no cash figure for a laundry until its first audit, then works from that count', () => {
    const shop = laundryShop();
    expect(expectedCash(shop)).toBeNull();
    const first = startShopAudit(shop, { reason: 'spot_check', by: owner }, [], new Date('2026-12-01T10:00:00Z'));
    const signed = saveSignedAudit(shop, { ...first, cash: { expected: null, counted: 20000 }, signatures: [{ ...owner, signed: true, at: '2026-12-01T10:00:00Z' }] }, { applyCounts: true }, new Date('2026-12-01T10:00:00Z'));
    const later = {
      ...signed,
      sales: [
        { id: 'laundry-1', productId: 'x', productName: 'Wash', quantity: 1, unitPrice: 5000, total: 5000, profit: 5000, date: '2026-12-02T09:00:00Z', paymentMethod: 'cash' },
        { id: 'laundry-2', productId: 'x', productName: 'Wash', quantity: 1, unitPrice: 3000, total: 3000, profit: 3000, date: '2026-12-02T09:30:00Z', paymentMethod: 'transfer' },
        { id: 'old', productId: 'x', productName: 'Wash', quantity: 1, unitPrice: 9000, total: 9000, profit: 9000, date: '2026-11-30T09:00:00Z', paymentMethod: 'cash' },
      ],
      expenses: [{ id: 'e1', amount: 1500, date: '2026-12-02T12:00:00Z', category: 'Utilities', paidFrom: 'cash' }],
    } as StoreData;
    expect(expectedCash(later)).toBe(23500);
  });

  it('sets the steps from the shop and includes what is owed both ways', () => {
    const shop = laundryShop({
      supplies: [{ id: 'nylon', name: 'Nylon', unit: 'bags', stockCount: { quantity: 50, at: '2026-12-01T00:00:00Z' } } as never],
      pendingPayments: [{ id: 'd1', customerName: 'Chika', items: [], total: 5000, paid: 1000, balance: 4000, createdAt: '2026-12-01', status: 'pending', events: [], saleIds: [] }],
      loans: [{ id: 'l1', amount: 30000, source: 'Cooperative', date: '2026-10-01', status: 'active' }],
      laundryEquipment: [{ id: 'm1', name: 'Washer 1', kind: 'washer', active: true, createdAt: '2026-01-01' } as never],
    });
    const audit = startShopAudit(shop, { reason: 'worker_leaving', by: owner, leaving: { name: 'Ada', role: 'attendant', staffId: 'w1' }, takingOver: owner }, [bag('a1')]);
    expect(auditSteps(audit)).toEqual(['cash', 'clothes', 'stock', 'owed', 'we_owe', 'things']);
    expect(audit.stock[0]).toMatchObject({ name: 'Nylon', expected: 50 });
    expect(audit.owedToUs).toEqual([{ id: 'd1', customer: 'Chika', balance: 4000 }]);
    expect(audit.weOwe.map(i => i.label)).toContain('Loan from Cooperative');
    expect(audit.equipment.map(t => t.name)).toEqual(['Washer 1', 'Shop keys', 'Shop phone']);
  });
});

describe('signing', () => {
  it('checks each person against their own code', async () => {
    const shop = laundryShop();
    expect(await codeMatches(shop, owner, 'TST123')).toBe(true);
    expect(await codeMatches(shop, owner, '4321')).toBe(false);
    expect(await codeMatches(shop, { name: 'Ada', role: 'attendant', staffId: 'w1' }, '4321')).toBe(true);
    expect(await codeMatches(shop, { name: 'Ada', role: 'attendant', staffId: 'w1' }, 'TST123')).toBe(false);
    // A PIN kept only as a hash still signs.
    const hashed = { ...shop, staffMembers: await Promise.all((shop.staffMembers || []).map(async m => ({ ...m, pin: '', pinHash: await staffPinHash(shop, m.pin) }))) };
    expect(await codeMatches(hashed, { name: 'Ada', role: 'attendant', staffId: 'w1' }, '4321')).toBe(true);
    expect(await codeMatches(hashed, { name: 'Ada', role: 'attendant', staffId: 'w1' }, '1234')).toBe(false);
  });

  it('keeps the audit, names the problems, and makes the counts the new stock figures', () => {
    const shop = laundryShop({
      storeType: 'provision', category: 'retail',
      products: [{ id: 'p1', name: 'Milk', costPrice: 100, price: 150, quantity: 10 } as never, { id: 'p2', name: 'Sugar', costPrice: 100, price: 150, quantity: 5 } as never],
    });
    const audit = startShopAudit(shop, { reason: 'spot_check', by: owner });
    const counted = {
      ...audit,
      stock: audit.stock.map(line => line.id === 'p1' ? { ...line, counted: 8, note: 'Two spoilt' } : line),
      equipment: audit.equipment.map(t => t.name === 'Shop phone' ? { ...t, here: false, note: 'With Ada' } : { ...t, here: true }),
      signatures: [{ ...owner, signed: true, at: '2026-12-11T10:00:00Z' }],
    };
    expect(auditProblems(counted)).toEqual(['1 stock item does not match', '1 thing not here']);
    const saved = saveSignedAudit(shop, counted, { applyCounts: true });
    expect(saved.shopAudits).toHaveLength(1);
    expect(saved.shopAudits![0].signedAt).toBeTruthy();
    expect(saved.products.find(p => p.id === 'p1')!.quantity).toBe(8);
    expect(saved.products.find(p => p.id === 'p2')!.quantity).toBe(5);
    expect(saved.activityLogs![0].action).toMatch(/Shop audit .* signed/);
    const text = auditReportText(saved, saved.shopAudits![0]);
    expect(text).toContain('Milk: should be 10, counted 8 — Two spoilt');
    expect(text).toContain('Not here: Shop phone (With Ada)');
    expect(text).toContain('Stock: 1 not matching, 1 not counted');
  });
});

describe('the audit screen', () => {
  it('lets the owner count, sign with the access code and save', async () => {
    const shop = laundryShop({ storeType: 'provision', category: 'retail', products: [{ id: 'p1', name: 'Milk', costPrice: 100, price: 150, quantity: 10 } as never] });
    const onUpdate = vi.fn();
    render(<ShopAudit store={shop} onUpdate={onUpdate} currentUser={{ role: 'owner', name: 'Owner' }} />);

    fireEvent.click(screen.getByRole('button', { name: 'Start audit' }));
    expect(screen.getByText('Step 1 of 3')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Cash counted'), { target: { value: '5000' } });
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Milk matches' }));
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    for (const here of screen.getAllByRole('button', { name: 'Here' })) fireEvent.click(here);
    fireEvent.click(screen.getByRole('button', { name: 'Check and sign' }));

    expect(screen.getByRole('button', { name: 'Waiting for signatures' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Owner's code"), { target: { value: 'WRONG' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign' }));
    expect(await screen.findByText('That code is not right.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Owner's code"), { target: { value: 'TST123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save audit' }));

    await vi.waitFor(() => expect(onUpdate).toHaveBeenCalled());
    const saved = onUpdate.mock.calls[0][0] as StoreData;
    expect(saved.shopAudits).toHaveLength(1);
    expect(saved.shopAudits![0].cash.counted).toBe(5000);
    expect(await screen.findByText('Send report on WhatsApp')).toBeInTheDocument();
  });

  it('does not let a manager audit a manager leaving, or anyone but the owner and managers in', () => {
    const shop = laundryShop();
    render(<ShopAudit store={shop} onUpdate={vi.fn()} currentUser={{ role: 'manager', name: 'Musa', id: 'm9' }} />);
    expect(screen.queryByRole('button', { name: 'Manager leaving' })).not.toBeInTheDocument();
    cleanup();
    render(<ShopAudit store={shop} onUpdate={vi.fn()} currentUser={{ role: 'attendant', name: 'Ada', id: 'w1' }} />);
    expect(screen.getByText('Only the owner or a manager can audit the shop.')).toBeInTheDocument();
  });
});

describe('reaching the audit', () => {
  it('is a screen the app lets a shop stay on, so opening it does not bounce back to Home', async () => {
    const nav = await import('@/pages/index/navigation');
    const stayable = new Set([...nav.RETAIL_MAIN_TABS, ...nav.RETAIL_MORE_ITEMS].map(item => item.id));
    const games = new Set([...nav.GAMES_MAIN_TABS, ...nav.GAMES_MORE_ITEMS].map(item => item.id));
    expect(stayable.has('shop-audit')).toBe(true);
    expect(games.has('shop-audit')).toBe(true);
    // Every button in the More menu that opens a screen directly has to lead somewhere it can stay.
    for (const tab of Object.values(nav.FLAT_CATEGORY_TABS)) if (tab) expect(stayable, tab).toContain(tab);
  });
});
