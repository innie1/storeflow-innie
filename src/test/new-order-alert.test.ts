// @vitest-environment node
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readSource } from './helpers/source';

const SHOP = '00000000-0000-0000-0000-000000000001';
let db: PGlite;

const alerts = async () => (await db.query<{ message: string; type: string }>('select message, type from public.notifications order by message')).rows;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated;
    create table public.orders (id uuid primary key default gen_random_uuid(), store_id uuid, customer_name text, order_number text, client_ref text);
    create table public.notifications (id uuid primary key default gen_random_uuid(), store_id uuid, title text, message text, type text, is_read boolean);
  `);
  await db.exec(readSource('supabase/migrations/20261211160000_new_order_alert.sql'));
});
afterAll(async () => { await db.close(); });

describe('the new-order alert', () => {
  it('rings the shop when a customer orders online', async () => {
    await db.exec(`insert into public.orders (store_id, customer_name, order_number) values ('${SHOP}', 'Ada', 'ORD-7')`);
    expect(await alerts()).toEqual([{ message: 'Ada placed order #ORD-7.', type: 'new_order' }]);
  });

  it('stays quiet for an order the shop entered itself', async () => {
    await db.exec(`insert into public.orders (store_id, customer_name, order_number, client_ref) values ('${SHOP}', 'Bayo', 'W-1', 'ref-1')`);
    expect(await alerts()).toHaveLength(1);
  });

  it('still reads well with no name', async () => {
    await db.exec(`insert into public.orders (store_id, customer_name, order_number) values ('${SHOP}', '  ', 'ORD-8')`);
    expect((await alerts()).map(a => a.message)).toContain('A customer placed order #ORD-8.');
  });
});
