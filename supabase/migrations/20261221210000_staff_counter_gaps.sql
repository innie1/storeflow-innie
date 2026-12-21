-- Three things only the owner's phone could do at the laundry counter, now
-- open to laundry staff on their own phones, each with who did it kept:
--
-- 1. Move a job taken in under the wrong customer (staff_change_laundry_customer).
--    The order keeps its customer_changes history (who, when, from, to), and
--    the job's money owed in the shop's books moves with it.
-- 2. Fix a customer's name, number or address (staff_update_customers). Until
--    now a worker's fix stayed on their phone. Each fix keeps the old details
--    and who changed them on the customer (staffEdits).
-- 3. Add a follow-up to, or resolve, a missing or damaged clothes issue
--    (laundry_issues_rpc). resolvedBy and followUpBy say who.
--
-- Prices, discounts, expenses and settings stay the owner's.

-- ── 1. change the customer on a job ────────────────────────────────────────

-- moveLaundryDebt in src/lib/laundry-customer-change.ts, on the cloud's copy.
create or replace function public.move_laundry_debt(p_data jsonb, p_ref text, p_name text, p_phone text, p_customer_id text)
returns jsonb
language sql
immutable
set search_path to ''
as $function$
  select case when jsonb_typeof(p_data) <> 'object' then p_data else p_data
    || case when jsonb_typeof(p_data->'pendingPayments') = 'array' then jsonb_build_object('pendingPayments', (
         select coalesce(jsonb_agg(case when e->>'id' = 'laundry-' || p_ref then
             (e - 'customerId') || jsonb_build_object('customerName', p_name, 'customerPhone', nullif(p_phone, ''))
             || case when p_customer_id is null then '{}'::jsonb else jsonb_build_object('customerId', p_customer_id) end
           else e end order by o), '[]'::jsonb)
         from jsonb_array_elements(p_data->'pendingPayments') with ordinality t(e, o))) else '{}'::jsonb end
    || case when jsonb_typeof(p_data->'sales') = 'array' then jsonb_build_object('sales', (
         select coalesce(jsonb_agg(case when e->>'pendingPaymentId' = 'laundry-' || p_ref then
             (e - 'customerId') || case when p_customer_id is null then '{}'::jsonb else jsonb_build_object('customerId', p_customer_id) end
           else e end order by o), '[]'::jsonb)
         from jsonb_array_elements(p_data->'sales') with ordinality t(e, o))) else '{}'::jsonb end
  end;
$function$;

create or replace function public.staff_change_laundry_customer(p_token text, p_device_key text, p_client_ref text,
  p_customer_name text, p_customer_phone text, p_customer_id text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v record;
  v_order jsonb;
  v_id text := nullif(left(trim(coalesce(p_customer_id, '')), 80), '');
begin
  select * into v from public.staff_session_check(p_token, p_device_key);
  if v.o_error is not null then return jsonb_build_object('ok', false, 'error', v.o_error); end if;
  if not public.staff_works_laundry(v.o_worker) then return jsonb_build_object('ok', false, 'error', 'not_allowed'); end if;
  v_order := public.change_laundry_customer((v.o_store).access_code, p_client_ref, p_customer_name, p_customer_phone, v_id,
    v.o_worker->>'name', v.o_worker->>'role');
  update public.stores set data = public.move_laundry_debt(data, p_client_ref, v_order->>'customer_name', v_order->>'customer_phone', v_id),
    updated_at = now()
    where id = (v.o_store).id;
  update public.staff_devices set last_seen_at = now() where id = v.o_device_id;
  return jsonb_build_object('ok', true, 'order', v_order);
end;
$function$;

-- ── 2. a worker's fix to a customer's details ──────────────────────────────

create or replace function public.staff_update_customers(p_token text, p_device_key text, p_customers jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v record; v_data jsonb; v_now timestamptz := now(); item jsonb; v_list jsonb; v_old jsonb; v_new jsonb; v_pos int;
  v_id text; v_name text; v_phone text; v_address text; v_changed boolean := false;
  got jsonb := '[]'::jsonb;
begin
  select * into v from public.staff_session_check(p_token, p_device_key);
  if v.o_error is not null then return jsonb_build_object('ok', false, 'error', v.o_error); end if;
  if not public.staff_works_laundry(v.o_worker) then return jsonb_build_object('ok', false, 'error', 'not_allowed'); end if;
  select data into v_data from public.stores where id = (v.o_store).id for update;
  v_list := case when jsonb_typeof(v_data->'customers') = 'array' then v_data->'customers' else '[]'::jsonb end;

  for item in select e from jsonb_array_elements(case when jsonb_typeof(p_customers) = 'array' then p_customers else '[]'::jsonb end) e limit 50 loop
    v_id := item->>'id';
    continue when v_id is null or v_id !~ '^[A-Za-z0-9_.:-]{1,64}$';
    got := got || to_jsonb(v_id);
    v_name := left(trim(coalesce(item->>'name', '')), 80);
    continue when v_name = '';
    v_phone := left(regexp_replace(coalesce(item->>'phone', ''), '[^0-9+]', '', 'g'), 20);
    v_address := left(trim(coalesce(item->>'address', '')), 200);
    select e, (o - 1)::int into v_old, v_pos from jsonb_array_elements(v_list) with ordinality t(e, o) where e->>'id' = v_id limit 1;
    -- Not in the shop yet, or nothing new: answered.
    continue when v_old is null;
    continue when coalesce(v_old->>'name', '') = v_name and coalesce(v_old->>'phone', '') = v_phone and coalesce(v_old->>'address', '') = v_address;
    v_new := v_old || jsonb_build_object('name', v_name, 'phone', v_phone, 'address', v_address,
      'staffEdits', (select coalesce(jsonb_agg(x order by n), '[]'::jsonb) from (
          select x, n from jsonb_array_elements(
            case when jsonb_typeof(v_old->'staffEdits') = 'array' then v_old->'staffEdits' else '[]'::jsonb end
            || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('at', v_now, 'by', v.o_worker->>'name', 'staffId', v.o_worker->>'id',
                 'role', v.o_worker->>'role', 'from', jsonb_strip_nulls(jsonb_build_object(
                   'name', v_old->>'name', 'phone', nullif(v_old->>'phone', ''), 'address', nullif(v_old->>'address', '')))))))
            with ordinality h(x, n) order by n desc limit 10) kept));
    v_list := jsonb_set(v_list, array[v_pos::text], v_new);
    v_changed := true;
  end loop;

  if v_changed then
    update public.stores set data = jsonb_set(coalesce(data, '{}'::jsonb), '{customers}', v_list, true), updated_at = v_now
      where id = (v.o_store).id;
  end if;
  update public.staff_devices set last_seen_at = v_now where id = v.o_device_id;
  return jsonb_build_object('ok', true, 'customers', got);
end;
$function$;

revoke all on function public.move_laundry_debt(jsonb, text, text, text, text) from public, anon, authenticated;
revoke all on function public.staff_change_laundry_customer(text, text, text, text, text, text) from public;
grant execute on function public.staff_change_laundry_customer(text, text, text, text, text, text) to anon, authenticated;
revoke all on function public.staff_update_customers(text, text, jsonb) from public;
grant execute on function public.staff_update_customers(text, text, jsonb) to anon, authenticated;

-- ── 3. staff follow up and resolve clothes issues ──────────────────────────
-- As before, but assign and resolve are open to laundry staff too (the
-- context only lets in the owner or a laundry worker's pass). Who resolved it
-- was already kept; who set the follow-up is kept now as well.
create or replace function storeflow_private.laundry_issues_rpc(p_action text, p_payload jsonb, p_access_code text, p_token text, p_device_key text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  ctx record;
  v_order public.orders%rowtype;
  v_issue storeflow_private.laundry_issues%rowtype;
  v_id text := p_payload->>'id';
  v_ref text := p_payload->>'clientRef';
  v_at timestamptz;
  v_data jsonb;
  v_rows jsonb;
  v_staff jsonb;
  v_name text;
  v_assignee text := nullif(btrim(p_payload->>'assigneeId'), '');
  v_photo text := nullif(p_payload->>'photoId', '');
  v_note text := nullif(btrim(p_payload->>'note'), '');
  v_resolution text := nullif(btrim(p_payload->>'resolution'), '');
begin
  select * into ctx from storeflow_private.laundry_evidence_context(p_access_code, p_token, p_device_key);
  if ctx.store_id is null then return jsonb_build_object('ok', false, 'error', 'not_allowed'); end if;

  if p_action = 'list' then
    select coalesce(jsonb_agg(q.details || jsonb_build_object('updatedAt', q.updated_at) order by q.updated_at, q.id), '[]'::jsonb) into v_rows
    from (
      select i.* from storeflow_private.laundry_issues i
      where i.store_id = ctx.store_id and (i.updated_at, i.id) >
        (coalesce((p_payload->>'since')::timestamptz, '-infinity'::timestamptz), coalesce(p_payload->>'after', ''))
      order by i.updated_at, i.id limit 100
    ) q;
    return jsonb_build_object('ok', true, 'rows', v_rows);
  end if;

  if v_id is null or v_id !~ '^[a-zA-Z0-9_-]{1,80}$' then return jsonb_build_object('ok', false, 'error', 'invalid_issue'); end if;
  if p_action = 'create' then
    select o.* into v_order from public.orders o where o.store_id = ctx.store_id and o.client_ref = v_ref
      and o.business_type = 'laundry' and o.order_kind = 'service' limit 1;
    if not found then return jsonb_build_object('ok', false, 'error', 'order_waiting'); end if;
    if coalesce(p_payload->>'type', '') not in ('Damage', 'Missing item', 'Extra item', 'Cleaning quality', 'Other')
      or coalesce(p_payload->>'noticedAt', '') not in ('Drop-off', 'During work', 'At handover', 'After handover')
      or v_note is null or length(v_note) > 1000
      or (v_photo is not null and v_photo !~ '^[a-zA-Z0-9_-]{1,80}$') then
      return jsonb_build_object('ok', false, 'error', 'invalid_issue');
    end if;
    v_at := least(coalesce((p_payload->>'createdAt')::timestamptz, clock_timestamp()), clock_timestamp());
    v_data := jsonb_strip_nulls(jsonb_build_object(
      'id', v_id, 'clientRef', v_ref, 'orderCode', v_order.order_number, 'customerName', v_order.customer_name,
      'type', p_payload->>'type', 'noticedAt', p_payload->>'noticedAt', 'garment', nullif(left(btrim(p_payload->>'garment'), 120), ''),
      'note', v_note, 'photoId', v_photo, 'createdAt', v_at, 'by', ctx.actor_name
    ));
    insert into storeflow_private.laundry_issues (store_id, order_id, id, details)
      values (ctx.store_id, v_order.id, v_id, v_data)
      on conflict (store_id, id) do nothing;
  elsif p_action in ('assign', 'resolve') then
    select * into v_issue from storeflow_private.laundry_issues i
      where i.store_id = ctx.store_id and i.id = v_id for update;
    if not found then return jsonb_build_object('ok', false, 'error', 'issue_waiting'); end if;
    if v_issue.details->>'resolvedAt' is null then
      if p_action = 'resolve' then
        if v_resolution is null or length(v_resolution) > 1000 then
          return jsonb_build_object('ok', false, 'error', 'invalid_issue');
        end if;
        if exists (
          select 1 from jsonb_each(p_payload) e
          where e.key in ('rewashed', 'reironed')
            and (jsonb_typeof(e.value) <> 'number' or e.value::text !~ '^[0-9]{1,6}$')
        ) then
          return jsonb_build_object('ok', false, 'error', 'invalid_issue');
        end if;
        v_at := greatest((v_issue.details->>'createdAt')::timestamptz,
          least(coalesce((p_payload->>'resolvedAt')::timestamptz, clock_timestamp()), clock_timestamp()));
        v_data := v_issue.details || jsonb_strip_nulls(jsonb_build_object(
          'resolution', v_resolution, 'resolvedAt', v_at, 'resolvedBy', ctx.actor_name,
          'rewashed', p_payload->'rewashed', 'reironed', p_payload->'reironed'));
      else
        if length(coalesce(p_payload->>'followUp', '')) > 10 then
          return jsonb_build_object('ok', false, 'error', 'invalid_issue');
        end if;
        if v_assignee is not null then
          select s.data->'staffMembers' into v_staff from public.stores s where s.id = ctx.store_id;
          select m->>'name' into v_name from jsonb_array_elements(case when jsonb_typeof(v_staff) = 'array' then v_staff else '[]'::jsonb end) m
            where m->>'id' = v_assignee limit 1;
          if v_name is null then return jsonb_build_object('ok', false, 'error', 'unknown_worker'); end if;
        end if;
        v_data := (v_issue.details - array['assigneeId','assigneeName','followUp','followUpBy'])
          || jsonb_strip_nulls(jsonb_build_object('assigneeId', v_assignee, 'assigneeName', v_name,
            'followUp', nullif(p_payload->>'followUp', '')::date, 'followUpBy', ctx.actor_name));
      end if;
      update storeflow_private.laundry_issues set details = v_data, updated_at = clock_timestamp()
        where store_id = ctx.store_id and id = v_id;
    end if;
  else
    return jsonb_build_object('ok', false, 'error', 'not_allowed');
  end if;

  select * into v_issue from storeflow_private.laundry_issues i where i.store_id = ctx.store_id and i.id = v_id;
  return jsonb_build_object('ok', true, 'issue', v_issue.details || jsonb_build_object('updatedAt', v_issue.updated_at));
end;
$function$;
