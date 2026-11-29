import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const db = new PGlite();
await db.exec(`create role anon; create role authenticated; create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
create function public.deduct_inventory_on_order_completion() returns trigger language plpgsql as $$ begin raise exception 'legacy deduction should not run'; end $$;
create table products(id uuid primary key,store_id uuid,quantity numeric,units_sold numeric,total_revenue numeric,total_profit numeric,updated_at timestamptz);
create table profiles(id uuid primary key, auth_user_id uuid);
create table stores(id uuid primary key, owner_id uuid references profiles, data jsonb, business_name text, business_type text, updated_at timestamptz default now());
create table orders(id uuid primary key, store_id uuid references stores, status text, notes text, service_metadata jsonb default '{}', updated_at timestamptz default now());
insert into profiles values('10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000002');
insert into stores(id,owner_id,data) values('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','{"products":[{"id":"p","quantity":1}],"sales":[],"cashBalance":0}');
insert into orders(id,store_id,status,notes,updated_at) values('30000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','Pending',null,'2026-09-19T00:00:00Z');
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000002',false);`);
await db.exec(readFileSync(new URL('../supabase/migrations/20260919212741_atomic_inventory_commits.sql', import.meta.url),'utf8'));
const id='20000000-0000-0000-0000-000000000001';
const base={products:[{id:'p',quantity:1}],sales:[],cashBalance:0};
const next={products:[{id:'p',quantity:0}],sales:[{id:'sale1',total:100}],cashBalance:100};
const commit=(a,b,o=null)=>db.query('select public.commit_store_snapshot($1,$2,$3,$4) as result',[id,a,b,o]);
await commit(base,next);
await commit(base,next); // Lost response: same sale is accepted, never duplicated.
await assert.rejects(commit(base,{...next,sales:[{id:'sale2',total:100}]}), /Another device/);
assert.equal((await db.query('select data from stores')).rows[0].data.sales.length,1);
// A changed stock dependency rejects a stale sale even if its stock result equals remote.
await db.query('update stores set data=$1',[base]);
await db.query('update stores set data=$1',[{...base,products:[{id:'p',quantity:0}]}]);
await assert.rejects(commit(base,next),/Another device/);
// Order and store roll back together when status validation fails.
await db.query('update stores set data=$1',[base]);
await assert.rejects(commit(base,next,{id:'30000000-0000-0000-0000-000000000001',status:'Completed',expected_updated_at:'2026-09-19T00:00:00Z',notes:'{}'}),/Invalid order/);
assert.deepEqual((await db.query('select data from stores')).rows[0].data,base);
const order={id:'30000000-0000-0000-0000-000000000001',status:'Accepted',expected_updated_at:'2026-09-19T00:00:00Z',notes:'{}'};
await commit(base,{...base,products:[{id:'p',quantity:0}]},order);
assert.equal((await db.query('select status from orders')).rows[0].status,'Accepted');
// An AFTER trigger failure must undo BOTH tables.
await db.exec(`create function reject_projection() returns trigger language plpgsql as $$ begin raise exception 'Projection failed'; end $$;
create trigger reject_projection after update on orders for each row execute function reject_projection();`);
const accepted=(await db.query('select data from stores')).rows[0].data;
const stamp=(await db.query('select updated_at::text as stamp from orders')).rows[0].stamp;
await assert.rejects(commit(accepted,{...accepted,storeName:'Changed'},{...order,status:'Preparing',expected_updated_at:stamp}),/Projection failed/);
assert.deepEqual((await db.query('select data from stores')).rows[0].data,accepted);
assert.equal((await db.query('select status from orders')).rows[0].status,'Accepted');
// Snapshot completion updates an existing product projection exactly once.
await db.exec('drop trigger reject_projection on orders');
const productId='40000000-0000-0000-0000-000000000001';
const projectionBase={products:[{id:productId,quantity:1}],sales:[],cashBalance:0};
await db.query('update stores set data=$1',[projectionBase]);
await db.query('insert into products(id,store_id,quantity) values($1,$2,1)',[productId,id]);
await db.exec("update orders set status='Ready'");
const readyStamp=(await db.query('select updated_at::text as stamp from orders')).rows[0].stamp;
await commit(projectionBase,{products:[{id:productId,quantity:0,units_sold:1}],sales:[{id:'final'}],cashBalance:100},{...order,status:'Completed',expected_updated_at:readyStamp,notes:JSON.stringify({inventoryItems:[]})});
assert.equal(Number((await db.query('select quantity from products')).rows[0].quantity),0);
assert.equal((await db.query('select status from orders')).rows[0].status,'Completed');
await db.exec("select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000099',false)");
await assert.rejects(commit(accepted,accepted), /owner account/);
await db.exec("select set_config('request.jwt.claim.sub','',false)");
await assert.rejects(commit(accepted,accepted), /Sign in/);
assert.equal((await db.query("select has_function_privilege('anon','public.commit_store_snapshot(uuid,jsonb,jsonb,jsonb)','execute') as allowed")).rows[0].allowed,false);
console.log('PASS: SQL migration, idempotent retry, competing sale rejection, stock dependency conflict, order transition rollback, trigger failure rollback, owner authorization, anonymous execute denied.');
// Replay the database fixes for the incident with the production version of the merge helpers.
const migration = name => readFileSync(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8');
const keepBoth = migration('20261125120000_keep_both_changes.sql');
for (const name of ['merge_record_fields', 'merge_records_by_id']) {
  const start = keepBoth.indexOf(`create or replace function public.${name}(`);
  assert.notEqual(start, -1);
  const end = keepBoth.indexOf('$function$;', start);
  assert.notEqual(end, -1);
  await db.exec(keepBoth.slice(start, end + '$function$;'.length));
}
await db.exec(migration('20261129065645_stop_retries_for_store_record_conflicts.sql'));
await db.exec(migration('20261129070319_merge_decisions_for_new_service_requests.sql'));
const mergeRequests = (device, cloud) => db.query(
  "select public.merge_records_by_id('[]', $1::jsonb, $2::jsonb, 'serviceChangeRequests') as records",
  [JSON.stringify(device), JSON.stringify(cloud)],
);
const pendingRequest = { id: 'test', status: 'pending', proposed: { price: 100 } };
const approvedRequest = { ...pendingRequest, status: 'approved', decidedAt: '2026-11-29T09:00:00Z' };
assert.deepEqual((await mergeRequests([approvedRequest], [pendingRequest])).rows[0].records, [approvedRequest]);
await assert.rejects(mergeRequests([approvedRequest], [{ ...pendingRequest, status: 'rejected' }]), { code: 'P0001' });
console.log('PASS: new service-request decisions merge safely and real conflicts return without a retryable error.');
// The real Flow migration is replayed against the isolated test database.
await db.exec(`
  create role service_role;
  create function public.is_store_member(shop uuid) returns boolean language sql as $$
    select exists (select 1 from public.stores s join public.profiles p on p.id=s.owner_id
                   where s.id=shop and p.auth_user_id=auth.uid());
  $$;
  create function public.normalize_business_type(input text) returns text language sql as $$ select input $$;
  alter table public.orders alter column id set default gen_random_uuid(),
    add column customer_name text, add column customer_phone text, add column order_number text,
    add column subtotal numeric, add column discount numeric, add column total numeric, add column business_type text,
    add column order_kind text, add column workflow_stage text;
  create table public.order_items(id uuid primary key default gen_random_uuid(), order_id uuid references public.orders(id),
    product_id text, quantity numeric, price numeric, subtotal numeric, offering_id text, item_kind text, item_name text,
    unit text, options jsonb, metadata jsonb);
  update public.stores set business_type='retail';
  select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000002',false);
`);
await db.exec(migration('20260828171000_upgrade_flow_message_order_details.sql'));
await db.exec(migration('20261129161953_atomic_flow_order_retries_and_reminder_receipts.sql'));
const createFlow = (request, items) => db.query(
  "select public.merchant_commit_flow_order($1,$2,'Test Customer','08012345678',$3,'','retail','product','{}') as item",
  [request, id, JSON.stringify(items)],
);
const requestId = '30000000-0000-0000-0000-000000000111';
const items = [{ item_name: 'Soap', quantity: 1, price: 100, item_kind: 'product' }];
const original = (await createFlow(requestId, items)).rows[0].item;
const repeated = (await createFlow(requestId, items)).rows[0].item;
assert.equal(original.id, repeated.id);
assert.equal(repeated.order_items.length, 1);
const failedId = '30000000-0000-0000-0000-000000000112';
await assert.rejects(createFlow(failedId, [...items, { ...items[0], item_kind: 'invalid' }]), /Invalid item kind/);
assert.equal(await db.query("select id from public.orders where service_metadata->>'flow_request_id'=$1", [failedId]).then(r => r.rows.length), 0);
assert.equal((await db.query("select has_function_privilege('anon','public.merchant_commit_flow_order(uuid,uuid,text,text,jsonb,text,text,text,jsonb)','execute') as allowed")).rows[0].allowed, false);
console.log('PASS: Test shop Flow order replay returns one order and failed item writes roll back the parent.');
await db.close();
