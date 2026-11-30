import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
try {
  await db.exec(`
    create role anon; create role authenticated;
    create table public.stores (id uuid primary key, data jsonb, updated_at timestamptz);
    create table public.orders (id uuid primary key default gen_random_uuid(), store_id uuid, client_ref text, business_type text, status text, service_metadata jsonb);
    create table public.order_items (order_id uuid, item_name text, quantity int, metadata jsonb);
    create table public.staff_devices (id uuid primary key, last_seen_at timestamptz);
    create function public.staff_works_laundry(jsonb) returns boolean language sql as $$ select true $$;
    create function public.staff_session_check(p_token text, p_device_key text)
    returns table(o_error text, o_store public.stores, o_worker jsonb, o_device_id uuid)
    language sql as $$
      select null::text, s, m, null::uuid
      from public.stores s, jsonb_array_elements(s.data->'staffMembers') m
      where m->>'id' = p_token
    $$;
  `);
  await db.exec(readFileSync(new URL('../supabase/migrations/20261130171339_worker_ironing_availability.sql', import.meta.url), 'utf8'));
  const shop = '20000000-0000-0000-0000-000000000001';
  const staff = [
    { id: 'destiny', name: 'Destiny', payType: 'salary_piece', pieceRates: [{ task: 'ironing', garmentType: '*', rate: 100 }] },
    { id: 'alex', name: 'Alex', payType: 'per_piece', pieceRates: [{ task: 'ironing', garmentType: '*', rate: 80 }] },
  ];
  const payments = [{ id: 'pay1', workerId: 'alex', amount: 80, pieceWorkIds: ['previous-shift'] }];
  await db.query('insert into public.stores values ($1, $2, now())', [shop, { staffMembers: staff, workerPayments: payments }]);

  const sendClaim = async (worker, id, clientRef, quantity) => (await db.query(
    "select public.staff_send_records($1,'device','[]','[]',$2) as result",
    [worker, JSON.stringify([{ id, clientRef, task: 'ironing', garmentType: 'Shirt', quantity }])],
  )).rows[0].result.pieceWork;
  const insertOrder = async (clientRef, serviceId, serviceName, quantity) => {
    const row = await db.query(
      "insert into orders(store_id, client_ref, business_type, status, service_metadata) values($1,$2,'laundry','Ready',$3) returning id",
      [shop, clientRef, { service_id: serviceId, service_name: serviceName }],
    );
    await db.query("insert into order_items values ($1,'Shirt',$2,'{}'), ($1,'Shirt',99,'{\"charge_line\":true}')", [row.rows[0].id, quantity]);
  };
  const workerCopy = async worker => (await db.query('select public.staff_shop_view(s,$1) as view from public.stores s where id=$2', [worker, shop])).rows[0].view;

  assert.deepEqual(await sendClaim('destiny', 'a', 'full', 6), []);
  await insertOrder('full', 'wash-iron', 'Full Service', 10);
  assert.deepEqual(await sendClaim('destiny', 'a', 'full', 6), ['a']);
  assert.deepEqual(await sendClaim('destiny', 'a', 'full', 6), ['a']);

  const beforeAlex = await workerCopy('alex');
  assert.deepEqual(beforeAlex.ironingClaims, [{ clientRef: 'full', garmentType: 'shirt', quantity: 6 }]);
  assert.deepEqual(beforeAlex.pieceWork, []);
  assert.deepEqual(beforeAlex.workerPayments, payments);

  assert.deepEqual(await sendClaim('alex', 'b', 'full', 8), ['b']);
  assert.deepEqual(await sendClaim('alex', 'c', 'full', 1), ['c']);
  const alex = await workerCopy('alex');
  assert.equal(alex.pieceWork.length, 1);
  assert.equal(alex.pieceWork[0].quantity, 4);
  assert.equal(alex.pieceWork[0].amount, 320);

  await insertOrder('wash', 'wash-only', 'Wash Only', 8);
  assert.deepEqual(await sendClaim('destiny', 'd', 'wash', 8), ['d']);
  const destiny = await workerCopy('destiny');
  assert.equal(destiny.pieceWork.length, 1);
  assert.deepEqual(destiny.workerPayments, []);
  assert.deepEqual(destiny.ironingClaims, [{ clientRef: 'full', garmentType: 'shirt', quantity: 4 }]);
  const acl = await db.query("select has_function_privilege('anon', 'public.staff_shop_view(public.stores,text)', 'execute') as allowed");
  assert.equal(acl.rows[0].allowed, false);
  // Exercise the same snapshot merge function used to confirm owner payments.
  const loadFunction = async (migration, name, delimiter) => {
    const sql = readFileSync(new URL(`../supabase/migrations/${migration}`, import.meta.url), 'utf8');
    const start = sql.indexOf(`create or replace function public.${name}(`);
    assert.ok(start >= 0);
    const end = sql.indexOf(delimiter, start);
    assert.ok(end > start);
    await db.exec(sql.slice(start, end + delimiter.length));
  };
  await loadFunction('20261027160000_managers_save_services.sql', 'store_stock_items', '$$;');
  await loadFunction('20261125180000_cloud_books_worker_payments.sql', 'merge_inventory_snapshot', '$function$;');
  const merge = (base, next, remote) => db.query(
    'select public.merge_inventory_snapshot($1, $2, $3) as result',
    [base, next, remote],
  );
  const unpaid = { workerPayments: [] };
  const paid = { workerPayments: [{ id: 'payment-one', workerId: 'alex', amount: 320, pieceWorkIds: ['b'] }] };
  assert.deepEqual((await merge(unpaid, paid, unpaid)).rows[0].result, paid);
  assert.deepEqual((await merge(unpaid, paid, paid)).rows[0].result, paid);
  await assert.rejects(merge(unpaid, {
    workerPayments: [{ id: 'payment-raced', workerId: 'alex', amount: 320, pieceWorkIds: ['b'] }],
  }, paid), /Another device changed workerPayments/);

  console.log('PASS: cloud waits for offline orders, verifies service and garments, caps shared work, rejects competing payouts and limits worker visibility.');
} finally {
  await db.close();
}
