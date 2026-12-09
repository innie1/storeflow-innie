-- Keep delivery and pickup metadata with the shop's existing order.
create schema if not exists storeflow_private;
revoke all on schema storeflow_private from public;
grant usage on schema storeflow_private to anon, authenticated;

create or replace function storeflow_private.sync_laundry_run_details(
  p_client_ref text, p_run jsonb, p_access_code text, p_token text, p_device_key text
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_store_id uuid;
  v_worker record;
  v_actor_name text := left(p_run->>'run_by', 60);
  v_order public.orders%rowtype;
  v_kind text := p_run->>'fulfillment';
  v_status text := p_run->>'run_status';
  v_existing text;
  v_steps text[];
  v_meta jsonb;
begin
  if p_token is not null then
    select * into v_worker from public.staff_session_check(p_token, p_device_key);
    if v_worker.o_error is not null then return jsonb_build_object('ok', false, 'error', v_worker.o_error); end if;
    if not coalesce(public.staff_works_laundry(v_worker.o_worker), false) then
      return jsonb_build_object('ok', false, 'error', 'forbidden');
    end if;
    v_store_id := (v_worker.o_store).id;
    v_actor_name := v_worker.o_worker->>'name';
  else
    if nullif(btrim(p_access_code), '') is not null then
      select s.id into v_store_id from public.stores s where upper(s.access_code) = upper(btrim(p_access_code)) and s.business_type = 'laundry' limit 1;
    end if;
  end if;
  if v_store_id is null then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;

  if v_kind is null or v_kind not in ('pickup', 'delivery') then
    return jsonb_build_object('ok', false, 'error', 'invalid_run');
  end if;
  v_steps := case when v_kind = 'pickup' then array['awaiting_pickup', 'picked_up'] else array['out_for_delivery', 'delivered'] end;
  if v_status is not null and not (v_status = any(v_steps)) then return jsonb_build_object('ok', false, 'error', 'invalid_run'); end if;

  select * into v_order from public.orders o
    where o.store_id = v_store_id and o.client_ref = p_client_ref and o.business_type = 'laundry' and o.order_kind = 'service'
    limit 1 for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;

  v_meta := coalesce(v_order.service_metadata, '{}'::jsonb);
  v_existing := v_meta->>'run_status';
  -- A resend, or a phone that has not downloaded a later step, must not
  -- replace a completed run or add another copy of an existing event.
  if v_meta->>'fulfillment' is null then
    v_meta := v_meta || jsonb_strip_nulls(jsonb_build_object(
      'fulfillment', v_kind, 'run_address', nullif(left(p_run->>'run_address', 300), ''),
      'run_landmark', nullif(left(p_run->>'run_landmark', 200), ''), 'delivery_fee', p_run->'delivery_fee'));
  end if;
  if v_status is not null and v_meta->>'fulfillment' = v_kind
       and coalesce(array_position(v_steps, v_existing), 0) < array_position(v_steps, v_status) then
    v_meta := v_meta || jsonb_build_object(
      'run_status', v_status,
      'run_events', coalesce(v_meta->'run_events', '[]'::jsonb) || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'status', v_status, 'at', coalesce(p_run->>'run_at', now()::text),
        'by', v_actor_name
      )))
    );
  end if;
  if v_meta is distinct from v_order.service_metadata then
    update public.orders set service_metadata = v_meta, updated_at = now() where id = v_order.id;
  end if;
  return jsonb_build_object('ok', true, 'order_id', v_order.id);
end;
$function$;

revoke all on function storeflow_private.sync_laundry_run_details(text, jsonb, text, text, text) from public;
grant execute on function storeflow_private.sync_laundry_run_details(text, jsonb, text, text, text) to anon, authenticated;

create or replace function public.sync_laundry_run_details(
  p_client_ref text, p_run jsonb, p_access_code text default null, p_token text default null, p_device_key text default null
) returns jsonb language sql security invoker set search_path = ''
as $function$
  select storeflow_private.sync_laundry_run_details(p_client_ref, p_run, p_access_code, p_token, p_device_key);
$function$;
revoke all on function public.sync_laundry_run_details(text, jsonb, text, text, text) from public;
grant execute on function public.sync_laundry_run_details(text, jsonb, text, text, text) to anon, authenticated;

