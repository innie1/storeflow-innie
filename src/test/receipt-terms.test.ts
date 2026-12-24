// @vitest-environment node
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generatePlainTextReceipt, receiptTerms } from '@/lib/print-engine';
import { buildLaundryWhatsAppPayload } from '@/lib/laundry-whatsapp';
import { readSource } from './helpers/source';

const TERMS = 'Clothes left over 30 days may be given away.\nWe are not liable for colour run.';

describe('receipt terms', () => {
  it('print only when the owner ticks Show on receipt', () => {
    expect(receiptTerms({ receiptTerms: TERMS, showReceiptTerms: true })).toBe(TERMS);
    expect(receiptTerms({ receiptTerms: TERMS, showReceiptTerms: false })).toBe('');
    expect(receiptTerms({ receiptTerms: TERMS })).toBe('');
    expect(receiptTerms(undefined)).toBe('');
  });

  it('stay short: at most 6 lines, blank lines dropped', () => {
    expect(receiptTerms({ receiptTerms: 'a\n\nb\nc\nd\ne\nf\ng', showReceiptTerms: true })).toBe('a\nb\nc\nd\ne\nf');
    expect(receiptTerms({ receiptTerms: 'x'.repeat(600), showReceiptTerms: true })).toHaveLength(480);
  });

  it('go at the bottom of a printed receipt', () => {
    const text = generatePlainTextReceipt({
      storeName: 'Washlie', receiptNumber: 'R1', date: '2026-12-12', items: [], subtotal: 0, discount: 0, total: 0, paid: 0, balance: 0,
      paymentMethod: 'cash', terms: TERMS,
    });
    expect(text.trimEnd().endsWith(TERMS)).toBe(true);
  });

  it('go on the laundry receipt sent when clothes come in, and not on later messages', () => {
    const shop: any = { storeName: 'Washlie', products: [], sales: [], customers: [], profile: {}, managerSettings: { receiptTerms: TERMS, showReceiptTerms: true } };
    const order = (stage: string) => ({
      client_ref: 'r1', order_number: 'K7M2Q9', customer_name: 'Ada', customer_phone: '08012345678', workflow_stage: stage, status: 'Accepted', total: 1000,
      service_metadata: { tag_code: 'K7M2Q9', service_name: 'Wash', garment_count: 1 }, order_items: [],
    });
    expect(buildLaundryWhatsAppPayload(shop, order('received'))?.message).toContain(TERMS);
    expect(buildLaundryWhatsAppPayload(shop, order('ready'))?.message).not.toContain(TERMS);
    expect(buildLaundryWhatsAppPayload({ ...shop, managerSettings: { receiptTerms: TERMS } }, order('received'))?.message).not.toContain(TERMS);
  });
});

describe('a worker\'s copy of the shop', () => {
  let db: PGlite;
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`create table public.stores (id uuid primary key, data jsonb);
      insert into public.stores values ('00000000-0000-0000-0000-000000000001',
        '{"storeName":"Washlie","managerSettings":{"receiptTerms":"No refunds after pickup.","showReceiptTerms":true,"ownerPassword":"secret","recoveryEmail":"me@example.com"}}');`);
    await db.exec(readSource('supabase/migrations/20261212130000_receipt_terms_for_workers.sql'));
  });
  afterAll(async () => { await db.close(); });

  it('carries the receipt terms, and still none of the owner\'s private settings', async () => {
    const view = (await db.query<{ v: { managerSettings: Record<string, unknown> } }>(
      'select public.staff_shop_view(s, \'w1\') as v from public.stores s')).rows[0].v;
    expect(view.managerSettings).toEqual({ receiptTerms: 'No refunds after pickup.', showReceiptTerms: true });
  });
});
