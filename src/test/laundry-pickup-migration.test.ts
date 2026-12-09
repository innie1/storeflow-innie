// @vitest-environment node
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import { readSource } from './helpers/source';

it('keeps both worker visits, rejects excess quantities, and makes lost-response retries safe', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create table stores (id uuid primary key, access_code text, business_type text, subscription_status text);
      create table staff_devices (id uuid primary key, last_seen_at timestamptz);
      create table orders (id uuid primary key, store_id uuid, client_ref text, business_type text, order_kind text,
        workflow_stage text, status text, service_metadata jsonb, updated_at timestamptz);
      create table order_items (order_id uuid, item_name text, quantity numeric, metadata jsonb);
      create table laundry_order_items (order_id uuid, workflow_stage text, updated_at timestamptz);
      insert into stores values ('00000000-0000-0000-0000-000000000001','SHOP1','laundry','active'),
        ('00000000-0000-0000-0000-000000000002','SHOP2','laundry','active');
      insert into orders values ('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000001',
        'bundle','laundry','service','ready','Ready','{"packing":{"quantity":1}}',now());
      insert into order_items (order_id, item_name, quantity, metadata)
        select id, 'Shirts', 2, '{}'::jsonb from orders union all select id, 'Duvet', 1, '{}'::jsonb from orders
        union all select id, 'Fee', 1, '{"charge_line":true}'::jsonb from orders;
      create function staff_session_check(token text, device text, out o_store stores, out o_worker jsonb, out o_device_id uuid, out o_error text)
      language sql as $$ select s, '{"name":"Test worker","role":"attendant"}'::jsonb, null::uuid,
        case when token = 'pass' and device = 'phone' then null else 'expired' end
        from public.stores s where access_code = 'SHOP1' $$;
      create function staff_works_laundry(worker jsonb) returns boolean language sql as $$ select worker->>'role' = 'attendant' $$;
    `);
    await db.exec(readSource('supabase/migrations/20261013084158_laundry_stage_who.sql'));
    await db.exec(readSource('supabase/migrations/20261209203149_laundry_partial_pickup.sql'));
    const send = async (id: string, lines: object[], code: string | null, token: string | null = null) =>
      (await db.query<{ result: unknown }>('select public.sync_laundry_pickup($1, $2::jsonb, $3, $4, $5) as result', [
        'bundle', JSON.stringify({ id, lines, at: '2026-01-01T00:00:00Z' }), code, token, 'phone',
      ])).rows[0].result;
    const shirt = { garment: 'Shirts', quantity: 1 };
    const duvet = { garment: 'Duvet', quantity: 1 };
    await db.exec('set role anon');
    await expect(send('first', [shirt], 'SHOP2')).rejects.toThrow('Laundry record not found');
    expect(await send('first', [shirt], null, 'expired')).toEqual({ ok: false, error: 'expired' });
    expect(await send('first', [shirt], null, 'pass')).toMatchObject({ workflow_stage: 'ready', pickups: [{ by: 'Test worker', lines: [shirt] }] });
    await expect(send('excess', [{ ...shirt, quantity: 2 }], null, 'pass')).rejects.toThrow('already recorded');
    await expect(send('fee', [{ garment: 'Fee', quantity: 1 }], 'SHOP1')).rejects.toThrow('already recorded');
    expect(await send('second', [shirt, duvet], 'SHOP1')).toMatchObject({ workflow_stage: 'collected', pickups: [{ id: 'first' }, { id: 'second' }] });
    expect(await send('first', [shirt], null, 'pass')).toMatchObject({ workflow_stage: 'collected', pickups: [{ id: 'first' }, { id: 'second' }] });
    await db.exec('reset role');
    expect((await db.query('select service_metadata from orders')).rows[0]).toMatchObject({ service_metadata: { packing: { quantity: 1 } } });
  } finally {
    await db.close();
  }
}, 20000);
