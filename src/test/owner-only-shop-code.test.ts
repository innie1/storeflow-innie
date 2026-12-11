// @vitest-environment node
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readSource } from './helpers/source';

const SHOP = '00000000-0000-0000-0000-000000000001';
const OWNER = '00000000-0000-0000-0000-0000000000a1';
const MEMBER = '00000000-0000-0000-0000-0000000000a2';
const STRANGER = '00000000-0000-0000-0000-0000000000a3';

let db: PGlite;

/** Calls as a phone would: the anon or authenticated role, with or without a sign-in. */
async function as<T>(who: { uid?: string; role?: string }, sql: string, params: unknown[] = []): Promise<T> {
  await db.exec(`reset role; select set_config('test.uid', '${who.uid || ''}', false), set_config('test.role', '${who.role || (who.uid ? 'authenticated' : 'anon')}', false);`);
  await db.exec(`set role ${who.uid ? 'authenticated' : 'anon'}`);
  try {
    return (await db.query<{ result: T }>(sql, params)).rows[0]?.result as T;
  } finally {
    await db.exec('reset role');
  }
}

const walkin = `select public.laundry_walkin_from_counter($1, 'ref-1', 'ABCDEF', 'Ada', null, 's1', 'Wash', 'fixed', 1, 2000, null, '[]'::jsonb) as result`;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create schema storeflow_private;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create function auth.role() returns text language sql stable as $$ select nullif(current_setting('test.role', true), '') $$;
    grant usage on schema auth to anon, authenticated;
    grant execute on all functions in schema auth to anon, authenticated;

    create table public.profiles (id uuid primary key, auth_user_id uuid);
    create table public.stores (
      id uuid primary key, owner_id uuid, access_code text, store_id text, business_type text, subscription_status text,
      business_name text, currency text, country text, state text, city text, address text, phone text, email text,
      logo text, qr_code text, data jsonb);
    create table public.store_members (id uuid primary key default gen_random_uuid(), store_id uuid, profile_id uuid, role text);
    insert into public.profiles values ('00000000-0000-0000-0000-0000000000b1', '${OWNER}'),
      ('00000000-0000-0000-0000-0000000000b2', '${MEMBER}'), ('00000000-0000-0000-0000-0000000000b3', '${STRANGER}');
    insert into public.stores values ('${SHOP}', '00000000-0000-0000-0000-0000000000b1', 'SHOP42', 'SF-PUBLIC',
      'laundry', 'active', 'Clean Shop', 'NGN', 'NG', 'Delta', 'Warri', 'Road 1', '0800', 'shop@example.com', null,
      'https://storeflow-customer.vercel.app/s/SF-PUBLIC',
      '{"storeName":"Clean Shop","storeId":"SF-PUBLIC","accessCode":"SHOP42","products":[],"profile":{}}');
    insert into public.store_members (store_id, profile_id, role) values ('${SHOP}', '00000000-0000-0000-0000-0000000000b2', 'owner');

    create function public.check_rate_limit(text, text, integer, integer) returns void language sql as $$ select $$;
    create function public.staff_session_check(token text, device text, out o_store public.stores, out o_worker jsonb, out o_device_id uuid, out o_error text)
      language sql as $$ select s, '{"id":"w1","name":"Worker","role":"attendant"}'::jsonb, null::uuid,
        case when token = 'pass' then null else 'expired' end from public.stores s limit 1 $$;
    create function public.staff_works_laundry(worker jsonb) returns boolean language sql as $$ select true $$;

    -- The old counter doors, as stand-ins: they answer with what they were given.
    create function public.create_laundry_walkin_v2(p_access_code text, p_client_ref text, p_tag_code text, p_customer_name text,
      p_customer_phone text, p_service_id text, p_service_name text, p_pricing text, p_billing_quantity numeric, p_total numeric,
      p_notes text, p_garments jsonb) returns jsonb language sql security definer as $$ select jsonb_build_object('created', p_client_ref) $$;
    create function public.update_laundry_walkin_stage(p_access_code text, p_client_ref text, p_stage text, p_by_name text default null, p_by_role text default null)
      returns jsonb language sql security definer as $$ select jsonb_build_object('stage', p_stage) $$;
    create function public.change_laundry_customer(p_access_code text, p_client_ref text, p_customer_name text, p_customer_phone text,
      p_customer_id text default null, p_by_name text default null, p_by_role text default null)
      returns jsonb language sql security definer as $$ select jsonb_build_object('customer', p_customer_name) $$;
    create function storeflow_private.sync_laundry_packing_stage(p_client_ref text, p_stage text, p_packing jsonb, p_access_code text,
      p_token text, p_device_key text, p_by_name text, p_by_role text) returns jsonb language sql as $$ select '{"ok":true}'::jsonb $$;
    create function storeflow_private.sync_laundry_pickup(p_client_ref text, p_pickup jsonb, p_access_code text, p_token text,
      p_device_key text, p_by_name text, p_by_role text) returns jsonb language sql as $$ select '{"ok":true}'::jsonb $$;
    create function storeflow_private.sync_laundry_run_details(p_client_ref text, p_run jsonb, p_access_code text, p_token text,
      p_device_key text) returns jsonb language sql as $$ select '{"ok":true}'::jsonb $$;
  `);
  await db.exec(readSource('supabase/migrations/20261211130000_owner_only_shop_code.sql'));
});

afterAll(async () => { await db?.close(); });

describe('the shop access code needs the owner', () => {
  it('turns away a caller who only has the code', async () => {
    await expect(as({}, walkin, ['SHOP42'])).rejects.toThrow('Owner sign-in required');
    await expect(as({ uid: STRANGER }, walkin, ['SHOP42'])).rejects.toThrow('Owner sign-in required');
  });

  it('lets the owner and a member the owner added through', async () => {
    expect(await as({ uid: OWNER }, walkin, ['shop42'])).toEqual({ created: 'ref-1' });
    expect(await as({ uid: MEMBER }, walkin, ['SHOP42'])).toEqual({ created: 'ref-1' });
  });

  it('still says when the code is wrong', async () => {
    await expect(as({ uid: OWNER }, walkin, ['NOPE00'])).rejects.toThrow('Store not found');
  });

  it('gates stage and customer changes the same way', async () => {
    const stage = `select public.laundry_stage_from_counter('SHOP42', 'ref-1', 'ready') as result`;
    const customer = `select public.laundry_customer_from_counter('SHOP42', 'ref-1', 'Bola', null) as result`;
    await expect(as({}, stage)).rejects.toThrow('Owner sign-in required');
    await expect(as({}, customer)).rejects.toThrow('Owner sign-in required');
    expect(await as({ uid: OWNER }, stage)).toEqual({ stage: 'ready' });
    expect(await as({ uid: OWNER }, customer)).toEqual({ customer: 'Bola' });
  });

  it('closes the old counter doors to phones', async () => {
    await expect(as({}, `select public.create_laundry_walkin_v2('SHOP42','r','ABCDEF','A',null,'s','W','fixed',1,1,null,'[]') as result`))
      .rejects.toThrow(/permission denied/);
    await expect(as({ uid: OWNER }, `select public.update_laundry_walkin_stage('SHOP42','r','ready') as result`))
      .rejects.toThrow(/permission denied/);
  });

  it('keeps the worker pass working on the shared doors, and gates the code on them', async () => {
    const pickupByPass = `select public.sync_laundry_pickup('ref-1', '{}'::jsonb, null, 'pass', 'phone') as result`;
    const pickupByCode = `select public.sync_laundry_pickup('ref-1', '{}'::jsonb, 'SHOP42') as result`;
    expect(await as({}, pickupByPass)).toEqual({ ok: true });
    await expect(as({}, pickupByCode)).rejects.toThrow('Owner sign-in required');
    expect(await as({ uid: OWNER }, pickupByCode)).toEqual({ ok: true });
    await expect(as({}, `select public.sync_laundry_run_details('ref-1', '{}'::jsonb, 'SHOP42') as result`)).rejects.toThrow('Owner sign-in required');
    await expect(as({}, `select public.sync_laundry_packing_stage('ref-1', 'ready', '{}'::jsonb, 'SHOP42') as result`)).rejects.toThrow('Owner sign-in required');
  });

  it('gives issues and photos the owner only with the sign-in', async () => {
    const ctx = `select count(*)::int as result from storeflow_private.laundry_evidence_context('SHOP42', null, null)`;
    expect(await as({}, ctx).catch(() => 0)).toBe(0);
    await db.exec(`select set_config('test.uid', '', false), set_config('test.role', '', false)`);
    expect((await db.query<{ n: number }>(`select count(*)::int as n from storeflow_private.laundry_evidence_context('SHOP42', null, null)`)).rows[0].n).toBe(0);
    await db.exec(`select set_config('test.uid', '${OWNER}', false)`);
    expect((await db.query<{ n: number }>(`select count(*)::int as n from storeflow_private.laundry_evidence_context('SHOP42', null, null)`)).rows[0].n).toBe(1);
    await db.exec(`select set_config('test.uid', '', false), set_config('test.role', 'service_role', false)`);
    expect((await db.query<{ n: number }>(`select count(*)::int as n from storeflow_private.laundry_evidence_context('SHOP42', null, null)`)).rows[0].n).toBe(1);
  });
});

describe('the public storefront', () => {
  it('opens by Store ID and by an old link that carries the code, and never sends the code back', async () => {
    for (const key of ['SF-PUBLIC', 'SHOP42', 'https://storeflow-customer.vercel.app/s/SHOP42']) {
      const store = await as<Record<string, any>>({}, 'select public.get_public_storefront($1) as result', [key]);
      expect(store.id).toBe(SHOP);
      expect(store.store_id).toBe('SF-PUBLIC');
      expect(JSON.stringify(store)).not.toContain('SHOP42');
    }
  });

  it('lists shops without the code and cannot be searched by it', async () => {
    const all = await as<any[]>({}, 'select public.list_public_storefronts(100, 0, null) as result');
    expect(all).toHaveLength(1);
    expect(JSON.stringify(all)).not.toContain('SHOP42');
    expect(await as<any[]>({}, `select public.list_public_storefronts(100, 0, 'HOP4') as result`)).toEqual([]);
    expect(await as<any[]>({}, `select public.list_public_storefronts(100, 0, 'Clean') as result`)).toHaveLength(1);
  });
});
