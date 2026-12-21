-- A worker can undo a payment they took, and the owner sees every undo.
--
-- A worker tapped Transfer when the customer paid cash, and nothing could
-- put it right: Undo was the owner's phone only, because the worker's phone
-- had already sent the payment and the cloud had booked it. Now the phone
-- sends the undo too, and the cloud takes the payment back the same way the
-- owner's phone does (reverseLaundryPayment in src/lib/laundry-money.ts):
-- the sale goes, the money goes back onto what the customer owes, and the
-- bundle keeps the undone payment, crossed out in Sales History, with who
-- undid it, when, why and how it was paid.
--
-- Prices, discounts and who may take money are unchanged.

-- Every undo, kept for the owner. Never deleted by the app.
create table if not exists public.staff_payment_undos (
  store_id uuid not null references public.stores(id) on delete cascade,
  undo_key text not null,
  payment_id text not null,
  order_id uuid,
  client_ref text,
  kind text,
  amount numeric not null,
  method text,
  paid_at timestamptz,
  taken_by text,
  undone_at timestamptz not null default now(),
  undone_by_id text,
  undone_by text,
  undone_by_role text,
  reason text not null,
  primary key (store_id, undo_key)
);
create index if not exists staff_payment_undos_payment_idx on public.staff_payment_undos (store_id, payment_id);
alter table public.staff_payment_undos enable row level security;
revoke all on table public.staff_payment_undos from anon, authenticated;

-- The owner's phone's reverseLaundryPayment, on the cloud's copy of the shop.
create or replace function public.unbook_laundry_payment(p_data jsonb, p_ref text, p_at timestamptz, p_amount numeric, p_undo jsonb)
returns jsonb
language plpgsql
immutable
set search_path to ''
as $function$
declare
  data jsonb := case when jsonb_typeof(p_data) = 'object' then p_data else '{}'::jsonb end;
  owed_id text := 'laundry-' || coalesce(p_ref, '');
  sales jsonb := case when jsonb_typeof(data->'sales') = 'array' then data->'sales' else '[]'::jsonb end;
  owed jsonb := case when jsonb_typeof(data->'pendingPayments') = 'array' then data->'pendingPayments' else '[]'::jsonb end;
  entry jsonb; sale jsonb; ev jsonb; ev_pos bigint; events jsonb; undone jsonb;
  applied numeric; left_over numeric; paid numeric; total numeric; balance numeric; how text;
begin
  select e into entry from jsonb_array_elements(owed) e where e->>'id' = owed_id limit 1;
  if entry is null or entry->>'status' = 'written_off' or coalesce(p_amount, 0) <= 0 then return data; end if;

  select e into sale from jsonb_array_elements(sales) e
    where e->>'pendingPaymentId' = owed_id and public.try_timestamptz(e->>'date') = p_at limit 1;
  select e, o into ev, ev_pos from jsonb_array_elements(case when jsonb_typeof(entry->'events') = 'array' then entry->'events' else '[]'::jsonb end) with ordinality t(e, o)
    where public.try_timestamptz(e->>'date') = p_at and coalesce((e->>'amount')::numeric, 0) > 0 order by o limit 1;
  if sale is null and ev is null then return data; end if;

  applied := round(least(p_amount, coalesce((sale->>'total')::numeric, (ev->>'amount')::numeric, p_amount)), 2);
  if applied <= 0 then return data; end if;

  -- The sale goes; if only part of it is undone, the rest stays.
  if sale is not null then
    left_over := round((sale->>'total')::numeric - applied, 2);
    how := sale->>'paymentMethod';
    select coalesce(jsonb_agg(x order by o), '[]'::jsonb) into sales from (
      select case when e->>'id' = sale->>'id' then
               case when left_over > 0 then e || jsonb_build_object('total', trim_scale(left_over), 'unitPrice', trim_scale(left_over), 'profit', trim_scale(left_over))
                      || case when e ? 'paymentAllocation' then jsonb_build_object('paymentAllocation',
                           case when how = 'cash' then jsonb_build_object('cash', trim_scale(left_over), 'bank', 0) else jsonb_build_object('cash', 0, 'bank', trim_scale(left_over)) end) else '{}'::jsonb end
               end
             else e end x, o
      from jsonb_array_elements(sales) with ordinality t(e, o)) s where x is not null;
  end if;

  select coalesce(jsonb_agg(x order by o), '[]'::jsonb) into events from (
    select case when o = ev_pos then
             case when round((e->>'amount')::numeric - applied, 2) > 0 then e || jsonb_build_object('amount', trim_scale(round((e->>'amount')::numeric - applied, 2))) end
           else e end x, o
    from jsonb_array_elements(case when jsonb_typeof(entry->'events') = 'array' then entry->'events' else '[]'::jsonb end) with ordinality t(e, o)) s
    where x is not null;

  total := round(coalesce((entry->>'total')::numeric, 0), 2);
  paid := greatest(0, round(coalesce((entry->>'paid')::numeric, 0) - applied, 2));
  balance := greatest(0, total - paid);
  undone := jsonb_strip_nulls(jsonb_build_object(
      'saleId', sale->>'id', 'productName', sale->>'productName',
      'date', coalesce(ev->>'date', sale->>'date'), 'amount', trim_scale(applied),
      'method', coalesce(sale->>'paymentMethod', ev->>'method'),
      'takenBy', coalesce(ev->>'takenBy', sale->>'recordedByName')))
    || coalesce(p_undo, '{}'::jsonb);
  entry := entry || jsonb_build_object(
    'paid', trim_scale(paid), 'balance', trim_scale(balance),
    'status', case when balance <= 0 then 'paid' else 'pending' end,
    'events', events,
    'undonePayments', case when jsonb_typeof(entry->'undonePayments') = 'array' then entry->'undonePayments' else '[]'::jsonb end || jsonb_build_array(undone));

  select coalesce(jsonb_agg(case when e->>'id' = owed_id then entry else e end order by o), '[]'::jsonb) into owed
    from jsonb_array_elements(owed) with ordinality t(e, o);
  return data || jsonb_build_object('sales', sales, 'pendingPayments', owed);
end;
$function$;

create or replace function public.try_timestamptz(p text)
returns timestamptz
language plpgsql
stable
set search_path to ''
as $function$
begin
  return p::timestamptz;
exception when others then
  return null;
end;
$function$;

-- The worker's phone: take back payments this worker took that the cloud holds.
create or replace function public.staff_undo_payments(p_token text, p_device_key text, p_undos jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v record;
  v_now timestamptz := now();
  item jsonb;
  v_key text; v_id text; v_amount numeric; v_reason text; v_left numeric;
  v_pay public.staff_laundry_payments;
  got jsonb := '[]'::jsonb;
begin
  select * into v from public.staff_session_check(p_token, p_device_key);
  if v.o_error is not null then return jsonb_build_object('ok', false, 'error', v.o_error); end if;
  if not public.staff_works_laundry(v.o_worker) then return jsonb_build_object('ok', false, 'error', 'not_allowed'); end if;

  for item in select e from jsonb_array_elements(case when jsonb_typeof(p_undos) = 'array' then p_undos else '[]'::jsonb end) e limit 50 loop
    v_key := item->>'key';
    v_id := item->>'id';
    continue when v_key is null or v_key !~ '^[A-Za-z0-9_.:@+-]{1,160}$' or v_id is null;
    begin
      v_amount := round((item->>'amount')::numeric, 2);
    exception when others then continue;
    end;
    v_reason := case when item->>'reason' in ('Wrong cash/transfer', 'Typed twice', 'Wrong amount', 'Wrong customer', 'Gave money back', 'Other')
                     then item->>'reason' else 'Other' end;
    -- Sent before: answered, not undone twice.
    if exists (select 1 from public.staff_payment_undos u where u.store_id = (v.o_store).id and u.undo_key = v_key) then
      got := got || to_jsonb(v_key); continue;
    end if;
    -- Only this worker's own payment, and never more than it was.
    select * into v_pay from public.staff_laundry_payments p
      where p.store_id = (v.o_store).id and p.id = v_id and p.staff_id = v.o_worker->>'id'
      for update;
    if v_pay.id is null or v_amount is null or v_amount <= 0 or v_amount > v_pay.amount then
      got := got || to_jsonb(v_key); continue;
    end if;

    insert into public.staff_payment_undos (store_id, undo_key, payment_id, order_id, client_ref, kind, amount, method, paid_at, taken_by,
                                            undone_at, undone_by_id, undone_by, undone_by_role, reason)
    values ((v.o_store).id, v_key, v_pay.id, v_pay.order_id, v_pay.client_ref, v_pay.kind, v_amount, v_pay.method, v_pay.paid_at, v_pay.staff_name,
            v_now, v.o_worker->>'id', v.o_worker->>'name', v.o_worker->>'role', v_reason);

    -- The bundle's taking-in stays, at what is left; a later payment goes.
    v_left := round(v_pay.amount - v_amount, 2);
    if v_pay.kind = 'intake' or v_left > 0 then
      update public.staff_laundry_payments set amount = v_left where store_id = v_pay.store_id and id = v_pay.id;
    else
      delete from public.staff_laundry_payments where store_id = v_pay.store_id and id = v_pay.id;
    end if;

    if v_pay.booked_at is not null then
      update public.stores set data = public.unbook_laundry_payment(coalesce(data, '{}'::jsonb), v_pay.client_ref, v_pay.paid_at, v_amount,
          jsonb_build_object('undoneAt', to_jsonb(v_now)#>>'{}', 'undoneBy', coalesce(v.o_worker->>'name', 'Staff'),
                             'undoneByRole', coalesce(v.o_worker->>'role', 'staff'), 'reason', v_reason)),
        updated_at = v_now
        where id = v_pay.store_id;
    end if;
    update public.orders set updated_at = v_now where id = v_pay.order_id;
    got := got || to_jsonb(v_key);
  end loop;

  update public.staff_devices set last_seen_at = v_now where id = v.o_device_id;
  return jsonb_build_object('ok', true, 'undone', got);
end;
$function$;

-- A payment that was undone is not taken again if an old copy sends it.
create or replace function public.staff_send_payments(p_token text, p_device_key text, p_payments jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v record;
  v_now timestamptz := now();
  item jsonb;
  v_id text;
  v_store_as text;
  v_kind text;
  v_amount numeric;
  v_at timestamptz;
  v_method text;
  v_order public.orders;
  v_taken numeric;
  v_prev public.staff_laundry_payments;
  got jsonb := '[]'::jsonb;
begin
  select * into v from public.staff_session_check(p_token, p_device_key);
  if v.o_error is not null then return jsonb_build_object('ok', false, 'error', v.o_error); end if;
  if not public.staff_works_laundry(v.o_worker) then return jsonb_build_object('ok', false, 'error', 'not_allowed'); end if;

  for item in select e from jsonb_array_elements(case when jsonb_typeof(p_payments) = 'array' then p_payments else '[]'::jsonb end) e limit 50 loop
    v_id := item->>'id';
    v_kind := item->>'kind';
    continue when v_id is null or v_id !~ '^[A-Za-z0-9_.:+-]{1,96}$' or v_kind not in ('intake', 'payment');
    begin
      v_amount := round(coalesce((item->>'amount')::numeric, 0), 2);
      v_at := (item->>'at')::timestamptz;
    exception when others then continue;
    end;
    continue when v_amount is null or v_amount < 0 or v_at is null or v_at > v_now + interval '1 day';
    continue when v_kind = 'payment' and v_amount <= 0;
    -- Only the three the app offers; anything else is left unsaid, not refused.
    v_method := case when item->>'method' in ('cash', 'transfer', 'pos') then item->>'method' end;

    select * into v_order from public.orders o
      where o.store_id = (v.o_store).id and o.client_ref = item->>'clientRef'
        and o.business_type = 'laundry' and o.order_kind = 'service'
      limit 1;
    -- Not in the cloud yet: the phone sends it again once the bundle is.
    continue when v_order.id is null;

    v_store_as := v_id;
    select * into v_prev from public.staff_laundry_payments p where p.store_id = (v.o_store).id and p.id = v_id;
    -- Undone already: answered, not taken again.
    if v_prev.id is null and exists (select 1 from public.staff_payment_undos u where u.store_id = (v.o_store).id and u.payment_id = v_id) then
      got := got || to_jsonb(v_id);
      continue;
    end if;
    if v_prev.id is not null then
      -- The same payment again, or nothing in it to lose: answered, not counted.
      if v_amount <= 0 or (v_prev.amount = v_amount and v_prev.staff_id = v.o_worker->>'id'
                           and (v_prev.paid_at = v_at or v_at > v_now)) then
        -- Kept before the method was sent: it can have it now.
        if v_prev.method is null and v_method is not null then
          update public.staff_laundry_payments set method = v_method
            where store_id = (v.o_store).id and id = v_id;
        end if;
        got := got || to_jsonb(v_id);
        continue;
      end if;
      -- Same id, different money: its own payment, under an id that does not change.
      v_store_as := v_id || '-' || (extract(epoch from v_at) * 1000)::bigint::text;
      v_kind := 'payment';
      if exists (select 1 from public.staff_laundry_payments p where p.store_id = (v.o_store).id and p.id = v_store_as) then
        got := got || to_jsonb(v_id);
        continue;
      end if;
    end if;

    select coalesce(sum(p.amount), 0) into v_taken from public.staff_laundry_payments p where p.order_id = v_order.id;
    continue when v_taken + v_amount > coalesce(v_order.total, 0) + 0.01;

    insert into public.staff_laundry_payments (store_id, id, order_id, client_ref, kind, amount, paid_at, staff_id, staff_name, staff_role, method)
    values ((v.o_store).id, v_store_as, v_order.id, v_order.client_ref, v_kind, v_amount, least(v_at, v_now),
            v.o_worker->>'id', v.o_worker->>'name', v.o_worker->>'role', v_method)
    on conflict do nothing;
    update public.orders set updated_at = v_now where id = v_order.id;
    got := got || to_jsonb(v_id);
  end loop;

  update public.staff_devices set last_seen_at = v_now where id = v.o_device_id;
  return jsonb_build_object('ok', true, 'payments', got);
end;
$function$;

revoke all on function public.unbook_laundry_payment(jsonb, text, timestamptz, numeric, jsonb) from public, anon, authenticated;
revoke all on function public.try_timestamptz(text) from public, anon, authenticated;
revoke all on function public.staff_undo_payments(text, text, jsonb) from public;
grant execute on function public.staff_undo_payments(text, text, jsonb) to anon, authenticated;
