// @vitest-environment node
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readSource } from './helpers/source';
import { staffPinHash, staffPinMatches } from '@/lib/staff-pin';

const SHOP = '00000000-0000-0000-0000-000000000001';
let db: PGlite;

const staff = async () => (await db.query<{ s: Array<{ id: string; pin: string; pinHash?: string }> }>(`select data->'staffMembers' as s from public.stores where id = '${SHOP}'`)).rows[0].s;
const matches = async (pin: string) => (await db.query<{ staff_id: string }>(`select staff_id from public.staff_join_matches((select s from public.stores s where id = '${SHOP}'), $1)`, [pin])).rows.map(r => r.staff_id);
const fromIp = (ip: string) => db.exec(`select set_config('request.headers', '{"x-forwarded-for":"${ip}, 10.0.0.1"}', false)`);
const paused = async (device: string) => (await db.query<{ p: boolean }>(`select public.staff_join_paused('${SHOP}', '${device}') as p`)).rows[0].p;
const wrong = (n: number, device: string, store = SHOP) => db.exec(`insert into public.staff_join_attempts (store_id, device_key_hash, kind, ok) select '${store}', '${device}', 'pin', false from generate_series(1, ${n})`);

beforeAll(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`
    create role anon; create role authenticated;
    create schema extensions; create extension pgcrypto schema extensions;
    create schema storeflow_private;
    create table public.stores (id uuid primary key, access_code text, store_id text, data jsonb);
    create table public.staff_join_attempts (store_id uuid, device_key_hash text, kind text, ok boolean, at timestamptz default now());
    insert into public.stores values ('${SHOP}', 'SHOP42', 'SF-PUBLIC',
      '{"storeId":"SF-PUBLIC","staffMembers":[{"id":"w1","name":"Ada","role":"attendant","pin":"4321"},{"id":"w2","name":"Bayo","role":"attendant","pin":"1111"}]}');
  `);
  await db.exec(readSource('supabase/migrations/20261211140000_staff_pin_hash.sql'));
});
afterAll(async () => { await db.close(); });

describe('staff PINs in the cloud', () => {
  it('are turned into a hash, and the plain PIN is blanked', async () => {
    const [ada, bayo] = await staff();
    expect(ada.pin).toBe('');
    expect(bayo.pin).toBe('');
    expect(ada.pinHash).toMatch(/^v1\$[0-9a-f]{64}$/);
    expect(ada.pinHash).not.toBe(bayo.pinHash);
  });

  it('hash the same way the phone does, so either can check a PIN', async () => {
    const shop = { storeId: 'SF-PUBLIC', accessCode: 'SHOP42' };
    const [ada] = await staff();
    expect(ada.pinHash).toBe(await staffPinHash(shop, '4321'));
    expect(await staffPinMatches(shop, ada, '4321')).toBe(true);
    expect(await staffPinMatches(shop, ada, '1111')).toBe(false);
  });

  it('stay hashed when the owner saves a new plain one from an older app', async () => {
    await db.exec(`update public.stores set data = jsonb_set(data, '{staffMembers,0,pin}', '"9999"') where id = '${SHOP}'`);
    const [ada] = await staff();
    expect(ada.pin).toBe('');
    expect(await matches('9999')).toEqual(['w1']);
    expect(await matches('4321')).toEqual([]);
  });

  it('still let a worker sign in with the right PIN, and only that worker', async () => {
    expect(await matches('1111')).toEqual(['w2']);
    expect(await matches(' 1111 ')).toEqual(['w2']);
    expect(await matches('0000')).toEqual([]);
    expect(await matches('')).toEqual([]);
  });

  it('accept a plain PIN that has not been converted yet', async () => {
    await db.exec(`alter table public.stores disable trigger trg_hash_staff_pins;
      update public.stores set data = jsonb_set(data, '{staffMembers,1}', '{"id":"w2","name":"Bayo","role":"attendant","pin":"2222"}') where id = '${SHOP}';
      alter table public.stores enable trigger trg_hash_staff_pins;`);
    expect(await matches('2222')).toEqual(['w2']);
  });
});

describe('the pause after wrong PINs', () => {
  it('stops one network address after 8 wrong tries, whatever phone it uses', async () => {
    await fromIp('1.1.1.1');
    await wrong(7, 'phone-a');
    expect(await paused('phone-b')).toBe(false);
    await wrong(1, 'phone-c');
    expect(await paused('phone-b')).toBe(true);
  });

  it('does not stop a worker on another network', async () => {
    await fromIp('2.2.2.2');
    expect(await paused('worker-phone')).toBe(false);
  });

  it('still stops one phone after 5 wrong tries', async () => {
    await fromIp('3.3.3.3');
    await wrong(5, 'phone-d');
    await fromIp('4.4.4.4');
    expect(await paused('phone-d')).toBe(true);
  });

  it('only stops the whole shop after a great many wrong tries', async () => {
    await db.exec('delete from public.staff_join_attempts');
    for (let i = 0; i < 59; i++) { await fromIp(`9.9.9.${i}`); await wrong(1, `p${i}`); }
    await fromIp('5.5.5.5');
    expect(await paused('worker-phone')).toBe(false);
    await wrong(1, 'p59');
    await fromIp('6.6.6.6');
    expect(await paused('worker-phone')).toBe(true);
  });
});
