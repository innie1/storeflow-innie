-- Workers are merged one by one, like customers and sales.
--
-- Since 20261211140000 the cloud keeps PINs as hashes. A phone whose last
-- agreed copy still had plain PINs saw the cloud's worker list as "changed by
-- another device" and held its whole upload, so a newly added worker never
-- reached the cloud and could not be invited. Merged by id, an untouched worker
-- keeps the cloud's hashed PIN and a new one is added.
CREATE OR REPLACE FUNCTION public.merge_inventory_snapshot(p_base jsonb, p_next jsonb, p_remote jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
declare
  k text; result jsonb := coalesce(p_remote, '{}'::jsonb);
  financial text[] := array['cashBalance','bankBalance','inventoryMovements','expenses','restocks','investments','trash'];
  by_record text[] := array['customers','staffExpenseRequests','pieceWork','serviceChangeRequests','sales','pendingPayments','staffMembers'];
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
$function$;
