-- Show a worker their own payments and only anonymous piece counts for other ironers.
create or replace function public.staff_shop_view(p_store public.stores, p_staff_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with d as (select coalesce(p_store.data, '{}'::jsonb) as data),
  arr as (
    select
      case when jsonb_typeof(d.data->'products') = 'array' then d.data->'products' else '[]'::jsonb end as products,
      case when jsonb_typeof(d.data->'supplies') = 'array' then d.data->'supplies' else '[]'::jsonb end as supplies,
      case when jsonb_typeof(d.data->'customers') = 'array' then d.data->'customers' else '[]'::jsonb end as customers,
      case when jsonb_typeof(d.data->'staffMembers') = 'array' then d.data->'staffMembers' else '[]'::jsonb end as staff,
      case when jsonb_typeof(d.data->'workerPayments') = 'array' then d.data->'workerPayments' else '[]'::jsonb end as worker_payments,
      case when jsonb_typeof(d.data->'pieceWork') = 'array' then d.data->'pieceWork' else '[]'::jsonb end as piece_work,
      case when jsonb_typeof(d.data->'staffExpenseRequests') = 'array' then d.data->'staffExpenseRequests' else '[]'::jsonb end as expense_requests
    from d
  )
  select jsonb_strip_nulls(jsonb_build_object(
    'storeName', d.data->'storeName', 'category', d.data->'category', 'retailType', d.data->'retailType',
    'businessType', d.data->'businessType', 'storeType', d.data->'storeType', 'uiMode', d.data->'uiMode',
    'simpleModeSettings', d.data->'simpleModeSettings', 'businessTemplate', d.data->'businessTemplate',
    'loyaltySettings', d.data->'loyaltySettings', 'laundryEquipment', d.data->'laundryEquipment', 'createdAt', d.data->'createdAt',
    -- What each item costs the customer, per service: selling prices, as on the customer page.
    'laundryPricing', case when jsonb_typeof(d.data->'laundryPricing') = 'object' then d.data->'laundryPricing' end,
    'profile', (
      select jsonb_object_agg(e.key, e.value) from jsonb_each(case when jsonb_typeof(d.data->'profile') = 'object' then d.data->'profile' else '{}'::jsonb end) e
      where e.key in ('storeType', 'location', 'phone', 'photo', 'logoStyle', 'website', 'openingTime', 'closingTime', 'openingDate')
    ),
    'products', (
      select coalesce(jsonb_agg(p - array['costPrice', 'priceHistory', 'total_revenue', 'total_profit', 'units_sold',
        'restock_count', 'initialQuantity', 'addedAt', 'first_sale_at', 'last_sold_at', 'source', 'needsStockSetup', 'image']), '[]'::jsonb)
      from jsonb_array_elements(arr.products) p
    ),
    'supplies', (select coalesce(jsonb_agg(s - array['lastPurchaseCost']), '[]'::jsonb) from jsonb_array_elements(arr.supplies) s),
    'customers', (
      select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'id', c->'id', 'name', c->'name', 'phone', c->'phone', 'address', c->'address',
        'loyaltyPoints', c->'loyaltyPoints', 'visitsCount', c->'visitsCount', 'lastPurchaseDate', c->'lastPurchaseDate'
      ))), '[]'::jsonb)
      from jsonb_array_elements(arr.customers) c
    ),
    'staffMembers', (select coalesce(jsonb_agg(m - array['pin', 'monthlySalary']), '[]'::jsonb) from jsonb_array_elements(arr.staff) m where m->>'id' = p_staff_id),
    'pieceWork', (select coalesce(jsonb_agg(w), '[]'::jsonb) from jsonb_array_elements(arr.piece_work) w where w->>'workerId' = p_staff_id),
    'workerPayments', (
      select coalesce(jsonb_agg(p), '[]'::jsonb) from jsonb_array_elements(arr.worker_payments) p
      where p->>'workerId' = p_staff_id
    ),
    'ironingClaims', (
      select coalesce(jsonb_agg(jsonb_build_object('clientRef', c.ref, 'garmentType', c.garment, 'quantity', c.quantity)), '[]'::jsonb)
      from (
        select w->>'clientRef' as ref, lower(btrim(w->>'garmentType')) as garment, sum((w->>'quantity')::numeric) as quantity
        from jsonb_array_elements(arr.piece_work) w
        where w->>'task' = 'ironing' and w->>'workerId' is distinct from p_staff_id
          and case when jsonb_typeof(w->'quantity') = 'number' then (w->>'quantity')::numeric > 0 else false end
          and exists (select 1 from jsonb_array_elements(arr.staff) m where m->>'id' = p_staff_id and m->>'payType' in ('per_piece', 'salary_piece'))
        group by w->>'clientRef', lower(btrim(w->>'garmentType'))
      ) c
    ),
    'staffExpenseRequests', (select coalesce(jsonb_agg(x), '[]'::jsonb) from jsonb_array_elements(arr.expense_requests) x where x->'recordedBy'->>'staffId' = p_staff_id),
    'managerSettings', jsonb_build_object(
      'staffExpenseApproval', d.data->'managerSettings'->'staffExpenseApproval',
      'staffExpenseFreeLimit', d.data->'managerSettings'->'staffExpenseFreeLimit',
      'workerLockTimer', case when d.data->'managerSettings'->>'workerLockTimer' in ('1h', '4h', '8h', '12h', 'never')
        then d.data->'managerSettings'->'workerLockTimer' end
    )
  ))
  from d, arr;
$$;

revoke all on function public.staff_shop_view(public.stores, text) from public, anon, authenticated;

-- Validate synced ironing against the shop's actual order and garment count.
create or replace function public.staff_send_records(
  p_token text, p_device_key text, p_customers jsonb, p_expense_requests jsonb, p_piece_work jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v record; v_data jsonb; v_now timestamptz := now(); v_staff jsonb; v_from jsonb; item jsonb;
  v_id text; v_name text; v_amount numeric; v_date timestamptz; v_qty int; v_rate numeric;
  v_total numeric; v_claimed numeric;
  v_order public.orders%rowtype; v_service_id text; v_service_name text;
  got_customers jsonb := '[]'::jsonb; got_expenses jsonb := '[]'::jsonb; got_piece jsonb := '[]'::jsonb;
begin
  select * into v from public.staff_session_check(p_token, p_device_key);
  if v.o_error is not null then return jsonb_build_object('ok', false, 'error', v.o_error); end if;
  select data into v_data from public.stores where id = (v.o_store).id for update;
  v_data := coalesce(v_data, '{}'::jsonb);
  select m into v_staff from jsonb_array_elements(case when jsonb_typeof(v_data->'staffMembers') = 'array' then v_data->'staffMembers' else '[]'::jsonb end) m
    where m->>'id' = v.o_worker->>'id' limit 1;
  v_from := jsonb_build_object('staffId', v.o_worker->>'id', 'name', v.o_worker->>'name', 'at', v_now);
  if public.staff_works_laundry(v.o_worker) then
    for item in select e from jsonb_array_elements(case when jsonb_typeof(p_customers) = 'array' then p_customers else '[]'::jsonb end) e limit 50 loop
      v_id := item->>'id';
      v_name := left(trim(coalesce(item->>'name', '')), 80);
      continue when v_id is null or v_id !~ '^[A-Za-z0-9_.:-]{1,64}$' or v_name = '';
      if not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(v_data->'customers') = 'array' then v_data->'customers' else '[]'::jsonb end) c where c->>'id' = v_id) then
        v_data := jsonb_set(v_data, '{customers}', jsonb_build_array(jsonb_build_object(
          'id', v_id, 'name', v_name,
          'phone', left(regexp_replace(coalesce(item->>'phone', ''), '[^0-9+]', '', 'g'), 20),
          'address', left(trim(coalesce(item->>'address', '')), 200),
          'totalPurchases', 0, 'outstandingDebt', 0, 'purchaseHistory', '[]'::jsonb, 'loyaltyPoints', 0, 'visitsCount', 0,
          '_fromStaff', v_from
        )) || case when jsonb_typeof(v_data->'customers') = 'array' then v_data->'customers' else '[]'::jsonb end, true);
      end if;
      got_customers := got_customers || to_jsonb(v_id);
    end loop;
  end if;
  for item in select e from jsonb_array_elements(case when jsonb_typeof(p_expense_requests) = 'array' then p_expense_requests else '[]'::jsonb end) e limit 50 loop
    v_id := item->>'id';
    continue when v_id is null or v_id !~ '^[A-Za-z0-9_.:-]{1,64}$';
    begin
      v_amount := round((item->>'amount')::numeric, 2);
      v_date := (item->>'date')::timestamptz;
    exception when others then continue;
    end;
    continue when v_amount is null or v_amount <= 0 or v_amount >= 100000000;
    continue when v_date is null or v_date > v_now + interval '1 day';
    continue when coalesce(item->>'category', '') not in ('Consumables', 'Transport', 'Utilities', 'Other');
    continue when coalesce(item->>'paidFrom', '') not in ('cash', 'bank', 'wallet');
    continue when trim(coalesce(item->>'note', '')) = '';
    if not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(v_data->'staffExpenseRequests') = 'array' then v_data->'staffExpenseRequests' else '[]'::jsonb end) x where x->>'id' = v_id) then
      v_data := jsonb_set(v_data, '{staffExpenseRequests}', jsonb_build_array(jsonb_build_object(
        'id', v_id, 'amount', v_amount, 'category', item->>'category', 'note', left(trim(item->>'note'), 200),
        'date', v_date, 'paidFrom', item->>'paidFrom',
        'recordedBy', jsonb_build_object('staffId', v.o_worker->>'id', 'name', v.o_worker->>'name', 'role', v.o_worker->>'role'),
        'recordedAt', v_now, 'status', 'pending', '_fromStaff', v_from
      )) || case when jsonb_typeof(v_data->'staffExpenseRequests') = 'array' then v_data->'staffExpenseRequests' else '[]'::jsonb end, true);
    end if;
    got_expenses := got_expenses || to_jsonb(v_id);
  end loop;
  -- Piece work: for a worker paid by the piece, on a wage or not, at the owner's rate.
  if coalesce(v_staff->>'payType', '') in ('per_piece', 'salary_piece') then
    for item in select e from jsonb_array_elements(case when jsonb_typeof(p_piece_work) = 'array' then p_piece_work else '[]'::jsonb end) e limit 50 loop
      v_id := item->>'id';
      continue when v_id is null or v_id !~ '^[A-Za-z0-9_.:-]{1,64}$';
      begin
        v_qty := (item->>'quantity')::int;
      exception when others then continue;
      end;
      continue when v_qty is null or v_qty < 1 or v_qty > 1000;
      continue when coalesce(item->>'task', '') = '' or coalesce(item->>'garmentType', '') = '';
      -- Already here (a resend): answered, never counted twice.
      if exists (select 1 from jsonb_array_elements(case when jsonb_typeof(v_data->'pieceWork') = 'array' then v_data->'pieceWork' else '[]'::jsonb end) w where w->>'id' = v_id) then
        got_piece := got_piece || to_jsonb(v_id);
        continue;
      end if;
      -- How many of this garment the bundle holds, by its own garment lines.
      select sum(greatest(0, coalesce((l->>'quantity')::numeric, 0))) into v_total
        from public.orders o,
             jsonb_array_elements(case when jsonb_typeof(o.service_metadata->'garment_lines') = 'array' then o.service_metadata->'garment_lines' else '[]'::jsonb end) l
        where o.store_id = (v.o_store).id and o.client_ref = item->>'clientRef'
          and lower(btrim(coalesce(l->>'garment_type', l->>'garmentType', ''))) = lower(btrim(item->>'garmentType'));
      if item->>'task' = 'ironing' then
        select * into v_order from public.orders o
          where o.store_id = (v.o_store).id and o.client_ref = item->>'clientRef' and o.business_type = 'laundry';
        -- An offline order may still be uploading. Leave its claim unacknowledged so it can retry.
        if not found then continue; end if;
        v_service_id := replace(lower(btrim(coalesce(v_order.service_metadata->>'service_id', ''))), '_', '-');
        v_service_name := regexp_replace(lower(btrim(coalesce(v_order.service_metadata->>'service_name', ''))), '[-_]', ' ', 'g');
        if lower(v_order.status) in ('cancelled', 'canceled', 'rejected') or v_service_id = 'wash-only'
          or v_service_name ~ '^(wash(ing)?[[:space:]]+only|only[[:space:]]+wash(ing)?|wash[[:space:]]+and[[:space:]]+fold)\y'
          or (v_service_id not in ('wash-iron', 'iron-only', 'full-service')
            and v_service_name !~ '\m(full[[:space:]]+service|iron(ing)?|press(ing)?)\M')
        then
          got_piece := got_piece || to_jsonb(v_id);
          continue;
        end if;
        if v_total is null then
          select sum(greatest(0, oi.quantity)) into v_total
            from public.order_items oi
            where oi.order_id = v_order.id and lower(btrim(oi.item_name)) = lower(btrim(item->>'garmentType'))
              and coalesce(oi.metadata->>'charge_line', 'false') <> 'true';
        end if;
        v_total := coalesce(v_total, 0);
      end if;
      if v_total is not null then
        -- Less every claim already on it, for this task, by anybody.
        select coalesce(sum((w->>'quantity')::numeric), 0) into v_claimed
          from jsonb_array_elements(case when jsonb_typeof(v_data->'pieceWork') = 'array' then v_data->'pieceWork' else '[]'::jsonb end) w
          where w->>'clientRef' = item->>'clientRef' and w->>'task' = item->>'task'
            and lower(btrim(w->>'garmentType')) = lower(btrim(item->>'garmentType'));
        v_qty := least(v_qty, greatest(0, floor(v_total - v_claimed))::int);
        if v_qty < 1 then
          -- Nothing left to claim: answered, so the phone stops sending it.
          got_piece := got_piece || to_jsonb(v_id);
          continue;
        end if;
      end if;
      select coalesce(
        (select (r->>'rate')::numeric from jsonb_array_elements(coalesce(v_staff->'pieceRates', '[]'::jsonb)) r
          where r->>'task' = item->>'task' and lower(r->>'garmentType') = lower(item->>'garmentType') limit 1),
        (select (r->>'rate')::numeric from jsonb_array_elements(coalesce(v_staff->'pieceRates', '[]'::jsonb)) r
          where r->>'task' = item->>'task' and r->>'garmentType' = '*' limit 1),
        0) into v_rate;
      v_rate := greatest(0, v_rate);
      v_data := jsonb_set(v_data, '{pieceWork}', jsonb_build_array(jsonb_build_object(
        'id', v_id, 'workerId', v.o_worker->>'id', 'workerName', v.o_worker->>'name',
        'clientRef', left(coalesce(item->>'clientRef', ''), 64), 'tagCode', left(coalesce(item->>'tagCode', ''), 16),
        'customerName', left(coalesce(item->>'customerName', ''), 80),
        'task', left(item->>'task', 40), 'garmentType', left(item->>'garmentType', 60),
        'quantity', v_qty, 'rate', v_rate, 'amount', round(v_rate * v_qty, 2),
        'at', v_now, 'approved', false, '_fromStaff', v_from
      )) || case when jsonb_typeof(v_data->'pieceWork') = 'array' then v_data->'pieceWork' else '[]'::jsonb end, true);
      got_piece := got_piece || to_jsonb(v_id);
    end loop;
  end if;
  update public.stores set data = v_data, updated_at = v_now where id = (v.o_store).id;
  update public.staff_devices set last_seen_at = v_now where id = v.o_device_id;
  return jsonb_build_object('ok', true, 'customers', got_customers, 'expenses', got_expenses, 'pieceWork', got_piece);
end;
$$;
