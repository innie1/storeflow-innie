create or replace function storeflow_private.laundry_issues_rpc(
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
