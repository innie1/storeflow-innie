-- Append a pickup once and check its quantities against the locked order.
create schema if not exists storeflow_private;
revoke all on schema storeflow_private from public;
grant usage on schema storeflow_private to anon, authenticated;

create or replace function storeflow_private.sync_laundry_pickup(
  p_client_ref text, p_pickup jsonb, p_access_code text, p_token text, p_device_key text, p_by_name text, p_by_role text
) returns jsonb language plpgsql security definer set search_path = ''
as $function$
declare
  v_store public.stores%rowtype;
  v_worker record;
  v_order public.orders%rowtype;
  v_actor text := nullif(left(btrim(p_by_name), 60), '');
  v_role text := p_by_role;
  v_pickups jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_line jsonb;
  v_key text;
  v_total numeric;
  v_used numeric;
  v_quantity numeric;
  v_pieces numeric;
  v_this numeric := 0;
  v_id text := p_pickup->>'id';
  v_at timestamptz;
  v_stage text;
  v_updated_at timestamptz;
begin
  if p_token is not null then
    select * into v_worker from public.staff_session_check(p_token, p_device_key);
    if v_worker.o_error is not null then return jsonb_build_object('ok', false, 'error', v_worker.o_error); end if;
    if not coalesce(public.staff_works_laundry(v_worker.o_worker), false) then
      return jsonb_build_object('ok', false, 'error', 'not_allowed');
    end if;
    v_store := v_worker.o_store;
    v_actor := v_worker.o_worker->>'name';
    v_role := v_worker.o_worker->>'role';
    update public.staff_devices set last_seen_at = now() where id = v_worker.o_device_id;
  elsif nullif(btrim(p_access_code), '') is not null then
    select s.* into v_store from public.stores s where upper(s.access_code) = upper(btrim(p_access_code)) limit 1;
  end if;
  if v_store.id is null then raise exception 'Store not found'; end if;
  if v_store.business_type is distinct from 'laundry' then raise exception 'This store is not a laundry business'; end if;
  if coalesce(v_store.subscription_status, 'active') <> 'active' then raise exception 'Store is not active'; end if;

  select o.* into v_order from public.orders o
    where o.store_id = v_store.id and o.client_ref = p_client_ref and o.business_type = 'laundry' and o.order_kind = 'service'
    limit 1 for update;
  if not found then raise exception 'Laundry record not found'; end if;

  if v_id is null or v_id !~ '^[a-zA-Z0-9_-]{1,80}$' then raise exception 'Invalid pickup reference'; end if;
  v_pickups := case when jsonb_typeof(v_order.service_metadata->'pickups') = 'array' then v_order.service_metadata->'pickups' else '[]'::jsonb end;
  if exists (select 1 from jsonb_array_elements(v_pickups) p where p->>'id' = v_id) then
    return jsonb_build_object('ok', true, 'order_id', v_order.id, 'pickups', v_pickups,
      'workflow_stage', v_order.workflow_stage, 'updated_at', v_order.updated_at);
  end if;
  if v_order.workflow_stage = 'collected' or lower(coalesce(v_order.status, '')) in ('completed','cancelled','canceled','rejected') then
    raise exception 'This order has already closed. Review the pickup on the phone that recorded it.';
  end if;
  if jsonb_typeof(p_pickup->'lines') is distinct from 'array' then raise exception 'Invalid pickup items'; end if;
  if jsonb_array_length(p_pickup->'lines') not between 1 and 100 then raise exception 'Invalid pickup items'; end if;
  v_at := (p_pickup->>'at')::timestamptz;
  if v_at is null or not isfinite(v_at) then raise exception 'Invalid pickup date'; end if;

  for v_line in select value from jsonb_array_elements(p_pickup->'lines') loop
    v_key := lower(btrim(v_line->>'garment'));
    if nullif(v_key, '') is null or jsonb_typeof(v_line->'quantity') is distinct from 'number'
      or exists (select 1 from jsonb_array_elements(v_lines) l where lower(btrim(l->>'garment')) = v_key)
      then raise exception 'Invalid pickup items'; end if;
    v_quantity := (v_line->>'quantity')::numeric;
    if v_quantity <= 0 or trunc(v_quantity) <> v_quantity then raise exception 'Invalid pickup quantity'; end if;
    select coalesce(sum(i.quantity), 0) into v_total from public.order_items i
      where i.order_id = v_order.id and lower(btrim(i.item_name)) = v_key
        and coalesce(i.metadata->>'charge_line', 'false') = 'false';
    select coalesce(sum((l->>'quantity')::numeric), 0) into v_used
      from jsonb_array_elements(v_pickups) p cross join lateral jsonb_array_elements(p->'lines') l
      where lower(btrim(l->>'garment')) = v_key;
    if v_quantity > v_total - v_used then
      raise exception 'Another phone has already recorded some of these pieces. Review the pickup on the phone that recorded it.';
    end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('garment', btrim(v_line->>'garment'), 'quantity', v_quantity));
    v_this := v_this + v_quantity;
  end loop;

  select coalesce(sum(i.quantity), 0) into v_pieces from public.order_items i
    where i.order_id = v_order.id and coalesce(i.metadata->>'charge_line', 'false') = 'false';
  select coalesce(sum((l->>'quantity')::numeric), 0) into v_used
    from jsonb_array_elements(v_pickups) p cross join lateral jsonb_array_elements(p->'lines') l;
  v_pickups := v_pickups || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('id', v_id,
    'at', least(v_at, now()), 'lines', v_lines, 'by', v_actor, 'collectedBy', nullif(left(btrim(p_pickup->>'collectedBy'), 120), ''))));

  v_stage := case when v_used + v_this = v_pieces then 'collected' else 'ready' end;
  if v_order.workflow_stage is distinct from v_stage then
    perform public.update_laundry_walkin_stage(v_store.access_code, p_client_ref, v_stage, v_actor, v_role);
  end if;
  update public.orders set service_metadata = jsonb_set(coalesce(service_metadata, '{}'::jsonb), '{pickups}', v_pickups),
    updated_at = greatest(v_order.updated_at, clock_timestamp()) where id = v_order.id
    returning updated_at into v_updated_at;

  return jsonb_build_object('ok', true, 'order_id', v_order.id, 'pickups', v_pickups, 'workflow_stage', v_stage, 'updated_at', v_updated_at);
end;
$function$;

revoke all on function storeflow_private.sync_laundry_pickup(text, jsonb, text, text, text, text, text) from public;
grant execute on function storeflow_private.sync_laundry_pickup(text, jsonb, text, text, text, text, text) to anon, authenticated;

create or replace function public.sync_laundry_pickup(
  p_client_ref text, p_pickup jsonb, p_access_code text default null, p_token text default null,
  p_device_key text default null, p_by_name text default null, p_by_role text default null
) returns jsonb language sql security invoker set search_path = ''
as $function$
  select storeflow_private.sync_laundry_pickup(p_client_ref, p_pickup, p_access_code, p_token, p_device_key, p_by_name, p_by_role);
$function$;

revoke all on function public.sync_laundry_pickup(text, jsonb, text, text, text, text, text) from public;
grant execute on function public.sync_laundry_pickup(text, jsonb, text, text, text, text, text) to anon, authenticated;
