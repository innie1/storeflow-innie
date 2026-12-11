-- Staff PINs stop being kept as plain text, and a run of wrong guesses can no
-- longer lock every worker out.
--
-- 1. A worker's PIN is stored as a one-way hash (pinHash) in the shop's data.
--    Any plain PIN that reaches the cloud, from this app or an older copy of
--    it, is turned into its hash on the way in, and the plain one is blanked.
--    The app computes the same hash on the phone, so the owner's phone can
--    still check a PIN with no signal. A 4-digit hash can still be guessed by
--    anyone who can read the whole shop's data, so the pause below matters more.
-- 2. Sign-in checks the hash, and still accepts a plain PIN while older data
--    is being converted.
-- 3. The pause after wrong PINs now counts per network address and per phone.
--    The shop-wide pause stays as a last guard but needs many more wrong tries,
--    so one person guessing can no longer stop every worker signing in.

create or replace function storeflow_private.staff_pin_hash(p_salt text, p_pin text)
returns text
language sql
immutable
set search_path = ''
as $$
  select 'v1$' || encode(extensions.digest('storeflow-staff-pin:' || coalesce(p_salt, '') || ':' || btrim(coalesce(p_pin, '')), 'sha256'), 'hex');
$$;

revoke all on function storeflow_private.staff_pin_hash(text, text) from public, anon, authenticated;

-- What a shop's PINs are salted with: its permanent Store ID (the app's
-- data.storeId), or the access code for the rare shop without one.
create or replace function storeflow_private.staff_pin_salt(p_store public.stores)
returns text
language sql
stable
set search_path = ''
as $$
  select coalesce(nullif(btrim(p_store.data->>'storeId'), ''), nullif(btrim(p_store.store_id), ''), p_store.access_code, '');
$$;

revoke all on function storeflow_private.staff_pin_salt(public.stores) from public, anon, authenticated;

-- 1. Hash any plain PIN on its way into the cloud ---------------------------------

create or replace function public.hash_staff_pins()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_salt text;
begin
  if new.data is null or jsonb_typeof(new.data->'staffMembers') is distinct from 'array' then
    return new;
  end if;
  if not exists (
    select 1 from jsonb_array_elements(new.data->'staffMembers') m
    where nullif(btrim(coalesce(m->>'pin', '')), '') is not null
  ) then
    return new;
  end if;
  v_salt := storeflow_private.staff_pin_salt(new);
  new.data := jsonb_set(new.data, '{staffMembers}', (
    select coalesce(jsonb_agg(
      case when nullif(btrim(coalesce(m->>'pin', '')), '') is not null
        then m || jsonb_build_object('pin', '', 'pinHash', storeflow_private.staff_pin_hash(v_salt, m->>'pin'))
        else m end
      order by n), '[]'::jsonb)
    from jsonb_array_elements(new.data->'staffMembers') with ordinality as x(m, n)
  ), true);
  return new;
end;
$$;

revoke all on function public.hash_staff_pins() from public, anon, authenticated;

drop trigger if exists trg_hash_staff_pins on public.stores;
create trigger trg_hash_staff_pins
before insert or update of data on public.stores
for each row execute function public.hash_staff_pins();

-- Convert the PINs already in the cloud.
update public.stores s
set data = s.data
where jsonb_typeof(s.data->'staffMembers') = 'array'
  and exists (
    select 1 from jsonb_array_elements(s.data->'staffMembers') m
    where nullif(btrim(coalesce(m->>'pin', '')), '') is not null
  );

-- 2. Sign-in checks the hash ------------------------------------------------------

create or replace function public.staff_join_matches(p_store public.stores, p_pin text)
returns table(staff_id text, staff_name text, staff_role text)
language sql
stable
security definer
set search_path = 'public'
as $$
  select m->>'id', m->>'name', m->>'role'
  from jsonb_array_elements(case when jsonb_typeof(p_store.data->'staffMembers') = 'array'
                                 then p_store.data->'staffMembers' else '[]'::jsonb end) m
  where coalesce(m->>'role', '') <> 'owner'
    and coalesce(m->>'id', '') <> ''
    and nullif(trim(coalesce(p_pin, '')), '') is not null
    and (
      m->>'pinHash' = storeflow_private.staff_pin_hash(storeflow_private.staff_pin_salt(p_store), p_pin)
      or (nullif(m->>'pin', '') is not null and m->>'pin' = trim(p_pin))
    );
$$;

-- 3. Pauses that one guesser cannot use against everyone ---------------------------

create or replace function storeflow_private.request_ip_hash()
returns text
language sql
stable
set search_path = ''
as $$
  select nullif(encode(extensions.digest(
    btrim(split_part(coalesce(
      nullif(current_setting('request.headers', true), '')::json->>'x-forwarded-for',
      nullif(current_setting('request.headers', true), '')::json->>'cf-connecting-ip',
      ''), ',', 1)), 'sha256'), 'hex'),
    encode(extensions.digest('', 'sha256'), 'hex'));
$$;

revoke all on function storeflow_private.request_ip_hash() from public, anon, authenticated;

alter table public.staff_join_attempts add column if not exists ip_hash text;
alter table public.staff_join_attempts alter column ip_hash set default storeflow_private.request_ip_hash();
create index if not exists staff_join_attempts_ip_recent on public.staff_join_attempts (ip_hash, at) where kind = 'pin' and not ok;

create or replace function public.staff_join_paused(p_store_id uuid, p_key_hash text)
returns boolean
language sql
stable
security definer
set search_path = 'public'
as $$
  select
    -- From one network address, against any shop.
    coalesce((select count(*) from public.staff_join_attempts
      where ip_hash = storeflow_private.request_ip_hash() and kind = 'pin' and not ok
        and at > now() - interval '1 hour') >= 8, false)
    -- From one phone.
    or (select count(*) from public.staff_join_attempts
        where device_key_hash = p_key_hash and kind = 'pin' and not ok and at > now() - interval '1 hour') >= 5
    -- The whole shop, only after a great many wrong tries from many places.
    or (select count(*) from public.staff_join_attempts
        where store_id = p_store_id and kind = 'pin' and not ok and at > now() - interval '1 hour') >= 60;
$$;
