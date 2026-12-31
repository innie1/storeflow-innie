-- Owner phone alerts (Settings > Notifications > Phone alerts).
--
-- Each alert is off until the owner turns it on; the switches live in the
-- shop's record at data.managerSettings.phoneAlerts. While every switch is off
-- these triggers return at once and call nothing, so a shop that never turns
-- one on sees no change. New order alerts are untouched (send-order-push).
--
-- The calls go to the notify-owner function with the same Vault secret the
-- order triggers already use for send-order-push.

-- The newest n records of a list.
create or replace function public.phone_alert_tail(list jsonb, n int) returns jsonb
language sql immutable set search_path = public as $$
  select coalesce(jsonb_agg(e order by o), '[]'::jsonb) from (
    select e, o from jsonb_array_elements(case when jsonb_typeof(list) = 'array' then list else '[]'::jsonb end) with ordinality x(e, o)
    order by o desc limit n) t
$$;

-- The small part of a shop's record the alerts are worked out from.
create or replace function public.phone_alert_view(d jsonb) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object(
    'sales', (select coalesce(jsonb_agg(e || jsonb_build_object('customerName',
        (select p->>'customerName' from jsonb_array_elements(case when jsonb_typeof(d->'pendingPayments') = 'array' then d->'pendingPayments' else '[]'::jsonb end) p
          where p->>'id' = e->>'pendingPaymentId' limit 1))), '[]'::jsonb)
      from jsonb_array_elements(public.phone_alert_tail(d->'sales', 40)) e),
    'expenses', public.phone_alert_tail(d->'expenses', 20),
    'staffExpenseRequests', public.phone_alert_tail(d->'staffExpenseRequests', 20),
    'shifts', public.phone_alert_tail(d->'shifts', 20),
    'stockCountAudits', public.phone_alert_tail(d->'stockCountAudits', 40),
    'undone', (select coalesce(jsonb_agg(u || jsonb_build_object('customerName', p->>'customerName')), '[]'::jsonb)
      from jsonb_array_elements(case when jsonb_typeof(d->'pendingPayments') = 'array' then d->'pendingPayments' else '[]'::jsonb end) p,
           jsonb_array_elements(case when jsonb_typeof(p->'undonePayments') = 'array' then p->'undonePayments' else '[]'::jsonb end) u
      where u->>'undoneAt' >= to_char((now() - interval '1 day') at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS')),
    'products', (select coalesce(jsonb_agg(jsonb_build_object('id', e->'id', 'name', e->'name', 'quantity', e->'quantity', 'reorderLevel', e->'reorderLevel')), '[]'::jsonb)
      from jsonb_array_elements(case when jsonb_typeof(d->'products') = 'array' then d->'products' else '[]'::jsonb end) e
      where e->'isService' is distinct from 'true'::jsonb and e->'discontinued' is distinct from 'true'::jsonb),
    'supplies', (select coalesce(jsonb_agg(jsonb_build_object('id', e->'id', 'name', e->'name', 'lowSince', e->'lowSince', 'lowReportedBy', e->'lowReportedBy')), '[]'::jsonb)
      from jsonb_array_elements(case when jsonb_typeof(d->'supplies') = 'array' then d->'supplies' else '[]'::jsonb end) e),
    'minStock', d->'managerSettings'->'minStockThreshold')
$$;

create or replace function public.phone_alert_post(body jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare v_secret text;
begin
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'storeflow_order_push_internal' limit 1;
  if v_secret is null then return; end if;
  perform net.http_post(
    url := 'https://jawfalghkftldvkopuaw.supabase.co/functions/v1/notify-owner',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-storeflow-internal-secret', v_secret),
    body := body);
end $$;
revoke all on function public.phone_alert_post(jsonb) from public, anon, authenticated;

-- Payments, undos, stock, expenses and shifts: all land in the shop's record.
create or replace function public.phone_alert_on_store_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare a jsonb := new.data->'managerSettings'->'phoneAlerts';
begin
  if jsonb_typeof(a) is distinct from 'object' or not exists (
    select 1 from jsonb_each(a) where value = 'true'::jsonb
      and key in ('paymentIn', 'paymentUndo', 'stockLoss', 'stockExpenses', 'staff')) then return null; end if;
  if new.data is not distinct from old.data then return null; end if;
  perform public.phone_alert_post(jsonb_build_object('event', 'store_change', 'store_id', new.id,
    'before', public.phone_alert_view(old.data), 'after', public.phone_alert_view(new.data)));
  return null;
exception when others then
  raise warning 'phone_alert_on_store_change: %', sqlerrm;
  return null;
end $$;

drop trigger if exists trg_phone_alert_store on public.stores;
create trigger trg_phone_alert_store after update of data on public.stores
  for each row execute function public.phone_alert_on_store_change();

-- Clothes ready and handed out: a laundry job's stage on its order.
create or replace function public.phone_alert_on_job_stage() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.workflow_stage is not distinct from old.workflow_stage or new.workflow_stage not in ('ready', 'collected') then return null; end if;
  if not exists (select 1 from public.stores s where s.id = new.store_id
    and s.data->'managerSettings'->'phoneAlerts'->'jobs' = 'true'::jsonb) then return null; end if;
  perform public.phone_alert_post(jsonb_build_object('event', 'job', 'store_id', new.store_id, 'order_id', new.id));
  return null;
exception when others then
  raise warning 'phone_alert_on_job_stage: %', sqlerrm;
  return null;
end $$;

drop trigger if exists trg_phone_alert_job on public.orders;
create trigger trg_phone_alert_job after update of workflow_stage on public.orders
  for each row execute function public.phone_alert_on_job_stage();

-- The daily summary, 7:30 PM Lagos (18:30 UTC). Only shops with it on get one.
select cron.unschedule(jobid) from cron.job where jobname = 'phone-alert-daily-summary';
select cron.schedule('phone-alert-daily-summary', '30 18 * * *',
  $$select public.phone_alert_post('{"event":"daily_summary"}'::jsonb)$$);
