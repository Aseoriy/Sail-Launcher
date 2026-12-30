-- Problem reports sent from the launcher (Settings -> System -> Report a problem).
-- Nobody but the service role can read or write them: launchers go through the report-problem Edge Function,
-- and the owner reads them in the Supabase dashboard.
create table public.problem_reports (
  id uuid primary key,
  created_at timestamptz not null default now(),
  status text not null default 'new' check (status in ('new', 'looking', 'done')),
  message text not null check (char_length(message) between 1 and 4000),
  contact text not null default '' check (char_length(contact) <= 200),
  app_version text not null default '' check (char_length(app_version) <= 40),
  platform text not null default '' check (char_length(platform) <= 40),
  details text not null default '' check (char_length(details) <= 4000),
  logs text check (char_length(logs) <= 200000),
  -- Only for the hourly limit; a keyed hash of the address, cleared after a day.
  sender_hash text check (char_length(sender_hash) <= 64)
);

create index problem_reports_created_at_idx on public.problem_reports (created_at desc);

alter table public.problem_reports enable row level security;
revoke all on table public.problem_reports from public, anon, authenticated;
grant select, insert, update, delete on table public.problem_reports to service_role;

-- Stores one report. Returns 'stored', 'duplicate' (the same report sent again after a lost answer) or 'limited'.
create function public.submit_problem_report(
  p_id uuid, p_message text, p_contact text, p_app_version text, p_platform text,
  p_details text, p_logs text, p_sender_hash text
) returns text
language plpgsql
security invoker
set search_path = ''
as $$
begin
  -- One at a time, so reports sent together can't slip past the limits.
  perform pg_catalog.pg_advisory_xact_lock(712270618);

  if exists (select 1 from public.problem_reports r where r.id = p_id) then
    return 'duplicate';
  end if;

  delete from public.problem_reports r where r.created_at < now() - interval '180 days';
  update public.problem_reports r set sender_hash = null
    where r.sender_hash is not null and r.created_at < now() - interval '1 day';

  if (select count(*) from public.problem_reports r
      where r.sender_hash = p_sender_hash and r.created_at > now() - interval '1 hour') >= 5
    or (select count(*) from public.problem_reports r
      where r.created_at > now() - interval '1 day') >= 200 then
    return 'limited';
  end if;

  insert into public.problem_reports (id, message, contact, app_version, platform, details, logs, sender_hash)
  values (p_id, p_message, p_contact, p_app_version, p_platform, p_details, p_logs, p_sender_hash);
  return 'stored';
end;
$$;

revoke all on function public.submit_problem_report(uuid, text, text, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.submit_problem_report(uuid, text, text, text, text, text, text, text)
  to service_role;
