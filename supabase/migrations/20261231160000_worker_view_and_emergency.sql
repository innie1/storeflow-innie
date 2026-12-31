-- NOT APPLIED YET: waits for the owner's OK (a safety check stopped it on Dec 31).
-- 1. Workers' phones get the shop's receipt details, the whole shop policy (480 characters,
--    as the owner's screen allows) and the emergency fee. Paper width stays per phone.
-- 2. A new bundle keeps its emergency fee in the cloud, so every phone shows it first.
-- Each patch changes only the lines named and stops if the function is not the expected version.
do $mig$
declare src text;
begin
  select prosrc into src from pg_proc where proname = 'staff_shop_view';
  if position($a$left(d.data->'managerSettings'->>'receiptTerms', 240)$a$ in src) = 0
     or position($a$'managerSettings', jsonb_build_object($a$ in src) = 0 then
    raise exception 'staff_shop_view is not the version expected; nothing changed';
  end if;
  src := replace(src, $a$left(d.data->'managerSettings'->>'receiptTerms', 240)$a$, $a$left(d.data->'managerSettings'->>'receiptTerms', 480)$a$);
  src := replace(src, $a$'managerSettings', jsonb_build_object($a$,
    $a$'managerSettings', (select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
      from jsonb_each(case when jsonb_typeof(d.data->'managerSettings') = 'object' then d.data->'managerSettings' else '{}'::jsonb end) e
      where e.key in ('receiptStoreName', 'receiptPhone', 'receiptAddress', 'receiptFooterMessage', 'receiptWhatsApp',
        'receiptWebsite', 'receiptLogoEnabled', 'receiptQrCode', 'receiptCurrency', 'emergencyFee')) || jsonb_build_object($a$);
  execute format('create or replace function public.staff_shop_view(p_store public.stores, p_staff_id text) returns jsonb language sql stable security definer set search_path = public as %L', src);
end
$mig$;

do $mig$
declare src text; args text; res text;
  anchor text := $a$'recorded_by_role', nullif(left(trim(coalesce(v_details->>'recorded_by_role', '')), 30), '')));$a$;
begin
  select prosrc, pg_get_function_identity_arguments(oid), pg_get_function_result(oid) into src, args, res
    from pg_proc where proname = 'create_laundry_walkin_v2';
  if position(anchor in src) = 0 then raise exception 'create_laundry_walkin_v2 is not the version expected; nothing changed'; end if;
  src := replace(src, anchor, anchor || $a$
  v_meta := v_meta || jsonb_strip_nulls(jsonb_build_object('emergency_fee',
    case when coalesce(v_details->>'emergency_fee', '') ~ '^[0-9]+(\.[0-9]+)?$' and (v_details->>'emergency_fee')::numeric > 0
      then round((v_details->>'emergency_fee')::numeric, 2) end));$a$);
  execute format('create or replace function public.create_laundry_walkin_v2(%s) returns %s language plpgsql security definer set search_path = '''''' as %L', args, res, src);
end
$mig$;
