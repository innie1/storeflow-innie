import { describe, expect, it } from 'vitest';
import { noticeFocusKey } from '@/lib/notice-focus';

describe('a tapped notification knows what it is about', () => {
  it('a bundle whose service or customer was changed, or charged under the list', () => {
    expect(noticeFocusKey({ id: 'service-change-lr-ab12-cd34-1766480000000', actionTab: 'laundry-records', text: '' })).toBe('job:lr-ab12-cd34');
    expect(noticeFocusKey({ id: 'customer-change-lr-9-1766480000000', actionTab: 'laundry-records', text: '' })).toBe('job:lr-9');
    expect(noticeFocusKey({ id: 'price-cut-lr-7', actionTab: 'laundry-records', text: '' })).toBe('job:lr-7');
  });

  it('a price list change, an expense, a phone asking to join, an online order, a product', () => {
    expect(noticeFocusKey({ id: 'service-change-req1', actionTab: 'inventory', text: '' })).toBe('price-change:req1');
    expect(noticeFocusKey({ id: 'staff-expense-e1', actionTab: 'expenses', text: '' })).toBe('expense:e1');
    expect(noticeFocusKey({ id: 'device-request-d1', actionTab: 'staff', text: '' })).toBe('device:d1');
    expect(noticeFocusKey({ id: 'uuid', actionTab: 'orders', text: 'Ada placed order #SF1234.' })).toBe('order:SF1234');
    expect(noticeFocusKey({ id: 'low-p1', actionTab: 'inventory', actionParam: 'product:p1', text: '' })).toBe('product:p1');
  });

  it('nothing for a notice about the shop as a whole', () => {
    expect(noticeFocusKey({ id: 'laundry-flow-2026-12-21', actionTab: 'laundry-records', text: '' })).toBeNull();
    expect(noticeFocusKey({ id: 'x', actionTab: 'dashboard', text: '' })).toBeNull();
  });
});
