// @vitest-environment node
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import { readSource } from './helpers/source';

it('stores one packing decision through the existing order stage for the worker and owner', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create table stores (id uuid primary key, access_code text, business_type text, subscription_status text, data jsonb);
      create table staff_devices (id uuid primary key, last_seen_at timestamptz);
      create table orders (id uuid primary key, store_id uuid, client_ref text, business_type text, order_kind text,
        workflow_stage text, status text, service_metadata jsonb, updated_at timestamptz);
      create table laundry_order_items (order_id uuid, workflow_stage text, updated_at timestamptz);
      insert into stores values ('00000000-0000-0000-0000-000000000001','SHOP1','laundry','active','{"supplies":[{"id":"bag","stockCount":{}}]}'),
        ('00000000-0000-0000-0000-000000000002','SHOP2','laundry','active','{}');
      insert into orders values ('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000001',
        'bundle','laundry','service','received','Accepted','{"unrelated":true}',now());
      insert into laundry_order_items (order_id, workflow_stage) select id, workflow_stage from orders;
      create function staff_session_check(token text, device text, out o_store stores, out o_worker jsonb, out o_device_id uuid, out o_error text)
      language sql as $$ select s, '{"name":"Test worker","role":"attendant"}'::jsonb, null::uuid,
        case when token = 'pass' and device = 'phone' then null else 'expired' end
        from public.stores s where access_code = 'SHOP1' $$;
      create function staff_works_laundry(worker jsonb) returns boolean language sql as $$ select worker->>'role' = 'attendant' $$;
    `);
    await db.exec(readSource('supabase/migrations/20261013084158_laundry_stage_who.sql'));
    await db.exec(readSource('supabase/migrations/20261209135152_laundry_packing_stock.sql'));
    const submit = async (quantity: number, code: string | null, token: string | null = null, device: string | null = null, stage = 'ready') =>
      (await db.query<{ result: unknown }>(
        'select public.sync_laundry_packing_stage($1, $2, $3::jsonb, $4, $5, $6) as result',
        ['bundle', stage, JSON.stringify({ supplyId: 'bag', quantity, at: '2026-01-01T00:00:00.000Z' }), code, token, device],
      )).rows[0].result;
    await db.exec('set role anon');
    await expect(submit(1, 'SHOP2')).rejects.toThrow('Laundry record not found');
    await expect(submit(1.5, 'SHOP1')).rejects.toThrow('Invalid packing quantity');
    expect(await submit(1, null, 'pass', 'wrong')).toEqual({ ok: false, error: 'expired' });
    expect(await submit(1, null, 'pass', 'phone')).toMatchObject({ workflow_stage: 'ready', packing: { supplyId: 'bag', quantity: 1 } });
    expect(await submit(2, 'SHOP1')).toMatchObject({ packing: { quantity: 1 } });
    expect(await submit(1, 'SHOP1', null, null, 'collected')).toMatchObject({ workflow_stage: 'collected' });
    expect(await submit(1, 'SHOP1')).toMatchObject({ workflow_stage: 'collected', packing: { quantity: 1 } });
    await db.exec('reset role');
    const [saved] = (await db.query('select service_metadata, workflow_stage from orders')).rows;
    expect(saved).toMatchObject({ workflow_stage: 'collected', service_metadata: {
      unrelated: true, packing: { quantity: 1 }, stage_history: [{ stage: 'ready', by: 'Test worker' }, { stage: 'collected' }],
    } });
    expect((await db.query('select workflow_stage from laundry_order_items')).rows).toEqual([{ workflow_stage: 'collected' }]);
  } finally {
    await db.close();
  }
}, 20000);
