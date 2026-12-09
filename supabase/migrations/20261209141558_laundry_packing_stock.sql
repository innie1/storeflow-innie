-- Record one packing decision per order in the same transaction as its stage.
create schema if not exists storeflow_private;
revoke all on schema storeflow_private from public;
grant usage on schema storeflow_private to anon, authenticated;

create or replace function storeflow_private.sync_laundry_packing_stage(
  p_client_ref text, p_stage text, p_packing jsonb, p_access_code text,
  p_token text, p_device_key text, p_by_name text, p_by_role text
) returns jsonb language plpgsql security definer set search_path = ''
as $function$
declare
  v_worker record;
  v_store public.stores%rowtype;
  v_order public.orders%rowtype;
  v_name text := p_by_name;
  v_role text := p_by_role;
  v_packing jsonb;
  v_quantity numeric;
  v_supply text := p_packing->>'supplyId';
  v_at timestamptz;
  v_result jsonb;
  v_stage text := lower(btrim(coalesce(p_stage, '')));
begin
  if p_token is not null then
    select * into v_worker from public.staff_session_check(p_token, p_device_key);
    if v_worker.o_error is not null then return jsonb_build_object('ok', false, 'error', v_worker.o_error); end if;
    if not coalesce(public.staff_works_laundry(v_worker.o_worker), false) then
      return jsonb_build_object('ok', false, 'error', 'not_allowed');
    end if;
    v_store := v_worker.o_store;
    v_name := v_worker.o_worker->>'name';
    v_role := v_worker.o_worker->>'role';
    update public.staff_devices set last_seen_at = now() where id = v_worker.o_device_id;
  elsif nullif(btrim(p_access_code), '') is not null then
    select s.* into v_store from public.stores s where upper(s.access_code) = upper(btrim(p_access_code)) limit 1;
  end if;
  if v_store.id is null then raise exception 'Store not found'; end if;
  if v_store.business_type is distinct from 'laundry' then raise exception 'This store is not a laundry business'; end if;
  if coalesce(v_store.subscription_status, 'active') <> 'active' then raise exception 'Store is not active'; end if;
  if v_stage not in ('received', 'washing', 'drying', 'ironing', 'folding', 'ready', 'collected') then
    raise exception 'Invalid laundry stage';
  end if;

  select o.* into v_order from public.orders o
    where o.store_id = v_store.id and o.client_ref = p_client_ref and o.business_type = 'laundry' and o.order_kind = 'service'
    limit 1 for update;
  if not found then raise exception 'Laundry record not found'; end if;

  v_packing := v_order.service_metadata->'packing';
  if jsonb_typeof(v_packing) is distinct from 'object' then
    if jsonb_typeof(p_packing->'quantity') is distinct from 'number' then raise exception 'Invalid packing quantity'; end if;
    v_quantity := (p_packing->>'quantity')::numeric;
    if v_quantity < 0 or v_quantity > 1000000 or trunc(v_quantity) <> v_quantity then raise exception 'Invalid packing quantity'; end if;
    if v_quantity > 0 and (v_supply is null or v_supply !~ '^[A-Za-z0-9_-]{1,100}$') then raise exception 'Invalid packing supply'; end if;
    if p_token is not null and v_quantity > 0 and not exists (
      select 1 from jsonb_array_elements(case when jsonb_typeof(v_store.data->'supplies') = 'array'
        then v_store.data->'supplies' else '[]'::jsonb end) s
      where s->>'id' = v_supply and jsonb_typeof(s->'stockCount') = 'object'
    ) then raise exception 'Packing supply is not tracked'; end if;
    v_at := (p_packing->>'at')::timestamptz;
    if v_at is null or not isfinite(v_at) then raise exception 'Invalid packing date'; end if;
    v_packing := jsonb_strip_nulls(jsonb_build_object(
      'quantity', v_quantity, 'supplyId', case when v_quantity > 0 then v_supply end,
      'at', least(v_at, now())
    ));
    update public.orders
      set service_metadata = jsonb_set(coalesce(service_metadata, '{}'::jsonb), '{packing}', v_packing)
      where id = v_order.id;
  end if;

  -- A phone can retry Ready after the customer already took the bundle.
  if v_stage = 'ready' and v_order.workflow_stage = 'collected' then
    update public.orders set updated_at = now() where id = v_order.id;
    v_result := jsonb_build_object('order_id', v_order.id, 'workflow_stage', v_order.workflow_stage, 'status', v_order.status);
  else
    v_result := public.update_laundry_walkin_stage(v_store.access_code, p_client_ref, v_stage, v_name, v_role);
  end if;
  return v_result || jsonb_build_object('ok', true, 'packing', v_packing);
end;
$function$;

revoke all on function storeflow_private.sync_laundry_packing_stage(text, text, jsonb, text, text, text, text, text) from public;
grant execute on function storeflow_private.sync_laundry_packing_stage(text, text, jsonb, text, text, text, text, text) to anon, authenticated;

create or replace function public.sync_laundry_packing_stage(
  p_client_ref text, p_stage text, p_packing jsonb, p_access_code text default null,
  p_token text default null, p_device_key text default null, p_by_name text default null, p_by_role text default null
) returns jsonb language sql security invoker set search_path = ''
as $function$
  select storeflow_private.sync_laundry_packing_stage(p_client_ref, p_stage, p_packing, p_access_code, p_token, p_device_key, p_by_name, p_by_role);
$function$;

revoke all on function public.sync_laundry_packing_stage(text, text, jsonb, text, text, text, text, text) from public;
grant execute on function public.sync_laundry_packing_stage(text, text, jsonb, text, text, text, text, text) to anon, authenticated;
