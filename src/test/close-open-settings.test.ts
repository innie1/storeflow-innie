// @vitest-environment node
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readSource } from './helpers/source';

const ME = '00000000-0000-0000-0000-0000000000a1';
const SOMEONE = '00000000-0000-0000-0000-0000000000a2';
const SHOP = '00000000-0000-0000-0000-000000000001';
let db: PGlite;

/** Runs as a phone would: signed in as `uid`, or a visitor with none. */
async function as(uid: string | null, sql: string) {
  await db.exec(`reset role; select set_config('test.uid', '${uid || ''}', false); set role ${uid ? 'authenticated' : 'anon'};`);
  try { return await db.query(sql); } finally { await db.exec('reset role'); }
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth; create schema storage;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated;
    create table public.profiles (id uuid primary key default gen_random_uuid(), auth_user_id uuid, email text, full_name text, role text);
    create table public.products (id uuid primary key default gen_random_uuid(), store_id uuid, name text, selling_price numeric, cost_price numeric, total_profit numeric);
    create table public.notifications (id uuid primary key default gen_random_uuid(), store_id uuid, title text, type text);
    create table storage.buckets (id text primary key, public boolean);
    alter table public.profiles enable row level security;
    alter table public.products enable row level security;
    alter table public.notifications enable row level security;
    grant all on public.profiles, public.products, public.notifications to anon, authenticated;
    revoke select on public.products from anon;
    grant select (id, store_id, name, selling_price) on public.products to anon;
    create policy "Allow public profile inserts on signup" on public.profiles for insert with check (true);
    create policy "Allow public SELECT on products" on public.products for select using (true);
    create policy "Allow scoped public INSERT on notifications" on public.notifications for insert with check (type = 'new_order');
    insert into public.products (store_id, name, selling_price, cost_price, total_profit) values ('${SHOP}', 'Soap', 500, 300, 2000);
    insert into storage.buckets values ('receipts', true), ('product-images', true);
  `);
  await db.exec(readSource('supabase/migrations/20261211150000_close_open_settings.sql'));
});
afterAll(async () => { await db.close(); });

describe('closing the open settings', () => {
  it('lets a new owner make only their own profile', async () => {
    await expect(as(ME, `insert into public.profiles (auth_user_id, email) values ('${ME}', 'me@example.com')`)).resolves.toBeTruthy();
    await expect(as(ME, `insert into public.profiles (auth_user_id, email) values ('${SOMEONE}', 'them@example.com')`)).rejects.toThrow(/row-level security/);
    await expect(as(null, `insert into public.profiles (auth_user_id, email) values ('${SOMEONE}', 'them@example.com')`)).rejects.toThrow(/row-level security|permission denied/);
  });

  it('hides what a product cost the shop from signed-in accounts, and still shows its price', async () => {
    await expect(as(ME, 'select cost_price from public.products')).rejects.toThrow(/permission denied/);
    // The owner's sale sync (commit_store_snapshot) runs as them and reads total_profit.
    await expect(as(ME, 'update public.products set total_profit = coalesce(null, total_profit)')).resolves.toBeTruthy();
    expect((await as(ME, 'select name, selling_price from public.products')).rows).toEqual([{ name: 'Soap', selling_price: '500' }]);
    expect((await as(null, 'select name, selling_price from public.products')).rows).toHaveLength(1);
  });

  it('lets nobody post a notification into a shop from outside', async () => {
    await expect(as(null, `insert into public.notifications (store_id, title, type) values ('${SHOP}', 'Pay here', 'new_order')`)).rejects.toThrow(/row-level security/);
  });

  it('makes only the receipts bucket private', async () => {
    expect((await db.query('select id, public from storage.buckets order by id')).rows).toEqual([
      { id: 'product-images', public: true }, { id: 'receipts', public: false },
    ]);
  });

  it('no longer prints the sign-up response, with its session, to the console', () => {
    expect(readSource('src/components/store-access/useStoreAccess.tsx')).not.toMatch(/console\.log\([^)]*signUp response/);
  });
});
