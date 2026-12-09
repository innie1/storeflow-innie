// @vitest-environment node
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import { readSource } from './helpers/source';

it('syncs run details for the correct shop and keeps a completed delivery on stale retries', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create table stores (id uuid primary key, access_code text, business_type text);
      create table orders (id uuid primary key, store_id uuid, client_ref text, business_type text, order_kind text, service_metadata jsonb, updated_at timestamptz);
      insert into stores values ('00000000-0000-0000-0000-000000000001','SHOP1','laundry'), ('00000000-0000-0000-0000-000000000002','SHOP2','laundry');
      insert into orders values ('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000001','bundle','laundry','service','{"unrelated":true}',now());
      create function staff_session_check(token text, device text, out o_store stores, out o_worker jsonb, out o_device_id uuid, out o_error text)
      language sql as $$ select s, '{"name":"Test worker","role":"attendant"}'::jsonb, null::uuid,
        case when token = 'pass' and device = 'phone' then null else 'expired' end
        from public.stores s where access_code = 'SHOP1' $$;
      create function staff_works_laundry(worker jsonb) returns boolean language sql as $$ select worker->>'role' = 'attendant' $$;
    `);
    await db.exec(readSource('supabase/migrations/20261209141538_sync_laundry_run_details.sql'));
    const submit = async (run: object, code: string | null, token: string | null = null, device: string | null = null) =>
      (await db.query<{ result: { ok: boolean; error?: string } }>(
        'select public.sync_laundry_run_details($1, $2::jsonb, $3, $4, $5) as result',
        ['bundle', JSON.stringify({ fulfillment: 'delivery', ...run }), code, token, device],
      )).rows[0].result;
    await db.exec('set role anon');
    expect(await submit({}, 'SHOP2')).toEqual({ ok: false, error: 'not_found' });
    expect(await submit({}, null, 'pass', 'wrong')).toEqual({ ok: false, error: 'expired' });
    expect(await submit({ run_address: 'Sample address', run_status: 'out_for_delivery' }, null, 'pass', 'phone')).toMatchObject({ ok: true });
    expect(await submit({ run_status: 'delivered' }, 'SHOP1')).toMatchObject({ ok: true });
    expect(await submit({ run_status: 'out_for_delivery' }, 'SHOP1')).toMatchObject({ ok: true });
    await db.exec('reset role');
    const data = (await db.query('select service_metadata from orders')).rows[0];
    expect(data).toMatchObject({ service_metadata: {
      unrelated: true, fulfillment: 'delivery', run_address: 'Sample address', run_status: 'delivered',
      run_events: [{ status: 'out_for_delivery', by: 'Test worker' }, { status: 'delivered' }],
    } });
  } finally {
    await db.close();
  }
}, 15000);

