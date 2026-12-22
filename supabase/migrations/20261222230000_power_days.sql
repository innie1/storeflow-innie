-- Light or generator, day by day (src/lib/power-days.ts).
--
-- A light bill and a fuel buy are both power, but each is used only on the
-- days the shop runs on it. Staff set the day's power from the laundry home;
-- the owner's phone keeps the list as powerDays in the shop's data, one
-- record a day, merged by id like piece work, so two phones never clash.

CREATE OR REPLACE FUNCTION public.merge_inventory_snapshot(p_base jsonb, p_next jsonb, p_remote jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
declare
  k text; result jsonb := coalesce(p_remote, '{}'::jsonb);
  financial text[] := array['cashBalance','bankBalance','inventoryMovements','expenses','restocks','investments','trash'];
  by_record text[] := array['customers','staffExpenseRequests','pieceWork','serviceChangeRequests','sales','pendingPayments','staffMembers','powerDays'];
  changed boolean := false; same_base boolean := true; same_next boolean := true;
  b_stock jsonb; n_stock jsonb; r_stock jsonb; new_stock jsonb; services jsonb;
  bt_b jsonb; bt_n jsonb; bt_r jsonb; new_bt jsonb;
begin
  if jsonb_typeof(p_base) <> 'object' or jsonb_typeof(p_next) <> 'object' or jsonb_typeof(result) <> 'object' then
    raise exception 'Store snapshots must be objects';
  end if;
  b_stock := public.store_stock_items(p_base->'products');
  n_stock := public.store_stock_items(p_next->'products');
  r_stock := public.store_stock_items(result->'products');
  changed := b_stock is distinct from n_stock;
  same_base := b_stock is not distinct from r_stock;
  same_next := n_stock is not distinct from r_stock;
  foreach k in array financial loop
    changed := changed or (p_base->k is distinct from p_next->k);
    same_base := same_base and (p_base->k is not distinct from result->k);
    same_next := same_next and (p_next->k is not distinct from result->k);
  end loop;
  if changed and not same_base and not same_next then
    raise exception 'Another device changed stock or payments. Review your saved records before syncing.' using errcode = 'P0001';
  end if;
  for k in select jsonb_object_keys(p_base || p_next) loop
    if p_base->k is not distinct from p_next->k then continue; end if;
    if k = 'products' then
      new_stock := case when b_stock is distinct from n_stock then n_stock else r_stock end;
      services := public.merge_records_by_id(
        public.store_service_items(p_base->'products'), public.store_service_items(p_next->'products'),
        public.store_service_items(result->'products'), 'services');
      result := jsonb_set(result, '{products}', public.store_order_like(new_stock || services, p_next->'products'), true);
      continue;
    end if;
    if k = 'businessTemplate' then
      bt_b := case when jsonb_typeof(p_base->k) = 'object' then p_base->k else '{}'::jsonb end;
      bt_n := case when jsonb_typeof(p_next->k) = 'object' then p_next->k else '{}'::jsonb end;
      bt_r := case when jsonb_typeof(result->k) = 'object' then result->k else '{}'::jsonb end;
      if (bt_b - 'offerings') is distinct from (bt_n - 'offerings')
         and (bt_r - 'offerings') is distinct from (bt_b - 'offerings')
         and (bt_r - 'offerings') is distinct from (bt_n - 'offerings') then
        raise exception 'Another device changed %. Review your saved records before syncing.', k using errcode = 'P0001';
      end if;
      new_bt := case when (bt_b - 'offerings') is distinct from (bt_n - 'offerings') then bt_n - 'offerings' else bt_r - 'offerings' end;
      if bt_b ? 'offerings' or bt_n ? 'offerings' or bt_r ? 'offerings' then
        new_bt := new_bt || jsonb_build_object('offerings',
          public.merge_records_by_id(bt_b->'offerings', bt_n->'offerings', bt_r->'offerings', 'services'));
      end if;
      result := jsonb_set(result, array[k], new_bt, true);
      continue;
    end if;
    if k = any(by_record) then
      result := jsonb_set(result, array[k], public.merge_records_by_id(p_base->k, p_next->k, result->k, k), true);
      continue;
    end if;
    if result->k is distinct from p_base->k and result->k is distinct from p_next->k then
      raise exception 'Another device changed %. Review your saved records before syncing.', k using errcode = 'P0001';
    end if;
    if p_next ? k then result := jsonb_set(result, array[k], p_next->k, true);
    else result := result - k; end if;
  end loop;
  return result;
end;
$function$
;

-- Read or set today's power from a worker's phone. Any signed-in worker may.
create or replace function public.staff_power_day(p_token text, p_device_key text, p_source text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v record;
  v_today text;
  v_days jsonb;
  v_source text := nullif(trim(coalesce(p_source, '')), '');
begin
  select * into v from public.staff_session_check(p_token, p_device_key);
  if v.o_error is not null then return jsonb_build_object('ok', false, 'error', v.o_error); end if;
  if v_source is not null and v_source not in ('light', 'generator', 'both') then
    return jsonb_build_object('ok', false, 'error', 'bad_source');
  end if;
  v_today := to_char(now() at time zone coalesce(nullif((v.o_store).timezone, ''), 'Africa/Lagos'), 'YYYY-MM-DD');
  v_days := case when jsonb_typeof((v.o_store).data->'powerDays') = 'array' then (v.o_store).data->'powerDays' else '[]'::jsonb end;
  if v_source is not null then
    select coalesce(jsonb_agg(d order by d->>'id'), '[]'::jsonb) into v_days from (
      select d from (
        select d from jsonb_array_elements(v_days) d where d->>'id' <> v_today
        union all
        select jsonb_build_object('id', v_today, 'source', v_source, 'by', v.o_worker->>'name', 'at', now())
      ) all_days(d) order by d->>'id' desc limit 400
    ) t(d);
    update public.stores set data = jsonb_set(coalesce(data, '{}'::jsonb), '{powerDays}', v_days, true), updated_at = now()
      where id = (v.o_store).id;
    update public.staff_devices set last_seen_at = now() where id = v.o_device_id;
  end if;
  return jsonb_build_object('ok', true, 'today', v_today, 'day', (
    select d from jsonb_array_elements(v_days) d where d->>'id' <= v_today order by d->>'id' desc limit 1));
end;
$function$;

revoke all on function public.staff_power_day(text, text, text) from public;
grant execute on function public.staff_power_day(text, text, text) to anon, authenticated;
