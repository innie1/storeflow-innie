-- Keep merchant order retries on the existing atomic creation path.
create function public.merchant_commit_flow_order(
  p_request_id uuid, p_store_id uuid, p_customer_name text, p_customer_phone text,
  p_items jsonb, p_notes text, p_business_type text, p_order_kind text, p_details jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_key text := 'flow-request:' || p_request_id::text;
  v_existing jsonb;
  v_created jsonb;
begin
  if auth.uid() is null or p_store_id is null or not public.is_store_member(p_store_id) then
    raise exception 'Not authorized for this store' using errcode = '42501';
  end if;
  if p_request_id is null then raise exception 'Order request ID is required'; end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_store_id::text || ':' || v_key, 0));
  select pg_catalog.to_jsonb(o) || pg_catalog.jsonb_build_object('order_items',
    coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(i) order by i.id)
              from public.order_items i where i.order_id = o.id), '[]'::jsonb))
    into v_existing
  from public.orders o
  where o.store_id = p_store_id and o.service_metadata->>'flow_request_id' = p_request_id::text;
  if v_existing is not null then return v_existing; end if;

  v_created := public.merchant_create_flow_message_order(p_store_id, p_customer_name, p_customer_phone,
    p_items, null, p_notes, p_business_type, p_order_kind,
    coalesce(p_details, '{}'::jsonb) || pg_catalog.jsonb_build_object('flow_request_id', p_request_id));
  return v_created;
end;
$function$;
revoke all on function public.merchant_commit_flow_order(uuid,uuid,text,text,jsonb,text,text,text,jsonb) from public, anon;
grant execute on function public.merchant_commit_flow_order(uuid,uuid,text,text,jsonb,text,text,text,jsonb) to authenticated;

create unique index if not exists orders_flow_request_id
  on public.orders (store_id, (service_metadata->>'flow_request_id'))
  where service_metadata ? 'flow_request_id';

create table public.order_reminder_deliveries (
  order_id uuid references public.orders(id) on delete cascade,
  stage text check (stage in ('stale', 'approaching', 'passed')),
  subscription_id uuid not null,
  primary key (order_id, stage, subscription_id)
);
alter table public.order_reminder_deliveries enable row level security;
revoke all on table public.order_reminder_deliveries from public, anon, authenticated;
grant select, insert on table public.order_reminder_deliveries to service_role;
