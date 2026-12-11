-- Closes four settings that were left open.

-- 1. A profile can only be made for the person signed in, not for any email.
--    The app makes the profile right after sign-up or at first sign-in, both
--    with the new account's own session.
drop policy if exists "Allow public profile inserts on signup" on public.profiles;
drop policy if exists "Profiles INSERT own" on public.profiles;
create policy "Profiles INSERT own" on public.profiles
  for insert to authenticated with check (auth_user_id = (select auth.uid()));

-- 2. What a product cost the shop is no longer readable by every signed-in
--    account. Visitors already could not read it. total_profit stays readable:
--    commit_store_snapshot runs as the owner and reads it when it saves a sale.
revoke select on public.products from authenticated;
do $$
begin
  execute (
    select format('grant select (%s) on public.products to authenticated', string_agg(quote_ident(column_name), ', '))
    from information_schema.columns
    where table_schema = 'public' and table_name = 'products' and column_name <> 'cost_price'
  );
end $$;

-- 3. The open notification insert is removed. Its check could never pass, so
--    nothing has used it since August; leaving it invites someone to "fix" it
--    into a door anyone can post through.
drop policy if exists "Allow scoped public INSERT on notifications" on public.notifications;

-- 4. Scanned receipts are private. The bucket is empty and the app does not use it.
update storage.buckets set public = false where id = 'receipts';
