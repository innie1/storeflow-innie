-- The shop's bell gets a "New order" alert when a customer orders online.
-- The customer's phone used to write this alert itself, through a policy whose
-- check could never pass, so no alert has arrived since August. The alert is
-- now made here, where the order is saved. Orders the shop enters itself carry
-- a client_ref and get no alert.

create or replace function public.notify_new_order()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.client_ref is null and new.store_id is not null then
    insert into public.notifications (store_id, title, message, type, is_read)
    values (new.store_id, 'New Order',
      coalesce(nullif(btrim(new.customer_name), ''), 'A customer') || ' placed order #' || coalesce(new.order_number, left(new.id::text, 8)) || '.',
      'new_order', false);
  end if;
  return null;
end;
$$;

revoke all on function public.notify_new_order() from public, anon, authenticated;

drop trigger if exists trg_notify_new_order on public.orders;
create trigger trg_notify_new_order
after insert on public.orders
for each row execute function public.notify_new_order();
