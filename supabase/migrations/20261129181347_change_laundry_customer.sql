-- Change who a bundle belongs to - clothes taken in under the wrong name.
--
-- A bundle was fixed to its customer once it reached the cloud:
-- create_laundry_walkin_v2 ignores a second send. Saved under "Joy" when it
-- was Joyce's, every message about it went to Joy and its debt sat on Joy's
-- name. This moves the bundle to the right person: the name, the number and
-- the customer it is linked to. The last ten changes are kept on the bundle
-- (`customer_changes`) with who made them and when.
--
-- A worker's payment books the bundle's name from the order, so payments
-- taken after the change carry the right person. One small update per
-- change; nothing runs unless somebody changes a customer. The same door as
-- changing the service (the shop's access code).

create or replace function public.change_laundry_customer(
  p_access_code text, p_client_ref text, p_customer_name text, p_customer_phone text,
  p_customer_id text default null, p_by_name text default null, p_by_role text default null)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_store public.stores%rowtype;
  v_order public.orders%rowtype;
  v_name text := left(trim(coalesce(p_customer_name, '')), 120);
  v_phone text := left(trim(coalesce(p_customer_phone, '')), 40);
  v_id text := nullif(left(trim(coalesce(p_customer_id, '')), 80), '');
  v_change jsonb;
begin
  if nullif(trim(coalesce(p_access_code,'')),'') is null then raise exception 'Store access code is required'; end if;
  if nullif(trim(coalesce(p_client_ref,'')),'') is null then raise exception 'Client reference is required'; end if;
  if v_name = '' then raise exception 'Customer name is required'; end if;

  select * into v_store from public.stores s where upper(s.access_code) = upper(trim(p_access_code)) limit 1;
  if not found then raise exception 'Store not found'; end if;
  if v_store.business_type <> 'laundry' then raise exception 'This store is not a laundry business'; end if;

  select * into v_order from public.orders o
    where o.store_id = v_store.id and o.client_ref = p_client_ref and o.business_type = 'laundry' and o.order_kind = 'service'
    limit 1
    for update;
  if not found then raise exception 'Laundry record not found'; end if;

  v_change := jsonb_strip_nulls(jsonb_build_object(
    'at', now(),
    'from', v_order.customer_name, 'from_phone', nullif(v_order.customer_phone, ''),
    'to', v_name, 'to_phone', nullif(v_phone, ''),
    'by', nullif(left(trim(coalesce(p_by_name, '')), 60), ''),
    'role', nullif(left(trim(coalesce(p_by_role, '')), 30), '')));

  update public.orders o set
    customer_name = v_name,
    customer_phone = v_phone,
    updated_at = now(),
    service_metadata = (coalesce(o.service_metadata, '{}'::jsonb) - 'customer_id')
      || case when v_id is null then '{}'::jsonb else jsonb_build_object('customer_id', v_id) end
      || jsonb_build_object('customer_changes', (
          select coalesce(jsonb_agg(step order by n), '[]'::jsonb) from (
            select step, n from jsonb_array_elements(
              case when jsonb_typeof(o.service_metadata->'customer_changes') = 'array' then o.service_metadata->'customer_changes' else '[]'::jsonb end
              || jsonb_build_array(v_change)
            ) with ordinality as h(step, n)
            order by n desc limit 10
          ) kept))
  where o.id = v_order.id;

  -- The bundle as it now stands, so the phone that changed it shows it at once.
  return (
    select (to_jsonb(o) - 'access_token' - 'customer_uuid')
      || jsonb_build_object('order_items', coalesce((select jsonb_agg(to_jsonb(i)) from public.order_items i where i.order_id = o.id), '[]'::jsonb))
    from public.orders o where o.id = v_order.id);
end;
$function$;

revoke all on function public.change_laundry_customer(text, text, text, text, text, text, text) from public;
grant execute on function public.change_laundry_customer(text, text, text, text, text, text, text) to anon, authenticated;
