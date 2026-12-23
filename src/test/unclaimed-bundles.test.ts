import { beforeEach, describe, expect, it } from 'vitest';
import type { StoreData } from '@/types/store';
import { createLocalLaundryRecord, setLocalLaundryStage } from '@/lib/laundry-offline';
import { uncollectedBundles, setUnclaimedDays, keepBundleUntil, closeUnclaimed, setStorageFee } from '@/lib/uncollected';

const CODE = 'UNCL';
const shop = { accessCode: CODE, pendingPayments: [] } as unknown as StoreData;
const DAY = 86400000;
beforeEach(() => localStorage.clear());
const ready = () => { const r = createLocalLaundryRecord({ accessCode: CODE, customerName: 'Mrs V', customerPhone: '08030000000', serviceId: 's', serviceName: 'Full Service', pricing: 'per_piece', billingQuantity: 1, total: 1500, garments: [{ garmentType: 'Shirt', quantity: 3, unitPrice: 500, subtotal: 1500 }] } as any); setLocalLaundryStage(CODE, r.clientRef, 'ready'); return r; };

describe('unclaimed clothes', () => {
  it('is unclaimed after 30 days, or after the owner\'s own number', () => {
    ready();
    expect(uncollectedBundles(shop, Date.now() + 29 * DAY).unclaimed).toBe(0);
    expect(uncollectedBundles(shop, Date.now() + 31 * DAY).unclaimed).toBe(1);
    setUnclaimedDays(CODE, 10);
    expect(uncollectedBundles(shop, Date.now() + 11 * DAY).unclaimed).toBe(1);
  });
  it('a date for one bundle wins, and closing it takes it off the list', () => {
    const r = ready();
    keepBundleUntil(CODE, r.clientRef, new Date(Date.now() + 60 * DAY).toISOString().slice(0, 10));
    expect(uncollectedBundles(shop, Date.now() + 40 * DAY).unclaimed).toBe(0);
    closeUnclaimed(CODE, r.clientRef);
    expect(uncollectedBundles(shop).count).toBe(0);
  });
  it('a storage fee is off until the owner turns it on, then counts a day at a time after their days or date', () => {
    const r = ready();
    expect(uncollectedBundles(shop, Date.now() + 40 * DAY).storageFees).toBe(0);
    setStorageFee(CODE, { on: true, amount: 200, afterDays: 14 });
    expect(uncollectedBundles(shop, Date.now() + 10 * DAY).storageFees).toBe(0);
    expect(uncollectedBundles(shop, Date.now() + 16.5 * DAY).list[0].storageFee).toBe(600);
    keepBundleUntil(CODE, r.clientRef, new Date(Date.now() + 20 * DAY).toISOString().slice(0, 10));
    expect(uncollectedBundles(shop, Date.now() + 16.5 * DAY).storageFees).toBe(0);
    setStorageFee(CODE, { on: false });
    expect(uncollectedBundles(shop, Date.now() + 60 * DAY).storageFees).toBe(0);
  });
});
