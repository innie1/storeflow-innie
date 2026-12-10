-- Keep internal issues and garment evidence out of public order payloads.
create schema if not exists storeflow_private;
revoke all on schema storeflow_private from public;
grant usage on schema storeflow_private to anon, authenticated, service_role;

create table storeflow_private.laundry_issues (
  store_id uuid not null references public.stores(id) on delete cascade,
  order_id uuid not null references public.orders(id) on delete cascade,
  id text not null,
  details jsonb not null,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (store_id, id)
);
create index laundry_issues_updated on storeflow_private.laundry_issues (store_id, updated_at, id);
create index laundry_issues_order on storeflow_private.laundry_issues (order_id);
alter table storeflow_private.laundry_issues enable row level security;

create table storeflow_private.laundry_order_photos (
  order_id uuid not null references public.orders(id) on delete cascade,
  id text not null,
  purpose text not null check (purpose in ('intake', 'issue', 'delivery')),
  taken_at timestamptz not null,
  uploader_id text,
  state text not null check (state in ('pending', 'ready', 'deleted')),
  primary key (order_id, id)
);
alter table storeflow_private.laundry_order_photos enable row level security;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('laundry-order-evidence', 'laundry-order-evidence', false, 786432, array['image/jpeg']);

create function storeflow_private.laundry_evidence_context(
  p_access_code text, p_token text, p_device_key text
) returns table (store_id uuid, actor_id text, actor_name text, is_owner boolean)
language plpgsql security definer set search_path = '' as $$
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
        and coalesce(s.subscription_status, 'active') = 'active' limit 1;
  end if;
end;
$$;
revoke all on function storeflow_private.laundry_evidence_context(text, text, text) from public;

create function storeflow_private.laundry_issues_rpc(
  p_action text, p_payload jsonb, p_access_code text, p_token text, p_device_key text
) returns jsonb language plpgsql security definer set search_path = '' as $$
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
  elsif p_action in ('assign', 'resolve') and ctx.is_owner then
    select * into v_issue from storeflow_private.laundry_issues i
      where i.store_id = ctx.store_id and i.id = v_id for update;
    if not found then return jsonb_build_object('ok', false, 'error', 'issue_waiting'); end if;
    if v_issue.details->>'resolvedAt' is null then
      if p_action = 'resolve' then
        if v_resolution is null or length(v_resolution) > 1000 then
          return jsonb_build_object('ok', false, 'error', 'invalid_issue');
        end if;
        v_data := v_issue.details || jsonb_build_object('resolution', v_resolution, 'resolvedAt', clock_timestamp(), 'resolvedBy', ctx.actor_name);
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
        v_data := (v_issue.details - array['assigneeId','assigneeName','followUp'])
          || jsonb_strip_nulls(jsonb_build_object('assigneeId', v_assignee, 'assigneeName', v_name,
            'followUp', nullif(p_payload->>'followUp', '')::date));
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
$$;
revoke all on function storeflow_private.laundry_issues_rpc(text,jsonb,text,text,text) from public;
grant execute on function storeflow_private.laundry_issues_rpc(text,jsonb,text,text,text) to anon, authenticated;

create function public.laundry_issues_rpc(
  p_action text, p_payload jsonb, p_access_code text default null, p_token text default null, p_device_key text default null
) returns jsonb language sql security invoker set search_path = '' as $$
  select storeflow_private.laundry_issues_rpc(p_action,p_payload,p_access_code,p_token,p_device_key);
$$;
revoke all on function public.laundry_issues_rpc(text,jsonb,text,text,text) from public;
grant execute on function public.laundry_issues_rpc(text,jsonb,text,text,text) to anon, authenticated;

create function storeflow_private.laundry_photo_access(
  p_action text, p_payload jsonb, p_access_code text, p_token text, p_device_key text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  ctx record;
  v_order uuid;
  v_id text := p_payload->>'id';
  v_purpose text := p_payload->>'purpose';
  v_photo storeflow_private.laundry_order_photos%rowtype;
  v_path text;
  v_rows jsonb;
begin
  select * into ctx from storeflow_private.laundry_evidence_context(p_access_code, p_token, p_device_key);
  if ctx.store_id is null then return jsonb_build_object('ok', false, 'error', 'not_allowed'); end if;
  select o.id into v_order from public.orders o where o.store_id = ctx.store_id and o.client_ref = p_payload->>'clientRef'
    and o.business_type = 'laundry' and o.order_kind = 'service' limit 1 for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'order_waiting'); end if;
  if p_action = 'list' then
    select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'purpose', p.purpose, 'takenAt', p.taken_at,
      'path', case when p.state = 'ready' then ctx.store_id::text || '/' || v_order::text || '/' || p.id || '.jpg' end,
      'deleted', p.state = 'deleted', 'canDelete', ctx.is_owner or p.uploader_id = ctx.actor_id) order by p.taken_at), '[]'::jsonb) into v_rows
    from storeflow_private.laundry_order_photos p where p.order_id = v_order and p.state in ('ready', 'deleted');
    return jsonb_build_object('ok', true, 'photos', v_rows);
  end if;
  if v_id is null or v_id !~ '^[a-zA-Z0-9_-]{1,80}$' then return jsonb_build_object('ok', false, 'error', 'invalid_photo'); end if;
  v_path := ctx.store_id::text || '/' || v_order::text || '/' || v_id || '.jpg';
  select * into v_photo from storeflow_private.laundry_order_photos where order_id = v_order and id = v_id;
  if p_action = 'reserve' then
    if v_photo.state is not null then
      if v_photo.state = 'deleted' then return jsonb_build_object('ok', false, 'error', 'deleted'); end if;
      if not ctx.is_owner and v_photo.uploader_id is distinct from ctx.actor_id then
        return jsonb_build_object('ok', false, 'error', 'not_allowed');
      end if;
      return jsonb_build_object('ok', true, 'path', v_path, 'ready', v_photo.state = 'ready');
    end if;
    if coalesce(v_purpose, '') not in ('intake','issue','delivery') then return jsonb_build_object('ok', false, 'error', 'invalid_photo'); end if;
    if (select count(*) from storeflow_private.laundry_order_photos where order_id = v_order and purpose = v_purpose and state <> 'deleted')
      >= (case when v_purpose = 'issue' then 24 else 4 end) then
      return jsonb_build_object('ok', false, 'error', 'photo_limit');
    end if;
    insert into storeflow_private.laundry_order_photos
      values (v_order, v_id, v_purpose, least(coalesce((p_payload->>'takenAt')::timestamptz, clock_timestamp()), clock_timestamp()), ctx.actor_id, 'pending');
    return jsonb_build_object('ok', true, 'path', v_path, 'ready', false);
  elsif p_action in ('complete', 'delete') then
    if v_photo.state is null then return jsonb_build_object('ok', false, 'error', 'unknown_photo'); end if;
    if not ctx.is_owner and v_photo.uploader_id is distinct from ctx.actor_id then
      return jsonb_build_object('ok', false, 'error', 'not_allowed');
    end if;
    if p_action = 'complete' and v_photo.state = 'deleted' then
      return jsonb_build_object('ok', false, 'error', 'deleted');
    end if;
    update storeflow_private.laundry_order_photos set state = case when p_action = 'delete' then 'deleted' else 'ready' end
      where order_id = v_order and id = v_id;
    return jsonb_build_object('ok', true, 'path', v_path);
  end if;
  return jsonb_build_object('ok', false, 'error', 'invalid_action');
end;
$$;
revoke all on function storeflow_private.laundry_photo_access(text,jsonb,text,text,text) from public;
grant execute on function storeflow_private.laundry_photo_access(text,jsonb,text,text,text) to service_role;

create function public.laundry_photo_access(
  p_action text, p_payload jsonb, p_access_code text default null, p_token text default null, p_device_key text default null
) returns jsonb language sql security invoker set search_path = '' as $$
  select storeflow_private.laundry_photo_access(p_action,p_payload,p_access_code,p_token,p_device_key);
$$;
revoke all on function public.laundry_photo_access(text,jsonb,text,text,text) from public, anon, authenticated;
grant execute on function public.laundry_photo_access(text,jsonb,text,text,text) to service_role;
