-- Sail 6.1.0: the devices signed in to an account, and which device uploaded each cloud save version.
--
-- Not applied to production yet. Apply to a Supabase branch first; the launcher and the storage Worker
-- both keep working when this migration is missing (no devices list, no device names in the conflict dialog).

-- One row per Sail install signed in to the account. device_key is a hash the launcher makes from its
-- own random install id, so it identifies nothing outside Sail.
create table if not exists public.sail_devices (
  user_id uuid not null references auth.users(id) on delete cascade,
  device_key text not null check (device_key ~ '^[a-f0-9]{32}$'),
  name text not null check (char_length(name) between 1 and 64),
  platform text not null default '' check (platform in ('', 'windows', 'linux', 'macos')),
  app_version text not null default '' check (char_length(app_version) <= 32),
  created_at timestamptz not null default timezone('utc', now()),
  last_seen_at timestamptz not null default timezone('utc', now()),
  primary key (user_id, device_key)
);

alter table public.sail_devices enable row level security;

-- People see and forget only their own devices. Nobody writes rows directly: sail_touch_device does.
drop policy if exists sail_devices_select_own on public.sail_devices;
create policy sail_devices_select_own on public.sail_devices
  for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists sail_devices_delete_own on public.sail_devices;
create policy sail_devices_delete_own on public.sail_devices
  for delete to authenticated using (user_id = (select auth.uid()));

revoke all on public.sail_devices from anon, authenticated;
grant select, delete on public.sail_devices to authenticated;

-- Records (or refreshes) the calling device. Keeps the 25 most recently seen devices per account.
create or replace function public.sail_touch_device(
  p_device_key text,
  p_name text,
  p_platform text,
  p_app_version text
)
returns public.sail_devices
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_name text := left(btrim(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', '', 'g')), 64);
  v_row public.sail_devices;
begin
  if v_user is null then
    raise exception 'NOT_SIGNED_IN';
  end if;
  if coalesce(p_device_key, '') !~ '^[a-f0-9]{32}$' then
    raise exception 'INVALID_DEVICE_KEY';
  end if;
  if v_name = '' then
    v_name := 'Sail device';
  end if;

  insert into public.sail_devices (user_id, device_key, name, platform, app_version)
  values (
    v_user,
    p_device_key,
    v_name,
    case when p_platform in ('windows', 'linux', 'macos') then p_platform else '' end,
    left(coalesce(p_app_version, ''), 32)
  )
  on conflict (user_id, device_key) do update
    set name = excluded.name,
        platform = excluded.platform,
        app_version = excluded.app_version,
        last_seen_at = timezone('utc', now())
  returning * into v_row;

  delete from public.sail_devices
  where user_id = v_user
    and device_key in (
      select device_key from public.sail_devices
      where user_id = v_user
      order by last_seen_at desc
      offset 25
    );

  return v_row;
end;
$$;

revoke all on function public.sail_touch_device(text, text, text, text) from public, anon;
grant execute on function public.sail_touch_device(text, text, text, text) to authenticated;

-- Which device uploaded each cloud version. Written by the storage Worker (service role) after an upload
-- commits; null for versions uploaded before 6.1.0.
alter table public.sync_artifact_objects
  add column if not exists device_key text
    check (device_key is null or device_key ~ '^[a-f0-9]{32}$'),
  add column if not exists device_name text
    check (device_name is null or char_length(device_name) between 1 and 64);
