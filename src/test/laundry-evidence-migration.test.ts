// @vitest-environment node
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import { readSource } from './helpers/source';

it('checks shop access, keeps a private issue history, and prevents a deleted photo from being restored by a retry', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema storage;
      create table storage.buckets (id text primary key, name text, public boolean, file_size_limit int, allowed_mime_types text[]);
      create table stores (id uuid primary key, access_code text, business_type text, subscription_status text, data jsonb);
      create table orders (id uuid primary key, store_id uuid, business_type text, order_kind text,
        client_ref text, order_number text, customer_name text);
      insert into stores values
        ('10000000-0000-0000-0000-000000000001','SHOP1','laundry','active','{"staffMembers":[{"id":"w1","name":"Destiny"}]}'),
        ('10000000-0000-0000-0000-000000000002','SHOP2','laundry','active','{}');
      insert into orders values ('10000000-0000-0000-0000-000000000003',
        '10000000-0000-0000-0000-000000000001','laundry','service','test-order','A7K52P','Ada');
      create function staff_session_check(token text, device text, out o_store stores, out o_worker jsonb, out o_error text)
      language sql as $$ select s, '{"id":"w1","name":"Destiny","role":"attendant"}'::jsonb,
        case when token = 'good-pass' and device = 'good-phone' then null else 'expired' end
        from public.stores s where access_code = 'SHOP1' $$;
      create function staff_works_laundry(worker jsonb) returns boolean language sql as $$ select worker->>'role' = 'attendant' $$;
    `);
    await db.exec(readSource('supabase/migrations/20261210172320_laundry_order_evidence.sql'));
    await db.exec(readSource('supabase/migrations/20261211180045_laundry_issue_repeat_work.sql'));
    const run = async (fn: 'laundry_issues_rpc' | 'laundry_photo_access', action: string, payload: object, code?: string, pass?: string, device = 'good-phone') =>
      (await db.query<{ result: object }>(
        'select public.' + fn + '($1,$2::jsonb,$3,$4,$5) as result', [action, JSON.stringify(payload), code || null, pass || null, device],
      )).rows[0].result;
    const issue = (action: string, payload: object, code?: string, pass?: string) => run('laundry_issues_rpc', action, payload, code, pass);
    const photo = (action: string, payload: object, code?: string, pass?: string, device?: string) => run('laundry_photo_access', action, payload, code, pass, device);
    const info = { id: 'test-issue', clientRef: 'test-order', type: 'Damage', garment: 'Blue shirt', noticedAt: 'Drop-off', note: 'Tear at cuff.', photoId: 'ph_proof' };
    const image = { id: 'ph_proof', clientRef: 'test-order', purpose: 'issue' };

    expect((await db.query("select public from storage.buckets where id='laundry-order-evidence'")).rows).toEqual([{ public: false }]);
    await db.exec('set role anon');
    await expect(photo('list', image, 'SHOP1')).rejects.toThrow('permission denied');
    expect(await issue('create', info, 'SHOP2')).toEqual({ ok: false, error: 'order_waiting' });
    expect(await issue('create', info, undefined, 'expired')).toEqual({ ok: false, error: 'not_allowed' });
    expect(await issue('create', info, undefined, 'good-pass')).toMatchObject({ ok: true, issue: { photoId: 'ph_proof', by: 'Destiny', orderCode: 'A7K52P' } });
    expect(await issue('create', { ...info, note: 'Duplicate retry' }, undefined, 'good-pass')).toMatchObject({ issue: { note: 'Tear at cuff.' } });
    expect(await issue('list', {}, 'SHOP2')).toEqual({ ok: true, rows: [] });
    expect(await issue('assign', { id: info.id, assigneeId: 'w1', followUp: '2026-12-11' }, 'SHOP1')).toMatchObject({ issue: { assigneeName: 'Destiny', followUp: '2026-12-11' } });
    expect(await issue('resolve', { id: info.id, resolution: 'Repair arranged' }, undefined, 'good-pass')).toEqual({ ok: false, error: 'not_allowed' });
    for (const rewashed of [-1, 1.5, '2']) {
      expect(await issue('resolve', { id: info.id, resolution: 'Done', rewashed }, 'SHOP1'))
        .toEqual({ ok: false, error: 'invalid_issue' });
    }
    const resolution = { id: info.id, resolution: 'Repair arranged', rewashed: 2, reironed: 1 };
    expect(await issue('resolve', resolution, 'SHOP1')).toMatchObject({ issue: { rewashed: 2, reironed: 1, resolvedBy: 'Owner' } });
    expect(await issue('resolve', { ...resolution, rewashed: 9 }, 'SHOP1')).toMatchObject({ issue: { rewashed: 2 } });
    expect(await issue('list', {}, 'SHOP1')).toMatchObject({ rows: [{ id: 'test-issue', resolution: 'Repair arranged', rewashed: 2, reironed: 1 }] });

    await db.exec('set role service_role');
    expect(await photo('reserve', image, 'SHOP2')).toEqual({ ok: false, error: 'order_waiting' });
    expect(await photo('reserve', image, undefined, 'good-pass', 'other-phone')).toEqual({ ok: false, error: 'not_allowed' });
    expect(await photo('reserve', image, undefined, 'good-pass')).toMatchObject({ ok: true, ready: false });
    expect(await photo('list', image, 'SHOP1')).toEqual({ ok: true, photos: [] });
    expect(await photo('complete', image, undefined, 'good-pass')).toMatchObject({ ok: true });
    expect(await photo('reserve', image, undefined, 'good-pass')).toMatchObject({ ok: true, ready: true });
    expect(await photo('list', image, 'SHOP1')).toMatchObject({ photos: [{ id: 'ph_proof', purpose: 'issue', canDelete: true }] });
    expect(await photo('delete', image, 'SHOP1')).toMatchObject({ ok: true });
    expect(await photo('list', image, 'SHOP1')).toMatchObject({
      ok: true, photos: [{ id: 'ph_proof', deleted: true, path: null }],
    });
    expect(await photo('reserve', image, undefined, 'good-pass')).toEqual({ ok: false, error: 'deleted' });
  } finally { await db.close(); }
}, 20000);
