-- The shop access code stops being a key anybody can use.
--
-- Until now the public storefront functions handed every visitor the shop's
-- access code, and the laundry functions treated anyone holding that code as
-- the owner: they could take in bundles, move stages, change customers and
-- prices, record pickups and remove order photos, without signing in.
--
-- After this change:
--   * The storefront functions never return the access code, and the store
--     listing no longer searches by it. Customers find a shop by its public
--     Store ID (stores.store_id), its id or its QR link. Old links that carry
--     the access code still open the shop's public page.
--   * The counter's laundry doors still take the access code, but only for a
--     caller signed in as the shop's owner or a member the owner added. The
--     message for anybody else is "Owner sign-in required"; the app keeps such
--     bundles waiting on the phone rather than setting them aside.
--   * Workers' doors (the 24-hour pass) are unchanged.
--   * The old counter functions stay, because the workers' doors and the
--     packing/pickup doors call them inside the database, but phones can no
--     longer call them directly. The counter calls the new *_from_counter
--     doors instead.
--
-- Nothing here changes any shop's access code.

-- 1. Who may use a shop's access code -------------------------------------------

create or replace function storeflow_private.caller_runs_store(p_store_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(auth.role(), '') = 'service_role'
    or exists (
      select 1 from public.stores s
      join public.profiles p on p.id = s.owner_id
      where s.id = p_store_id and p.auth_user_id = auth.uid()
    )
    or exists (
      select 1 from public.store_members m
      join public.profiles p on p.id = m.profile_id
      where m.store_id = p_store_id and p.auth_user_id = auth.uid()
    );
$$;

revoke all on function storeflow_private.caller_runs_store(uuid) from public, anon, authenticated;

create or replace function storeflow_private.store_for_owner_code(p_access_code text)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if nullif(btrim(coalesce(p_access_code, '')), '') is null then
    raise exception 'Store access code is required';
  end if;
  select s.id into v_id from public.stores s
    where upper(s.access_code) = upper(btrim(p_access_code)) limit 1;
  if v_id is null then raise exception 'Store not found'; end if;
  if not storeflow_private.caller_runs_store(v_id) then
    raise exception 'Owner sign-in required';
  end if;
  return v_id;
end;
$$;

revoke all on function storeflow_private.store_for_owner_code(text) from public, anon, authenticated;

-- 2. Counter doors that need the owner ------------------------------------------

create or replace function public.laundry_walkin_from_counter(
  p_access_code text, p_client_ref text, p_tag_code text, p_customer_name text, p_customer_phone text,
  p_service_id text, p_service_name text, p_pricing text, p_billing_quantity numeric, p_total numeric,
  p_notes text, p_garments jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform storeflow_private.store_for_owner_code(p_access_code);
  return public.create_laundry_walkin_v2(
    p_access_code, p_client_ref, p_tag_code, p_customer_name, p_customer_phone,
    p_service_id, p_service_name, p_pricing, p_billing_quantity, p_total, p_notes, p_garments);
end;
$$;

create or replace function public.laundry_stage_from_counter(
  p_access_code text, p_client_ref text, p_stage text, p_by_name text default null, p_by_role text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform storeflow_private.store_for_owner_code(p_access_code);
  return public.update_laundry_walkin_stage(p_access_code, p_client_ref, p_stage, p_by_name, p_by_role);
end;
$$;

create or replace function public.laundry_customer_from_counter(
  p_access_code text, p_client_ref text, p_customer_name text, p_customer_phone text,
  p_customer_id text default null, p_by_name text default null, p_by_role text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform storeflow_private.store_for_owner_code(p_access_code);
  return public.change_laundry_customer(
    p_access_code, p_client_ref, p_customer_name, p_customer_phone, p_customer_id, p_by_name, p_by_role);
end;
$$;

create or replace function public.laundry_service_from_counter(
  p_access_code text, p_client_ref text, p_service_id text, p_service_name text, p_pricing text,
  p_billing_quantity numeric, p_total numeric, p_garments jsonb, p_reason text,
  p_by_name text default null, p_by_role text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform storeflow_private.store_for_owner_code(p_access_code);
  return public.change_laundry_service(
    p_access_code, p_client_ref, p_service_id, p_service_name, p_pricing,
    p_billing_quantity, p_total, p_garments, p_reason, p_by_name, p_by_role);
end;
$$;

revoke all on function public.laundry_walkin_from_counter(text, text, text, text, text, text, text, text, numeric, numeric, text, jsonb) from public;
revoke all on function public.laundry_stage_from_counter(text, text, text, text, text) from public;
revoke all on function public.laundry_customer_from_counter(text, text, text, text, text, text, text) from public;
revoke all on function public.laundry_service_from_counter(text, text, text, text, text, numeric, numeric, jsonb, text, text, text) from public;
grant execute on function public.laundry_walkin_from_counter(text, text, text, text, text, text, text, text, numeric, numeric, text, jsonb) to anon, authenticated;
grant execute on function public.laundry_stage_from_counter(text, text, text, text, text) to anon, authenticated;
grant execute on function public.laundry_customer_from_counter(text, text, text, text, text, text, text) to anon, authenticated;
grant execute on function public.laundry_service_from_counter(text, text, text, text, text, numeric, numeric, jsonb, text, text, text) to anon, authenticated;

-- The old doors stay for calls made inside the database (workers' doors,
-- packing, pickups) but phones can no longer reach them directly.
revoke execute on function public.create_laundry_walkin_v2(text, text, text, text, text, text, text, text, numeric, numeric, text, jsonb) from public, anon, authenticated;
revoke execute on function public.update_laundry_walkin_stage(text, text, text, text, text) from public, anon, authenticated;
revoke execute on function public.change_laundry_customer(text, text, text, text, text, text, text) from public, anon, authenticated;
do $$
begin
  -- Not every database has this one yet; revoke it where it exists.
  if to_regprocedure('public.change_laundry_service(text, text, text, text, text, numeric, numeric, jsonb, text, text, text)') is not null then
    revoke execute on function public.change_laundry_service(text, text, text, text, text, numeric, numeric, jsonb, text, text, text) from public, anon, authenticated;
  end if;
end;
$$;

-- 3. Shared doors (packing, pickup, delivery run) ------------------------------
-- These take either a worker pass or the access code. The pass path is
-- unchanged; the access-code path now needs the owner.

create or replace function public.sync_laundry_packing_stage(
  p_client_ref text, p_stage text, p_packing jsonb, p_access_code text default null,
  p_token text default null, p_device_key text default null, p_by_name text default null, p_by_role text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_token is null then perform storeflow_private.store_for_owner_code(p_access_code); end if;
  return storeflow_private.sync_laundry_packing_stage(p_client_ref, p_stage, p_packing, p_access_code, p_token, p_device_key, p_by_name, p_by_role);
end;
$$;

create or replace function public.sync_laundry_pickup(
  p_client_ref text, p_pickup jsonb, p_access_code text default null,
  p_token text default null, p_device_key text default null, p_by_name text default null, p_by_role text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_token is null then perform storeflow_private.store_for_owner_code(p_access_code); end if;
  return storeflow_private.sync_laundry_pickup(p_client_ref, p_pickup, p_access_code, p_token, p_device_key, p_by_name, p_by_role);
end;
$$;

create or replace function public.sync_laundry_run_details(
  p_client_ref text, p_run jsonb, p_access_code text default null,
  p_token text default null, p_device_key text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_token is null then perform storeflow_private.store_for_owner_code(p_access_code); end if;
  return storeflow_private.sync_laundry_run_details(p_client_ref, p_run, p_access_code, p_token, p_device_key);
end;
$$;

-- The public doors above now run as the database, so the private ones behind
-- them no longer need to be open to phones at all.
revoke execute on function storeflow_private.sync_laundry_packing_stage(text, text, jsonb, text, text, text, text, text) from public, anon, authenticated;
revoke execute on function storeflow_private.sync_laundry_pickup(text, jsonb, text, text, text, text, text) from public, anon, authenticated;
revoke execute on function storeflow_private.sync_laundry_run_details(text, jsonb, text, text, text) from public, anon, authenticated;

-- 4. Issues and photos ----------------------------------------------------------
-- Both resolve the caller here. The photo door is only reached through the
-- laundry-order-photos function, which checks the owner's sign-in itself
-- before it calls with the service role.

create or replace function storeflow_private.laundry_evidence_context(p_access_code text, p_token text, p_device_key text)
returns table(store_id uuid, actor_id text, actor_name text, is_owner boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare v record;
begin
  if p_token is not null then
    select * into v from public.staff_session_check(p_token, p_device_key);
    if v.o_error is not null or not coalesce(public.staff_works_laundry(v.o_worker), false)
      or (v.o_store).business_type is distinct from 'laundry'
      or coalesce((v.o_store).subscription_status, 'active') <> 'active' then return; end if;
    return query select (v.o_store).id, v.o_worker->>'id', v.o_worker->>'name', false;
  elsif nullif(btrim(p_access_code), '') is not null then
    return query select s.id, 'owner'::text, 'Owner'::text, true from public.stores s
      where upper(s.access_code) = upper(btrim(p_access_code)) and s.business_type = 'laundry'
        and coalesce(s.subscription_status, 'active') = 'active'
        and storeflow_private.caller_runs_store(s.id)
      limit 1;
  end if;
end;
$$;

-- 5. Public storefront: no access code out -------------------------------------

create or replace function public.get_public_storefront(p_key text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_store public.stores%rowtype;
  v_key text := trim(coalesce(p_key, ''));
  v_upper text;
  v_no_sf text;
  v_products jsonb;
  v_offerings jsonb;
  v_profile jsonb;
  v_marketplace jsonb;
  v_template jsonb;
  v_public_data jsonb;
begin
  if v_key = '' then return null; end if;

  v_key := regexp_replace(v_key, '[?#].*$', '');
  v_key := regexp_replace(v_key, '/+$', '');
  if v_key ~* '^https?://' then
    v_key := regexp_replace(v_key, '^https?://[^/]+/(?:s|store)/', '', 'i');
    v_key := split_part(v_key, '/', 1);
  end if;
  v_upper := upper(v_key);
  v_no_sf := regexp_replace(v_upper, '^SF-', '');

  perform public.check_rate_limit('get_public_storefront', lower(v_key), 180, 600);

  begin
    select s.* into v_store from public.stores s where s.id = v_key::uuid limit 1;
  exception when invalid_text_representation then
    v_store.id := null;
  end;

  -- Links printed before this change can carry the access code, so it is
  -- still accepted as a way in. It is never sent back.
  if v_store.id is null then
    select s.* into v_store
    from public.stores s
    where s.store_id in (v_key, v_upper, 'SF-' || v_no_sf)
       or s.access_code in (v_key, v_upper, v_no_sf)
    limit 1;
  end if;

  if v_store.id is null then
    select s.* into v_store
    from public.stores s
    where upper(coalesce(s.store_id, '')) in (v_upper, 'SF-' || v_no_sf)
       or upper(coalesce(s.access_code, '')) in (v_upper, v_no_sf)
       or upper(coalesce(s.data->>'storeId', '')) = v_upper
       or upper(coalesce(s.data->>'accessCode', '')) in (v_upper, v_no_sf)
       or upper(coalesce(s.data->'profile'->>'uniqueCode', '')) = v_upper
       or lower(coalesce(s.qr_code, '')) = lower(p_key)
    limit 1;
  end if;

  if v_store.id is null then return null; end if;

  select coalesce(jsonb_agg(
    item - 'costPrice' - 'cost_price' - 'wholesalePrice' - 'wholesale_price'
         - 'total_profit' - 'totalProfit' - 'priceHistory' - 'initialQuantity'
  ), '[]'::jsonb) into v_products
  from jsonb_array_elements(coalesce(v_store.data->'products', '[]'::jsonb)) item
  where coalesce((item->>'discontinued')::boolean, false) is false;

  select coalesce(jsonb_agg(offering order by ord), '[]'::jsonb) into v_offerings
  from jsonb_array_elements(coalesce(v_store.data->'businessTemplate'->'offerings', '[]'::jsonb))
       with ordinality x(offering, ord)
  where coalesce((offering->>'enabled')::boolean, true)
    and coalesce((offering->>'active')::boolean, true)
    and not coalesce((offering->>'discontinued')::boolean, false)
    and coalesce(lower(offering->>'status'), 'active') not in ('inactive','disabled','hidden','discontinued');

  v_profile := jsonb_build_object(
    'phone', coalesce(v_store.data->'profile'->>'phone', v_store.phone, ''),
    'email', coalesce(v_store.data->'profile'->>'email', v_store.email, ''),
    'location', coalesce(v_store.data->'profile'->>'location', v_store.address, ''),
    'logoStyle', v_store.data->'profile'->>'logoStyle'
  );

  v_marketplace := jsonb_build_object(
    'description', v_store.data->'marketplaceSettings'->>'description',
    'coverImage', v_store.data->'marketplaceSettings'->>'coverImage',
    'pricingMode', coalesce(v_store.data->'marketplaceSettings'->>'pricingMode', 'retail'),
    'onlineOrdersEnabled', coalesce((v_store.data->'marketplaceSettings'->>'onlineOrdersEnabled')::boolean, true),
    'temporarilyHidden', coalesce((v_store.data->'marketplaceSettings'->>'temporarilyHidden')::boolean, false),
    'storeOpen', coalesce((v_store.data->'marketplaceSettings'->>'storeOpen')::boolean, true),
    'pickupEnabled', coalesce((v_store.data->'marketplaceSettings'->>'pickupEnabled')::boolean, true),
    'deliveryEnabled', coalesce((v_store.data->'marketplaceSettings'->>'deliveryEnabled')::boolean, true),
    'deliveryFee', coalesce((v_store.data->'marketplaceSettings'->>'deliveryFee')::numeric, 0),
    'freeDeliveryThreshold', coalesce((v_store.data->'marketplaceSettings'->>'freeDeliveryThreshold')::numeric, 0),
    'deliveryMinOrder', coalesce((v_store.data->'marketplaceSettings'->>'deliveryMinOrder')::numeric, 0),
    'openingTime', v_store.data->'marketplaceSettings'->>'openingTime',
    'closingTime', v_store.data->'marketplaceSettings'->>'closingTime',
    'businessDays', coalesce(v_store.data->'marketplaceSettings'->'businessDays', '[]'::jsonb)
  );

  v_template := jsonb_build_object(
    'type', coalesce(v_store.data->'businessTemplate'->>'type', v_store.data->>'storeType', v_store.business_type, 'other'),
    'modes', coalesce(v_store.data->'businessTemplate'->'modes', '[]'::jsonb),
    'labels', coalesce(v_store.data->'businessTemplate'->'labels', '{}'::jsonb),
    'customerFeatures', coalesce(v_store.data->'businessTemplate'->'customerFeatures', '{}'::jsonb),
    'customerExperience', coalesce(v_store.data->'businessTemplate'->'customerExperience', '{}'::jsonb),
    'workflow', coalesce(v_store.data->'businessTemplate'->'workflow', '[]'::jsonb),
    'offerings', v_offerings
  );

  v_public_data := jsonb_build_object(
    'storeName', coalesce(v_store.data->>'storeName', v_store.business_name, 'Store'),
    'storeId', coalesce(v_store.data->>'storeId', v_store.store_id),
    'storeType', coalesce(v_store.data->>'storeType', v_store.data->>'businessType', v_store.business_type, 'other'),
    'businessType', coalesce(v_store.data->>'businessType', v_store.data->>'storeType', v_store.business_type, 'other'),
    'products', v_products,
    'profile', v_profile,
    'marketplaceSettings', v_marketplace,
    'businessTemplate', v_template,
    'laundryPricing', coalesce(v_store.data->'laundryPricing', v_store.data->'businessTemplate'->'laundryPricing', '{}'::jsonb)
  );

  return jsonb_build_object(
    'id', v_store.id,
    'store_id', v_store.store_id,
    'business_name', v_store.business_name,
    'currency', v_store.currency,
    'country', v_store.country,
    'state', v_store.state,
    'city', v_store.city,
    'address', v_store.address,
    'phone', v_store.phone,
    'email', v_store.email,
    'logo', v_store.logo,
    'subscription_status', v_store.subscription_status,
    'qr_code', v_store.qr_code,
    'data', v_public_data
  );
end;
$$;

create or replace function public.list_public_storefronts(p_limit integer default 100, p_offset integer default 0, p_query text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 100);
  v_offset integer := least(greatest(coalesce(p_offset, 0), 0), 10000);
  v_query text := nullif(trim(coalesce(p_query, '')), '');
  v_result jsonb;
begin
  if v_query is not null and length(v_query) > 120 then
    raise exception 'Search query is too long' using errcode = '22023';
  end if;

  perform public.check_rate_limit('list_public_storefronts', 'listing', 120, 600);

  select coalesce(jsonb_agg(rec order by business_name, id), '[]'::jsonb)
  into v_result
  from (
    select
      s.id,
      s.business_name,
      jsonb_build_object(
        'id', s.id,
        'store_id', s.store_id,
        'business_name', s.business_name,
        'currency', s.currency,
        'country', s.country,
        'state', s.state,
        'city', s.city,
        'address', s.address,
        'phone', s.phone,
        'email', s.email,
        'logo', s.logo,
        'subscription_status', s.subscription_status,
        'qr_code', s.qr_code,
        'data', jsonb_build_object(
          'storeName', coalesce(s.data->>'storeName', s.business_name, 'Store'),
          'storeId', coalesce(s.data->>'storeId', s.store_id),
          'storeType', coalesce(s.data->>'storeType', s.data->>'businessType', s.business_type, 'other'),
          'businessType', coalesce(s.data->>'businessType', s.data->>'storeType', s.business_type, 'other'),
          'products', (
            select coalesce(jsonb_agg(
              item - 'costPrice' - 'cost_price' - 'wholesalePrice' - 'wholesale_price'
                   - 'total_profit' - 'totalProfit' - 'priceHistory' - 'initialQuantity'
            ), '[]'::jsonb)
            from jsonb_array_elements(coalesce(s.data->'products', '[]'::jsonb)) item
            where coalesce((item->>'discontinued')::boolean, false) is false
          ),
          'profile', jsonb_build_object(
            'phone', coalesce(s.data->'profile'->>'phone', s.phone, ''),
            'email', coalesce(s.data->'profile'->>'email', s.email, ''),
            'location', coalesce(s.data->'profile'->>'location', s.address, ''),
            'logoStyle', s.data->'profile'->>'logoStyle',
            'uniqueCode', s.data->'profile'->>'uniqueCode'
          ),
          'marketplaceSettings', (
            coalesce(s.data->'marketplaceSettings', '{}'::jsonb) - 'coverImage'
          ),
          'businessTemplate', jsonb_build_object(
            'type', coalesce(s.data->'businessTemplate'->>'type', s.data->>'storeType', s.business_type, 'other'),
            'modes', coalesce(s.data->'businessTemplate'->'modes', '[]'::jsonb),
            'labels', coalesce(s.data->'businessTemplate'->'labels', '{}'::jsonb),
            'customerFeatures', coalesce(s.data->'businessTemplate'->'customerFeatures', '{}'::jsonb),
            'customerExperience', coalesce(s.data->'businessTemplate'->'customerExperience', '{}'::jsonb)
          )
        )
      ) as rec
    from public.stores s
    where lower(coalesce(s.subscription_status, 'active')) not in ('inactive', 'cancelled')
      and lower(coalesce(s.data->'marketplaceSettings'->>'temporarilyHidden', 'false')) <> 'true'
      and (
        v_query is null
        or s.business_name ilike '%' || v_query || '%'
        or s.store_id ilike '%' || v_query || '%'
      )
    order by s.business_name, s.id
    limit v_limit
    offset v_offset
  ) candidate;

  return v_result;
end;
$$;
